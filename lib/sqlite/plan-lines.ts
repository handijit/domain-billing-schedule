import type { Row } from "@handijitcom/data";
import { asKurus, asRate6 } from "@handijitcom/decimal";
import type { Kurus } from "@handijitcom/decimal";
import {
  BILLING_SCHEDULE_RECORD_TYPES,
  fillText,
  lineDates,
  monthlyRule,
  planLines,
} from "@handijitcom/domain-billing-schedule";
import type {
  Accrual,
  AccrualId,
  Installment,
  Plan,
  PlanDetail,
  PlanId,
  PlanInput,
  PlanLine,
  RevenueItemId,
} from "@handijitcom/domain-billing-schedule";
import type { AccountId, MovementId } from "@handijitcom/domain-party";

import type { Context, PostRates } from "./context";
import { toInstallment, toPlan } from "./rows";

// What plans, their standing, their postponement and their changes share: reading a plan with
// its lines, working out lines, posting one and posting one anew with another amount.

type PlanLinesInput = Pick<
  PlanInput,
  | "method"
  | "total"
  | "date"
  | "downPayment"
  | "downPaymentDate"
  | "count"
  | "firstDue"
  | "rule"
  | "dates"
  | "lines"
  | "businessDay"
>;

type PlanParts = {
  planOf: (id: PlanId) => Plan;
  installmentOf: (row: Row) => Installment;
  /** A plan's live lines, in `seq` order. */
  installmentsOf: (id: PlanId) => Installment[];
  detailOf: (id: PlanId) => PlanDetail;
  /** Refuses a plan that is not active. */
  assertActive: (plan: Plan) => void;
  /** The lines of a checked input, due dates moved off holidays as the plan says. */
  linesFor: (input: PlanLinesInput) => PlanLine[];
  describe: (plan: Plan, line: Installment) => string;
  /** Posts a waiting line, or cancels a line of nothing: the ledger refuses 0. */
  postOrCancel: (
    plan: Plan,
    line: Installment,
    date: string,
    rates: PostRates & {
      postedOn?: string;
      /** The day the debt counts from, when the line takes the place of one posted before. */
      countsFrom?: string;
    }
  ) => Accrual | null;
  /** The day a posted line's debt counts from: its age, whatever day it was written on. */
  startOf: (posted: Row) => string;
  /** Posts a line again on a day, as `posted` (its accrual, reversed by now) had the rest. */
  postAgain: (
    plan: Plan,
    line: Installment,
    posted: Row,
    amount: Kurus,
    date: string
  ) => Accrual;
  /** Changes a posted line's amount on a day: reversed and posted anew, its payments kept. */
  repost: (
    plan: Plan,
    line: Installment,
    amount: Kurus,
    reason: string,
    date: string
  ) => Accrual;
};

