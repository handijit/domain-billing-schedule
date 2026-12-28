import { asKurus } from "@handijitcom/decimal";
import type { Kurus } from "@handijitcom/decimal";
import {
  BILLING_SCHEDULE_RECORD_TYPES,
  fillText,
  validatePlanChangeInput,
} from "@handijitcom/domain-billing-schedule";
import type {
  AccrualId,
  BillingScheduleApi,
  Installment,
  InstallmentId,
  InstallmentStanding,
  Plan,
  PlanChange,
  PlanChangeId,
  PlanChangeInput,
  PlanChangePreview,
  PlanId,
  PlanLine,
  PlanSnapshot,
  RateOptions,
} from "@handijitcom/domain-billing-schedule";

import type { ChargeBook } from "./charges";
import type { Context } from "./context";
import type { PlanParts } from "./plan-lines";
import { toPlanChange } from "./rows";
import type { Standings } from "./standing";

// Plan changes (plan değişikliği): what is unpaid of a plan laid out anew. A paid line stays as
// it is, and so does an open one whose day and open amount are asked for again: neither is
// written. Any other part-paid line stays by what was paid, the rest goes to new lines, one on
// the day of a line it replaces being as old as that line; the plan before and
// after is kept with the reason, and the latest change can be taken back while its new lines
// are unpaid. A posted line is never edited: it is reversed and posted anew on the change's day,
// its payments matched to it again, so the days before the change stay as they were read (and may
// be locked). Late interest charged before the change stays a debt.

type PlanChangesPart = Pick<
  BillingScheduleApi,
  "previewPlanChange" | "changePlan" | "undoPlanChange" | "listPlanChanges"
>;

const { installment: LINE_TYPE } = BILLING_SCHEDULE_RECORD_TYPES;

/** What a change comes to, worked out before anything is written. */
type Prepared = {
  plan: Plan;
  standing: InstallmentStanding[];
  carried: Kurus;
  target: Kurus;
  /** The open lines the change asks for as they are. */
  untouched: ReadonlySet<InstallmentId>;
  /** The lines to write, each with the open line of its day it takes the place of. */
  lines: { line: PlanLine; replaces: InstallmentStanding | null }[];
};

/**
 * The lines asked for beside the open ones: a line of the same day and open amount is the same
 * line; what is left is paired by the day alone.
 */
const pairLines = (
  asked: readonly PlanLine[],
  open: readonly InstallmentStanding[],
  canStay: (line: InstallmentStanding) => boolean
): Pick<Prepared, "untouched" | "lines"> => {
  const untouched = new Set<InstallmentId>();
  const rest = asked.filter((line) => {
    const same = open.find(
      (old) =>
        !untouched.has(old.id) &&
        old.effectiveDueDate === line.dueDate &&
        old.open === line.amount &&
        canStay(old)
    );
    if (same !== undefined) untouched.add(same.id);
    return same === undefined;
  });
  const left = open.filter((old) => !untouched.has(old.id));
  const lines = rest.map((line) => {
    const at = left.findIndex((old) => old.effectiveDueDate === line.dueDate);
    return {
      line,
      replaces:
        at === -1 ? null : (left.splice(at, 1)[0] as InstallmentStanding),
    };
  });
  return { untouched, lines };
};

