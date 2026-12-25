import { daysBetween } from "@handijitcom/date";
import { asKurus } from "@handijitcom/decimal";
import { spreadPayments } from "@handijitcom/domain-billing-schedule";
import type {
  BillingScheduleApi,
  DatedPayment,
  DueInstallment,
  DueInstallmentsQuery,
  Installment,
  InstallmentStanding,
  InstallmentState,
  Plan,
  PlanId,
  PlanStanding,
} from "@handijitcom/domain-billing-schedule";
import type { Movement } from "@handijitcom/domain-party";

import { filtersOf } from "./context";
import type { Context } from "./context";
import type { PlanParts } from "./plan-lines";
import { toPlan } from "./rows";

// What is paid of a plan, line by line: a posted line by what the ledger still has open of it,
// a line of a plan that posts nothing by its share of the payments of the debt it is paid by
// (`planDebts`), the earliest expected line first.

type Standings = Pick<
  BillingScheduleApi,
  "getPlanStanding" | "listDueInstallments"
> & {
  /** A plan's lines with what was paid of each, on a day. */
  linesOf: (plan: Plan, asOf: string) => InstallmentStanding[];
  /** The payments of the lines of a plan that posts nothing, line id → its payments. */
  paymentsOf: (
    plan: Plan,
    lines: readonly Installment[]
  ) => Map<string, DatedPayment[]>;
  /** A day asked for, or today; refused when it is no date. */
  dayOf: (asOf: string | undefined) => string;
  /**
   * Keeps what is paid of each line of a plan that posts nothing with that line, whatever the
   * lines' order becomes.
   */
  pin: (plan: Plan) => void;
};

const createStandings = (ctx: Context, plans: PlanParts): Standings => {
  const { stores } = ctx;

  const dayOf: Standings["dayOf"] = (asOf) => {
    if (asOf === undefined) return ctx.today();
    ctx.checkDays({ asOf });
    return asOf;
  };

  const paymentsOf: Standings["paymentsOf"] = (plan, lines) => {
    const debtsOf = ctx.options.planDebts;
    if (debtsOf === undefined)
      throw new TypeError(
        `createBillingScheduleService: pass the planDebts option; the plan ${plan.id} posts nothing, so its debt is the host's`
      );
    const debts = debtsOf(plan)
      .map((id) => ctx.ledger().get(id))
      .filter(
        (debt): debt is Movement => debt !== null && debt.reversedBy === null
      );
    const total = lines.reduce((sum, line) => sum + line.amount, 0);
    const owed = debts.reduce((sum, debt) => sum + debt.amount, 0);
    const payments = debts.flatMap((debt) => ctx.payments(debt.id));
    // A debt larger than the plan: its other part is paid first.
    let other = Math.max(0, owed - total);
    return spreadPayments(
      payable(plan, lines),
      payments
        .toSorted((a, b) => a.date.localeCompare(b.date))
        .map((payment) => {
          const taken = Math.min(other, payment.amount);
          other -= taken;
          return { date: payment.date, amount: payment.amount - taken };
        })
    );
  };

  /** The lines as `spreadPayments` reads them, with what was settled of each. */
  const payable = (plan: Plan, lines: readonly Installment[]) => {
    const settled = new Map(
      ctx
        .all<{ id: string; settled: number }>(
          "SELECT id, settled_amount AS settled FROM billingschedule_installment WHERE plan_id = ? AND deleted_at IS NULL",
          plan.id
        )
        .map((row) => [row.id, row.settled])
    );
    return lines.map((line) => ({
      id: line.id,
      seq: line.seq,
      dueDate: line.effectiveDueDate,
      amount: line.amount,
      settled: settled.get(line.id) as number,
    }));
  };

  const linesOf: Standings["linesOf"] = (plan, asOf) => {
    const lines = plans
      .installmentsOf(plan.id)
      .filter((line) => line.status !== "cancelled");
    const spread =
      plan.accrue === "none" && lines.length > 0
        ? paymentsOf(plan, lines)
        : null;
    const openOf = (line: Installment): number => {
      if (spread !== null)
        return (spread.get(line.id) as DatedPayment[]).reduce(
          (open, payment) => open - payment.amount,
          line.amount as number
        );
      return line.accrualId === null
        ? line.amount
        : (ctx.accrual(ctx.accrualRow(line.accrualId)).openAmount as number);
    };
    return lines.map((line) => {
      const open = openOf(line);
      const late = open > 0 && line.effectiveDueDate < asOf;
      const waiting: InstallmentState =
        open < line.amount ? "partial" : "waiting";
      const unpaid: InstallmentState = late ? "overdue" : waiting;
      return {
        ...line,
        open: asKurus(open),
        paid: asKurus(line.amount - open),
        state: open === 0 ? "paid" : unpaid,
        daysOverdue: late ? daysBetween(line.effectiveDueDate, asOf) : 0,
      };
    });
  };

  const byDay = (a: InstallmentStanding, b: InstallmentStanding): number =>
    a.effectiveDueDate.localeCompare(b.effectiveDueDate) || a.seq - b.seq;

  const getPlanStanding = (
    id: PlanId,
    options: { asOf?: string } = {}
  ): PlanStanding => {
    const asOf = dayOf(options.asOf);
    const lines = linesOf(plans.planOf(id), asOf);
    const sum = (
      of: readonly InstallmentStanding[],
      field: "amount" | "paid" | "open"
    ) => asKurus(of.reduce((total, line) => total + line[field], 0));
    const overdue = lines.filter((line) => line.state === "overdue");
    return {
      planId: id,
      asOf,
      total: sum(lines, "amount"),
      paid: sum(lines, "paid"),
      open: sum(lines, "open"),
      overdue: sum(overdue, "open"),
      overdueCount: overdue.length,
      next: lines.filter((line) => line.open > 0).toSorted(byDay)[0] ?? null,
      lines,
    };
  };

  const listDueInstallments = (
    query: DueInstallmentsQuery = {}
  ): DueInstallment[] => {
    const asOf = dayOf(query.asOf);
    const { where, params } = filtersOf([
      ["status", "active"],
      ["account_id", query.accountId],
    ]);
    return stores.plan
      .list({
        where: where.join(" AND "),
        params,
        orderBy: "date, created_at, id",
      })
      .map(toPlan)
      .flatMap((plan) =>
        linesOf(plan, asOf)
          .filter(
            (line) =>
              line.open > 0 &&
              (query.to === undefined || line.effectiveDueDate <= query.to) &&
              (query.overdueOnly !== true || line.state === "overdue")
          )
          .map((line) => ({
            ...line,
            accountId: plan.accountId,
            planName: plan.name,
            currency: plan.currency,
            direction: plan.direction,
            sourceType: plan.sourceType,
            sourceId: plan.sourceId,
          }))
      )
      .toSorted(byDay);
  };

  const pin: Standings["pin"] = (plan) => {
    if (plan.accrue !== "none" || ctx.options.planDebts === undefined) return;
    for (const line of linesOf(plan, plan.date))
      stores.installment.update(line.id, line.version, {
        settled_amount: line.paid,
      });
  };

  return {
    getPlanStanding,
    listDueInstallments,
    linesOf,
    paymentsOf,
    dayOf,
    pin,
  };
};

export { createStandings };
export type { Standings };