const createPlanParts = (ctx: Context): PlanParts => {
  const { stores, texts } = ctx;

  const planOf = (id: PlanId): Plan =>
    toPlan(ctx.found(stores.plan.get(id), "plan"));

  const installmentOf = (row: Row): Installment =>
    toInstallment(
      row,
      ctx.postponedTo(
        BILLING_SCHEDULE_RECORD_TYPES.installment,
        row.id as string
      )
    );

  const installmentsOf = (id: PlanId): Installment[] =>
    stores.installment
      .list({ where: "plan_id = ?", params: [id], orderBy: "seq" })
      .map(installmentOf);

  /** Runs `work` and turns a rule that cannot give its dates into the form's error. */
  const datesOf = (work: () => string[]): string[] => {
    try {
      return work();
    } catch (error) {
      return ctx.fail("invalid", {}, { rule: (error as Error).message });
    }
  };

  const linesFor = (input: PlanLinesInput): PlanLine[] => {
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

  const describe = (plan: Plan, line: Installment): string =>
    fillText(
      line.kind === "down_payment"
        ? texts.descriptions.downPayment
        : texts.descriptions.installment,
      { name: plan.name, seq: line.seq }
    );

  const link = (line: Installment, accrual: Accrual): void => {
    stores.installment.update(line.id, line.version, {
      status: "accrued",
      accrual_id: accrual.id,
      amount: accrual.amount,
    });
  };

  const startOf: PlanParts["startOf"] = (posted) => {
    const movement = ctx.ledger().get(posted.party_movement_id as MovementId);
    return movement?.countsFrom ?? (posted.date as string);
  };

  /** Written on `date`, as old as the line it stands for. */
  const agedFrom = (date: string, start: string | undefined) =>
    start === undefined || start >= date ? {} : { countsFrom: start };

  const postOrCancel: PlanParts["postOrCancel"] = (plan, line, date, rates) => {
    if (line.amount === 0) {
      stores.installment.update(line.id, line.version, { status: "cancelled" });
      return null;
    }
    const key = `installment:${line.id}`;
    const accrual = ctx.insertAccrual(
      {
        accountId: plan.accountId,
        kind: "installment",
        side: plan.direction === "receivable" ? "debit" : "credit",
        movementKind: "installment",
        key,
        planId: plan.id,
        installmentId: line.id,
        revenueItemId: plan.revenueItemId,
        sourceType: plan.sourceType,
        sourceId: plan.sourceId,
        ...ctx.dayOf(key, { plan_id: plan.id }, date, rates.postedOn),
        ...agedFrom(date, rates.countsFrom),
        dueDate: line.dueDate,
        effectiveDueDate: line.effectiveDueDate,
        amount: line.amount,
        reference: plan.name,
        description: describe(plan, line),
      },
      rates
    );
    link(line, accrual);
    return accrual;
  };

  const postAgain: PlanParts["postAgain"] = (
    plan,
    line,
    posted,
    amount,
    given
  ) => {
    const own = posted.date as string;
    const date = given < own ? own : given;
    const accrual = ctx.insertAccrual(
      {
        accountId: posted.account_id as AccountId,
        kind: "installment",
        side: posted.side as Accrual["side"],
        movementKind: "installment",
        key: posted.accrual_key as string,
        planId: plan.id,
        installmentId: line.id,
        revenueItemId: posted.revenue_item_id as RevenueItemId | null,
        sourceType: posted.source_type as string | null,
        sourceId: posted.source_id as string | null,
        date,
        ...agedFrom(date, startOf(posted)),
        dueDate: line.dueDate,
        effectiveDueDate: line.effectiveDueDate,
        amount,
        reference: posted.reference as string,
        description: posted.description as string | null,
      },
      {
        rate: asRate6(posted.rate as number),
        rateDate: posted.rate_date as string | null,
      }
    );
    link(line, accrual);
    return accrual;
  };

  const repost: PlanParts["repost"] = (plan, line, amount, reason, date) => {
    const posted = ctx.accrualRow(line.accrualId as AccrualId);
    const matches = ctx.allocations(posted.party_movement_id as MovementId);
    ctx.reverse(posted, reason, date, { isPostedAgain: true });
    const accrual = postAgain(plan, line, posted, amount, date);
    // The reversal took the payments off the line; they are matched to it again.
    for (const match of matches)
      if (accrual.side === "debit")
        ctx
          .ledger()
          .allocate(accrual.partyMovementId, match.creditId, match.amount);
      else
        ctx
          .ledger()
          .allocate(match.debitId, accrual.partyMovementId, match.amount);
    return accrual;
  };

  return {
    planOf,
    installmentOf,
    installmentsOf,
    detailOf: (id) => ({ ...planOf(id), installments: installmentsOf(id) }),
    assertActive: (plan) => {
      if (plan.status !== "active")
        ctx.fail("planNotActive", { status: texts.planStatuses[plan.status] });
    },
    linesFor,
    describe,
    startOf,
    postOrCancel,
    postAgain,
    repost,
  };
};

export { createPlanParts };
export type { PlanParts };
