import type { Row } from "@handijitcom/data";
import { addDays, addMonths } from "@handijitcom/date";
import {
  ACCRUAL_SOURCE_TYPE,
  BILLING_SCHEDULE_RECORD_TYPES,
  fillText,
  validatePostponeInput,
  validatePostponePlanInput,
} from "@handijitcom/domain-billing-schedule";
import type {
  Accrual,
  AccrualId,
  BillingScheduleApi,
  Installment,
  InstallmentId,
  Plan,
  PlanId,
  Postponement,
  PostponementId,
  PostponementQuery,
  PostponeInput,
  PostponePlanInput,
} from "@handijitcom/domain-billing-schedule";
import type { MovementId } from "@handijitcom/domain-party";

import { dayTr, filtersOf } from "./context";
import type { Context } from "./context";
import type { PlanParts } from "./plan-lines";
import { toPostponement } from "./rows";
import type { Standings } from "./standing";

// Postponed due dates (erteleme). The record keeps its own due date; the day it is expected on
// stands beside it with the reason, and each postponement keeps the one it replaced, so taking
// it back brings that day back. What is paid is not postponed.

type PostponementsPart = Pick<
  BillingScheduleApi,
  "postpone" | "postponePlan" | "undoPostponement" | "listPostponements"
>;

const { installment: LINE_TYPE } = BILLING_SCHEDULE_RECORD_TYPES;

/** What is postponed: a record, its own due date and the ledger movement that posts it. */
type Target = {
  type: string;
  id: string;
  dueDate: string;
  accrual: Accrual | null;
};