const createPlanChanges = (
  ctx: Context,
  plans: PlanParts,
  standings: Standings,
  charges: ChargeBook
): PlanChangesPart => {
  const { stores, texts } = ctx;

  const prepare = (input: PlanChangeInput & { reason?: string }): Prepared => {
    const plan = plans.planOf(input.planId);
    plans.assertActive(plan);
    const standing = standings.linesOf(plan, plan.date);
    const carried = asKurus(standing.reduce((sum, line) => sum + line.open, 0));
    if (carried === 0) ctx.fail("nothingToChange");
    ctx.invalid(validatePlanChangeInput(input, carried, texts));
    const target = asKurus(carried + (input.difference ?? 0));
    if (target === 0 && standing.every((line) => line.paid === 0))
      ctx.fail("planWouldBeEmpty");
    const asked =
      target === 0
        ? []
        : plans.linesFor({
            ...input,
            total: target,
            downPayment: asKurus(0),
            businessDay: plan.businessDay,
          });
    return {
      plan,
      standing,
      carried,
      target,
      ...pairLines(
        asked,
        standing.filter((line) => line.open > 0),
        // A line taken back by hand is posted by the change, as a new one.
        (line) => line.accrualId !== null || plan.accrue !== "on_create"
      ),
    };
  };

  const previewPlanChange = (input: PlanChangeInput): PlanChangePreview => {
    const { plan, standing, carried, target, untouched, lines } =
      prepare(input);
    const paid = new Map(
      standing.map((line) => [
        line.id,
        untouched.has(line.id) ? line.amount : line.paid,
      ])
    );
    const kept = plans
      .installmentsOf(plan.id)
      .map((line) => ({ ...line, amount: paid.get(line.id) ?? asKurus(0) }))
      .filter((line) => line.amount > 0);
    return {
      carried,
      total: target,
      kept,
      lines: lines.map(({ line }) => line),
    };
  };

  const snapshotOf = (id: PlanId): PlanSnapshot => {
    const { total, downPayment, count, method, installments } =
      plans.detailOf(id);
    return {
      total,
      downPayment,
      count,
      method,
      lines: installments.map((line) => ({
        id: line.id,
        seq: line.seq,
        kind: line.kind,
        dueDate: line.dueDate,
        amount: line.amount,
        status: line.status,
        accrualId: line.accrualId,
      })),
    };
  };

  /** Gives a line another amount: posted anew when it is posted. */
  const resize = (
    plan: Plan,
    line: Installment,
    amount: Kurus,
    why: string,
    date: string
  ): void => {
    if (line.accrualId === null)
      stores.installment.update(line.id, line.version, { amount });
    else plans.repost(plan, line, amount, why, date);
  };

  const changePlan = (
    input: PlanChangeInput & RateOptions & { version: number; reason: string }
  ): PlanChange =>
    ctx.tx(() => {
      const { plan, standing, carried, target, untouched, lines } =
        prepare(input);
      const before = snapshotOf(plan.id);
      const why = fillText(texts.descriptions.planChanged, { name: plan.name });
      standings.pin(plan);
      for (const line of standing) {
        if (line.open === 0 || untouched.has(line.id)) continue;
        // `pin` may have written the line: its version is read again.
        const current = plans.installmentOf(
          stores.installment.require(line.id)
        );
        if (line.paid > 0) resize(plan, current, line.paid, why, input.date);
        else {
          if (line.accrualId !== null)
            ctx.reverse(ctx.accrualRow(line.accrualId), why, input.date);
          stores.installment.remove(line.id, current.version);
        }
      }
      // A line in the place of one taken out has its number too, the others come after the last.
      const numbers = lines.map(({ replaces }) =>
        replaces?.paid === 0 ? replaces.seq : null
      );
      let last = Math.max(
        0,
        ...plans.installmentsOf(plan.id).map((line) => line.seq),
        ...numbers.map((seq) => seq ?? 0)
      );
      for (const [at, { line, replaces }] of lines.entries()) {
        const seq = numbers[at] ?? (last += 1);
        const added = plans.installmentOf(
          stores.installment.insert({
            plan_id: plan.id,
            seq,
            kind: line.kind,
            due_date: line.dueDate,
            amount: line.amount,
            status: "planned",
            accrual_id: null,
            settled_amount: 0,
          })
        );
        if (plan.accrue === "on_create")
          plans.postOrCancel(plan, added, input.date, {
            ...input,
            ...(replaces === null || replaces.accrualId === null
              ? {}
              : {
                  countsFrom: plans.startOf(ctx.accrualRow(replaces.accrualId)),
                }),
          });
      }
      const all = plans.installmentsOf(plan.id);
      stores.plan.update(plan.id, input.version, {
        total: all.reduce((sum, line) => sum + line.amount, 0),
        down_payment: all
          .filter((line) => line.kind === "down_payment")
          .reduce((sum, line) => sum + line.amount, 0),
        count: all.filter((line) => line.kind === "installment").length,
        method: "manual",
      });
      const latest = ctx.get<{ no: number | null }>(
        "SELECT max(change_no) AS no FROM billingschedule_plan_change WHERE plan_id = ?",
        plan.id
      ) as { no: number | null };
      const change = toPlanChange(
        stores.planChange.insert({
          plan_id: plan.id,
          change_no: (latest.no ?? 0) + 1,
          date: input.date,
          reason: input.reason.trim(),
          carried,
          difference: target - carried,
          before: JSON.stringify(before),
          after: JSON.stringify(snapshotOf(plan.id)),
          status: "active",
        })
      );
      ctx.emit({ type: "plan.changed", change, plan: plans.detailOf(plan.id) });
      return change;
    });

  const undoPlanChange = (
    id: PlanChangeId,
    reason: string | null = null
  ): PlanChange =>
    ctx.tx(() => {
      const change = toPlanChange(
        ctx.found(stores.planChange.get(id), "planChange")
      );
      if (change.status === "undone") ctx.fail("changeUndone");
      const plan = plans.planOf(change.planId);
      plans.assertActive(plan);
      const later = stores.planChange.count({
        where: "plan_id = ? AND change_no > ? AND status = 'active'",
        params: [plan.id, change.changeNo],
      });
      if (later > 0) ctx.fail("notLatestChange");
      const { before, after } = change;
      const old = new Map(before.lines.map((line) => [line.id, line]));
      const standing = standings.linesOf(plan, plan.date);
      const today = ctx.today();
      const why =
        reason ??
        fillText(texts.descriptions.changeUndone, { name: plan.name });

      // The lines the change left are all still there, the kept ones posted as it left them (a
      // line put back by the undoing of a later change is posted anew, and stands).
      const now = new Map(
        plans.installmentsOf(plan.id).map((line) => [line.id, line])
      );
      const moved = after.lines.some((line) => {
        const current = now.get(line.id);
        return (
          current?.amount !== line.amount ||
          (old.has(line.id) &&
            line.accrualId !== null &&
            current.accrualId === null)
        );
      });
      if (moved || now.size !== after.lines.length) ctx.fail("planMoved");
      const added = standing.filter((line) => !old.has(line.id));
      if (added.some((line) => line.paid > 0)) ctx.fail("changePaid");
      if (added.some((line) => charges.isPaid(LINE_TYPE, line.id)))
        ctx.fail("chargePaid");

      for (const line of now.values()) {
        const was = old.get(line.id);
        if (was === undefined) {
          charges.takeBack(LINE_TYPE, line.id, why, today);
          if (line.accrualId !== null)
            ctx.reverse(ctx.accrualRow(line.accrualId), why, today);
          stores.installment.remove(line.id, line.version);
        } else if (was.amount !== line.amount)
          resize(plan, line, was.amount, why, today);
      }
      for (const was of before.lines)
        if (!now.has(was.id)) bringBack(plan, was.id, was.accrualId, today);
      const { version } = plans.planOf(plan.id);
      stores.plan.update(plan.id, version, {
        total: before.total,
        down_payment: before.downPayment,
        count: before.count,
        method: before.method,
      });
      const undone = toPlanChange(
        stores.planChange.update(change.id, change.version, {
          status: "undone",
        })
      );
      ctx.emit({
        type: "plan.changed",
        change: undone,
        plan: plans.detailOf(plan.id),
      });
      return undone;
    });

  /** A line the change took out, back in the plan and posted again on a day. */
  const bringBack = (
    plan: Plan,
    id: InstallmentId,
    accrualId: AccrualId | null,
    date: string
  ): void => {
    const gone = stores.installment.require(id, { deleted: true });
    const line = plans.installmentOf(
      stores.installment.restore(id, gone.version as number)
    );
    if (accrualId !== null)
      plans.postAgain(plan, line, ctx.accrualRow(accrualId), line.amount, date);
  };

  const listPlanChanges = (planId: PlanId): PlanChange[] => {
    plans.planOf(planId);
    return stores.planChange
      .list({
        where: "plan_id = ?",
        params: [planId],
        orderBy: "change_no",
      })
      .map(toPlanChange);
  };

  return { previewPlanChange, changePlan, undoPlanChange, listPlanChanges };
};

export { createPlanChanges };
