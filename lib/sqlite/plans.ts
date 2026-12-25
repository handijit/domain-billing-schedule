import type { Row } from "@handijitcom/data";
import {
  BILLING_SCHEDULE_RECORD_TYPES,
  fillText,
  validatePlanInput,
  validatePlanSource,
} from "@handijitcom/domain-billing-schedule";
import type {
  Accrual,
  BillingScheduleApi,
  CancelPlanResult,
  PlanDetail,
  PlanId,
  PlanInput,
  PlanLine,
  PlanQuery,
  PlanSourceInput,
  RunPlansInput,
  RunResult,
} from "@handijitcom/domain-billing-schedule";

import type { ChargeBook } from "./charges";
import { filtersOf } from "./context";
import type { Context } from "./context";
import type { PlanParts } from "./plan-lines";
import { toPlan } from "./rows";

// Payment plans: a down payment and instalments, worked out once when the plan is made (equal
// parts with the kuruş difference on the last, or the lines as given) and each posted to the
// party ledger once, under the key `installment:<line>`: all when the plan is made
// (`on_create`), each on the day it is expected (`on_due`, `runPlans`), or never (`none`, a plan
// that only keeps the dates). A plan is cancelled whole while nothing of it is paid.

type PlansPart = Pick<
  BillingScheduleApi,
  | "getPlan"
  | "listPlans"
  | "previewPlan"
  | "createPlan"
  | "cancelPlan"
  | "movePlanSource"
  | "runPlans"
>;

