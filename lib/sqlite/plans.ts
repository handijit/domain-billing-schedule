import type { Row } from "@handijitcom/data";
import { asKurus } from "@handijitcom/decimal";
import {
  fillText,
  lineDates,
  monthlyRule,
  planLines,
  validatePlanInput,
} from "@handijitcom/domain-billing-schedule";
import type {
  Accrual,
  BillingScheduleApi,
  CancelPlanResult,
  Installment,
  Plan,
  PlanDetail,
  PlanId,
  PlanInput,
  PlanLine,
  PlanQuery,
  RunPlansInput,
  RunResult,
} from "@handijitcom/domain-billing-schedule";

import type { Context, PostRates as Rates } from "./context";
import { toInstallment, toPlan } from "./rows";

// Payment plans: a down payment and instalments, worked out once when the plan is made (equal
// parts with the kuruş difference on the last, or the lines as given) and each posted to the
// party ledger once, under the key `installment:<line>`: all when the plan is made
// (`on_create`), each on its due date (`on_due`, `runPlans`), or never (`none`, a plan that only
// keeps the dates). A plan is cancelled whole while nothing of it is paid.

type PlansPart = Pick<
  BillingScheduleApi,
  | "getPlan"
  | "listPlans"
  | "previewPlan"
  | "createPlan"
  | "cancelPlan"
  | "runPlans"
>;

const createPlans = (ctx: Context): PlansPart => {
  const { stores, texts } = ctx;

  const installmentsOf = (planId: PlanId): Installment[] =>
    stores.installment
      .list({ where: "plan_id = ?", params: [planId], orderBy: "seq" })
      .map(toInstallment);

  const planOf = (id: PlanId): Plan =>
    toPlan(ctx.found(stores.plan.get(id), "plan"));

  const getPlan = (id: PlanId): PlanDetail => ({
    ...planOf(id),
    installments: installmentsOf(id),
  });

  const listPlans = (query: PlanQuery = {}): PlanDetail[] => {
    const where: string[] = [];
    const params: string[] = [];
    for (const [column, value] of [
      ["account_id", query.accountId],
      ["source_type", query.sourceType],
      ["source_id", query.sourceId],
      ["status", query.status],
    ] as const) {
      if (value === undefined) continue;
      where.push(`${column} = ?`);
      params.push(value);
    }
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

  /** Runs `work` and turns a rule that cannot give its dates into the form's error. */
  const datesOf = (work: () => string[]): string[] => {
    try {
      return work();
    } catch (error) {
      return ctx.fail("invalid", {}, { rule: (error as Error).message });
    }
  };

  /** The lines of a checked plan, due dates moved off holidays as the plan says. */
  const linesFor = (input: PlanInput): PlanLine[] => {
    const businessDay = input.businessDay ?? "none";
    const roll = (date: string): string => ctx.roll(date, businessDay);
    const method = input.method ?? "equal";
    const count = input.count ?? 0;
    const dates =
      method === "manual"
        ? []
        : datesOf(
            () =>
              input.dates?.slice() ??
              lineDates(
                input.rule ?? monthlyRule(input.firstDue as string, count),
                count
              )
          ).map(roll);
    return planLines({
      method,
      total: input.total,
      downPayment: asKurus(input.downPayment ?? 0),
      downPaymentDate: input.downPaymentDate ?? input.date,
      dueDates: dates,
      lines: (input.lines ?? []).map((line) => ({
        amount: line.amount,
        dueDate: roll(line.dueDate),
      })),
    });
  };

  const previewPlan = (input: PlanInput): PlanLine[] => {
    ctx.invalid(validatePlanInput(input, texts));
    return linesFor(input);
  };

  const describe = (plan: Plan, line: Installment): string =>
    fillText(
      line.kind === "down_payment"
        ? texts.descriptions.downPayment
        : texts.descriptions.installment,
      { name: plan.name, seq: line.seq }
    );

  /** Posts a plan's line to the party ledger and marks it accrued. */
  const accrueLine = (
    plan: Plan,
    line: Installment,
    date: string,
    rates: Rates
  ): Accrual => {
    const accrual = ctx.insertAccrual(
      {
        accountId: plan.accountId,
        kind: "installment",
        side: plan.direction === "receivable" ? "debit" : "credit",
        movementKind: "installment",
        key: `installment:${line.id}`,
        planId: plan.id,
        installmentId: line.id,
        sourceType: plan.sourceType,
        sourceId: plan.sourceId,
        date,
        dueDate: line.dueDate,
        amount: line.amount,
        reference: plan.name,
        description: describe(plan, line),
      },
      rates
    );
    stores.installment.update(line.id, line.version, {
      status: "accrued",
      accrual_id: accrual.id,
    });
    return accrual;
  };

  /** Posts a waiting line, or cancels a line of nothing: the ledger refuses 0. */
  const postOrCancel = (
    plan: Plan,
    line: Installment,
    date: string,
    rates: Rates
  ): Accrual | null => {
    if (line.amount === 0) {
      stores.installment.update(line.id, line.version, { status: "cancelled" });
      return null;
    }
    return accrueLine(plan, line, date, rates);
  };

  const createPlan = (input: PlanInput): PlanDetail =>
    ctx.tx(() => {
      ctx.invalid(validatePlanInput(input, texts));
      const account = ctx.account(input.accountId);
      const lines = linesFor(input);
      const row = stores.plan.insert({
        account_id: account.id,
        kind: input.kind ?? "installment",
        direction: input.direction ?? "receivable",
        source_type: input.sourceType ?? null,
        source_id: input.sourceId ?? null,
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
    reason: string | null = null
  ): CancelPlanResult =>
    ctx.tx(() => {
      const plan = planOf(id);
      if (plan.status !== "active")
        ctx.fail("planNotActive", {
          status: texts.planStatuses[plan.status],
        });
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
      const reversed = posted.map((row) => ctx.reverse(row, why));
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

  const runPlans = (input: RunPlansInput): RunResult =>
    ctx.tx(() => {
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
          if (line.status === "planned" && line.dueDate <= input.upTo) {
            moved = true;
            const posted = postOrCancel(plan, line, line.dueDate, input);
            if (posted !== null) created.push(posted);
          }
        if (moved) ctx.emit({ type: "plan.updated", planId: plan.id });
      }
      return { created, skipped: 0 };
    });

  return { getPlan, listPlans, previewPlan, createPlan, cancelPlan, runPlans };
};

export { createPlans };