const createPostponements = (
  ctx: Context,
  plans: PlanParts,
  standings: Standings
): PostponementsPart => {
  const { stores, texts } = ctx;

  /** Tells the party ledger the day an open debt of this module is expected on. */
  const tellLedger = (accrual: Accrual | null, dueOn: string | null): void => {
    const { setDue } = ctx.ledger();
    if (
      setDue === undefined ||
      accrual === null ||
      accrual.side !== "debit" ||
      accrual.openAmount === 0 ||
      (dueOn !== null && dueOn < accrual.date)
    )
      return;
    setDue({ movementId: accrual.partyMovementId as MovementId, dueOn });
  };

  const accrualOf = (id: AccrualId): Accrual => ctx.accrual(ctx.accrualRow(id));

  /**
   * The lines of a plan with something open; every line of a plan that posts nothing when the
   * host does not say what its debt is (`planDebts`).
   */
  const unpaidOf = (plan: Plan): Installment[] =>
    plan.accrue === "none" && ctx.options.planDebts === undefined
      ? plans.installmentsOf(plan.id).filter((line) => line.amount > 0)
      : standings.linesOf(plan, plan.date).filter((line) => line.open > 0);

  const lineTarget = (id: InstallmentId): Target => {
    const line = plans.installmentOf(
      ctx.found(stores.installment.get(id), "installment")
    );
    const plan = plans.planOf(line.planId);
    plans.assertActive(plan);
    if (!unpaidOf(plan).some((each) => each.id === id)) ctx.fail("alreadyPaid");
    return {
      type: LINE_TYPE,
      id,
      dueDate: line.dueDate,
      accrual: line.accrualId === null ? null : accrualOf(line.accrualId),
    };
  };

  const targetOf = (input: PostponeInput): Target => {
    if (input.sourceType === LINE_TYPE)
      return lineTarget(input.sourceId as InstallmentId);
    if (input.sourceType === ACCRUAL_SOURCE_TYPE) {
      const accrual = accrualOf(input.sourceId as AccrualId);
      if (accrual.reversedBy !== null || accrual.reversalOf !== null)
        ctx.fail("alreadyReversed");
      if (accrual.installmentId !== null)
        return lineTarget(accrual.installmentId);
      if (accrual.openAmount === 0) ctx.fail("alreadyPaid");
      return {
        type: ACCRUAL_SOURCE_TYPE,
        id: accrual.id,
        dueDate: accrual.dueDate,
        accrual,
      };
    }
    const known = ctx.postponementOf(input.sourceType, input.sourceId);
    const dueDate =
      (known?.original_date as string | undefined) ??
      input.currentDueDate ??
      ctx.fail("invalid", {}, { currentDueDate: texts.fields.required });
    return {
      type: input.sourceType,
      id: input.sourceId,
      dueDate,
      accrual: null,
    };
  };

  const write = (
    target: Target,
    dueDate: string,
    reason: string
  ): Postponement => {
    const before = ctx.postponementOf(target.type, target.id);
    const current =
      (before?.effective_date as string | undefined) ?? target.dueDate;
    if (dueDate <= current)
      ctx.fail(
        "invalid",
        {},
        {
          dueDate: fillText(texts.fields.laterDate, { date: dayTr(current) }),
        }
      );
    if (before !== undefined)
      stores.postponement.remove(before.id as string, before.version as number);
    const postponement = toPostponement(
      stores.postponement.insert({
        source_type: target.type,
        source_id: target.id,
        source_key: `${target.type}:${target.id}`,
        original_date: target.dueDate,
        previous_date: current,
        effective_date: dueDate,
        reason: reason.trim(),
        previous_id: before?.id ?? null,
      })
    );
    tellLedger(target.accrual, dueDate);
    ctx.emit({ type: "due.postponed", postponement });
    return postponement;
  };

  /** A payment of a plan that posts nothing stays with the line it paid. */
  const pinPlanOf = (target: Target): void => {
    if (target.type !== LINE_TYPE) return;
    const line = stores.installment.require(target.id);
    standings.pin(plans.planOf(line.plan_id as PlanId));
  };

  const postpone = (input: PostponeInput): Postponement =>
    ctx.tx(() => {
      ctx.invalid(validatePostponeInput(input, texts));
      const target = targetOf(input);
      pinPlanOf(target);
      return write(target, input.dueDate, input.reason);
    });

  const postponePlan = (input: PostponePlanInput): Postponement[] =>
    ctx.tx(() => {
      ctx.invalid(validatePostponePlanInput(input, texts));
      const plan = plans.planOf(input.planId);
      plans.assertActive(plan);
      const { from = "" } = input;
      standings.pin(plan);
      const lines = unpaidOf(plan).filter(
        (line) => line.effectiveDueDate >= from
      );
      if (lines.length === 0) ctx.fail("nothingToPostpone");
      return lines.map((line) => {
        const day =
          input.months === undefined
            ? addDays(line.effectiveDueDate, input.days as number)
            : addMonths(line.effectiveDueDate, input.months);
        const rolled = ctx.roll(day, plan.businessDay);
        return write(
          lineTarget(line.id),
          // Moved back to a business day it may not be later any more: the next one is.
          rolled > line.effectiveDueDate ? rolled : ctx.roll(day, "forward"),
          input.reason
        );
      });
    });

  const undoPostponement = (id: PostponementId, version: number): void => {
    ctx.tx(() => {
      const row = ctx.found(stores.postponement.get(id), "postponement");
      const removed = toPostponement(stores.postponement.remove(id, version));
      let dueOn: string | null = null;
      if (removed.previousId !== null) {
        const before = stores.postponement.require(removed.previousId, {
          deleted: true,
        });
        stores.postponement.restore(
          before.id as string,
          before.version as number
        );
        dueOn = before.effective_date as string;
      }
      tellLedger(accrualBehind(row), dueOn);
      ctx.emit({ type: "due.restored", postponement: removed });
    });
  };

  /** The live line of this module a postponement is about, or null. */
  const accrualBehind = (row: Row): Accrual | null => {
    if (row.source_type === ACCRUAL_SOURCE_TYPE)
      return accrualOf(row.source_id as AccrualId);
    if (row.source_type !== LINE_TYPE) return null;
    const id = stores.installment.get(row.source_id as string)?.accrual_id;
    return typeof id === "string" ? accrualOf(id as AccrualId) : null;
  };

  const listPostponements = (query: PostponementQuery = {}): Postponement[] => {
    const { where, params } = filtersOf([
      ["source_type", query.sourceType],
      ["source_id", query.sourceId],
      ["effective_date >= ?", query.from],
      ["effective_date <= ?", query.to],
    ]);
    // A plan line a change took out keeps its postponement for the change's undoing.
    if (query.includePast !== true)
      where.push(
        `deleted_at IS NULL AND NOT (source_type = '${LINE_TYPE}' AND EXISTS (
           SELECT 1 FROM billingschedule_installment i
            WHERE i.id = source_id AND i.deleted_at IS NOT NULL))`
      );
    return ctx
      .all<Row>(
        `SELECT * FROM billingschedule_due_override
          ${where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`}
          ORDER BY effective_date, created_at, id`,
        ...params
      )
      .map(toPostponement);
  };

  return { postpone, postponePlan, undoPostponement, listPostponements };
};

export { createPostponements };