const createPlans = (
  ctx: Context,
  parts: PlanParts,
  charges: ChargeBook
): PlansPart => {
  const { stores, texts } = ctx;
  const { planOf, installmentsOf, linesFor, postOrCancel } = parts;
  const getPlan = parts.detailOf;

  const listPlans = (query: PlanQuery = {}): PlanDetail[] => {
    const { where, params } = filtersOf([
      ["account_id", query.accountId],
      ["source_type", query.sourceType],
      ["source_id", query.sourceId],
      ["status", query.status],
    ]);
    return stores.plan
      .list({
        ...(where.length === 0 ? {} : { where: where.join(" AND "), params }),
        orderBy: "date, created_at, id",
      })
      .map((row: Row) => {
        const plan = toPlan(row);
        return { ...plan, installments: installmentsOf(plan.id) };
      });
  };

  const previewPlan = (input: PlanInput): PlanLine[] => {
    ctx.invalid(validatePlanInput(input, texts));
    return linesFor(input);
  };

  const createPlan = (input: PlanInput): PlanDetail =>
    ctx.tx(() => {
      ctx.invalid(validatePlanInput(input, texts));
      const account = ctx.account(input.accountId);
      const revenueItem = ctx.revenueItem(input.revenueItemId);
      const lines = linesFor(input);
      const row = stores.plan.insert({
        account_id: account.id,
        kind: input.kind ?? "installment",
        direction: input.direction ?? "receivable",
        source_type: input.sourceType ?? null,
        source_id: input.sourceId ?? null,
        revenue_item_id: revenueItem?.id ?? null,
        name: input.name.trim(),
        date: input.date,
        currency: account.currency,
        total: input.total,
        down_payment: input.downPayment ?? 0,
        count: lines.filter((line) => line.kind !== "down_payment").length,
        method: input.method ?? "equal",
        accrue: input.accrue ?? "on_create",
        business_day: input.businessDay ?? "none",
        status: "active",
        note: input.note ?? null,
      });
      const plan = toPlan(row);
      let seq = 1;
      for (const line of lines)
        stores.installment.insert({
          plan_id: plan.id,
          seq: line.kind === "down_payment" ? 0 : seq++,
          kind: line.kind,
          due_date: line.dueDate,
          amount: line.amount,
          status: "planned",
          accrual_id: null,
          settled_amount: 0,
        });
      if (plan.accrue === "on_create")
        for (const line of installmentsOf(plan.id))
          postOrCancel(plan, line, plan.date, input);
      const detail = getPlan(plan.id);
      ctx.emit({ type: "plan.created", plan: detail });
      return detail;
    });

  const cancelPlan = (
    id: PlanId,
    version: number,
    reason: string | null = null,
    date?: string
  ): CancelPlanResult =>
    ctx.tx(() => {
      ctx.checkDays({ date });
      const plan = planOf(id);
      parts.assertActive(plan);
      // An accrued line's accrual is live: a reversal by hand sets the line back to planned.
      const posted = installmentsOf(id)
        .filter((line) => line.status === "accrued")
        .map((line) => ctx.accrualRow(line.accrualId as Accrual["id"]));
      // Nothing of the plan may be paid: a payment matched to a line would lose its debt.
      if (posted.some((row) => ctx.accrual(row).openAmount !== row.amount))
        ctx.fail("planPaid");
      const why =
        reason ??
        fillText(texts.descriptions.planCancelled, { name: plan.name });
      for (const line of installmentsOf(id)) {
        const { installment } = BILLING_SCHEDULE_RECORD_TYPES;
        if (charges.isPaid(installment, line.id)) ctx.fail("chargePaid");
        charges.takeBack(installment, line.id, why, date);
        const postponement = ctx.postponementOf(installment, line.id);
        if (postponement !== undefined)
          stores.postponement.remove(
            postponement.id as string,
            postponement.version as number
          );
      }
      const reversed = posted.map((row) => ctx.reverse(row, why, date));
      for (const line of installmentsOf(id))
        if (line.status !== "cancelled")
          stores.installment.update(line.id, line.version, {
            status: "cancelled",
          });
      stores.plan.update(id, version, { status: "cancelled" });
      const detail = getPlan(id);
      ctx.emit({ type: "plan.cancelled", plan: detail });
      return { plan: detail, reversed };
    });

  /** The accrual lines a plan answers for: its own, and the interest and discounts of its lines. */
  const accrualsOf = (id: PlanId): string[] =>
    ctx
      .all<{ id: string }>(
        `WITH charged AS (
          SELECT c.accrual_id AS id FROM billingschedule_charge c
            JOIN billingschedule_installment i ON i.id = c.base_id
            WHERE i.plan_id = ? AND c.base_type = ? AND c.accrual_id IS NOT NULL)
        SELECT id FROM billingschedule_accrual
          WHERE plan_id = ? OR id IN (SELECT id FROM charged)
            OR reversal_of IN (SELECT id FROM charged)
          ORDER BY created_at, id`,
        id,
        BILLING_SCHEDULE_RECORD_TYPES.installment,
        id
      )
      .map((row) => row.id);

  const movePlanSource = (
    id: PlanId,
    version: number,
    input: PlanSourceInput
  ): PlanDetail =>
    ctx.tx(() => {
      ctx.invalid(validatePlanSource(input, texts));
      const plan = planOf(id);
      parts.assertActive(plan);
      const { name, sourceId, sourceType } = input;
      if (plan.sourceId === null) ctx.fail("planWithoutSource");
      if (plan.sourceType === sourceType && plan.sourceId === sourceId)
        return getPlan(id);
      stores.plan.update(id, version, {
        source_type: sourceType,
        source_id: sourceId,
        ...(name === undefined ? {} : { name: name.trim() }),
      });
      // A ledger's rows never change but in their bonds, one column at a time.
      for (const accrual of accrualsOf(id)) {
        stores.accrual.link(accrual, "source_type", sourceType);
        stores.accrual.link(accrual, "source_id", sourceId);
      }
      ctx.emit({ type: "plan.updated", planId: id });
      return getPlan(id);
    });

  const runPlans = (input: RunPlansInput): RunResult =>
    ctx.tx(() => {
      ctx.checkDays({ postedOn: input.postedOn });
      const only = input.planIds === undefined ? null : new Set(input.planIds);
      const created: Accrual[] = [];
      const plans = stores.plan
        .list({
          where: "status = 'active' AND accrue <> 'none'",
          orderBy: "date, created_at, id",
        })
        .map(toPlan)
        .filter((plan) => only === null || only.has(plan.id));
      for (const plan of plans) {
        let moved = false;
        for (const line of installmentsOf(plan.id))
          if (
            line.status === "planned" &&
            line.effectiveDueDate <= input.upTo
          ) {
            moved = true;
            const posted = postOrCancel(
              plan,
              line,
              line.effectiveDueDate,
              input
            );
            if (posted !== null) created.push(posted);
          }
        if (moved) ctx.emit({ type: "plan.updated", planId: plan.id });
      }
      return { created, skipped: 0 };
    });

  return {
    getPlan,
    listPlans,
    previewPlan,
    createPlan,
    cancelPlan,
    movePlanSource,
    runPlans,
  };
};

export { createPlans };
