import type { Row } from "@handijitcom/data";
import { daysBetween } from "@handijitcom/date";
import {
  ACCRUAL_SOURCE_TYPE,
  validateAccrualInput,
  validateCancelPeriodInput,
} from "@handijitcom/domain-billing-schedule";
import type {
  Accrual,
  AccrualId,
  AccrualInput,
  AccrualQuery,
  BillingScheduleApi,
  CancelPeriodInput,
  CancelPeriodResult,
  OverdueAccrual,
  OverdueQuery,
  Page,
} from "@handijitcom/domain-billing-schedule";

import type { ChargeBook } from "./charges";
import { filtersOf } from "./context";
import type { Context } from "./context";

// Lines by hand, their reversal, the lists, the overdue lines and a period's cancellation. A
// line is never changed: a correction is its reversal, posted to the party ledger as the
// opposite movement in the same transaction.

const LIVE = "reversal_of IS NULL AND reversed_by IS NULL";

type AccrualsPart = Pick<
  BillingScheduleApi,
  | "getAccrual"
  | "listAccruals"
  | "listOverdue"
  | "accrue"
  | "reverseAccrual"
  | "cancelPeriod"
>;

const createAccruals = (ctx: Context, charges: ChargeBook): AccrualsPart => {
  const { texts } = ctx;

  const getAccrual = (id: AccrualId): Accrual =>
    ctx.accrual(ctx.accrualRow(id));

  const listAccruals = (query: AccrualQuery = {}): Page<Accrual> => {
    const { where, params } = filtersOf([
      ["account_id", query.accountId],
      ["plan_id", query.planId],
      ["schedule_id", query.scheduleId],
      ["recurring_id", query.recurringId],
      ["revenue_item_id", query.revenueItemId],
      ["source_type", query.sourceType],
      ["source_id", query.sourceId],
      ["kind", query.kind],
      ["date >= ?", query.from],
      ["date <= ?", query.to],
    ]);
    if (query.includeReversed !== true) where.push(LIVE);
    const clause = where.length === 0 ? "" : `WHERE ${where.join(" AND ")}`;
    const total = (
      ctx.get<{ n: number }>(
        `SELECT count(*) AS n FROM billingschedule_accrual ${clause}`,
        ...params
      ) as { n: number }
    ).n;
    const rows = ctx.all<Row>(
      `SELECT * FROM billingschedule_accrual ${clause}
        ORDER BY date, created_at, id LIMIT ? OFFSET ?`,
      ...params,
      query.limit ?? 1000,
      query.offset ?? 0
    );
    return { rows: rows.map(ctx.accrual), total };
  };

  const listOverdue = (query: OverdueQuery = {}): OverdueAccrual[] => {
    const asOf = query.asOf ?? ctx.today();
    ctx.checkDays({ asOf });
    const { where, params } = filtersOf([
      ["account_id", query.accountId],
      ["schedule_id", query.scheduleId],
      ["plan_id", query.planId],
      ["source_type", query.sourceType],
      ["source_id", query.sourceId],
    ]);
    const rows = ctx.all<Row>(
      `SELECT * FROM billingschedule_accrual
        WHERE ${[LIVE, "due_date < ?", ...where].join(" AND ")}
        ORDER BY due_date, date, created_at, id`,
      asOf,
      ...params
    );
    // A postponed line is expected later than its due date, never earlier.
    return rows
      .flatMap((row) => {
        const line = ctx.accrual(row);
        if (line.openAmount === null || line.openAmount <= 0) return [];
        if (line.effectiveDueDate >= asOf) return [];
        return [
          {
            ...line,
            openAmount: line.openAmount,
            daysOverdue: daysBetween(line.effectiveDueDate, asOf),
          },
        ];
      })
      .toSorted((a, b) => a.effectiveDueDate.localeCompare(b.effectiveDueDate));
  };

  const accrue = (input: AccrualInput): Accrual =>
    ctx.tx(() => {
      ctx.invalid(validateAccrualInput(input, texts));
      const key =
        input.key ??
        (input.sourceType !== undefined &&
        input.sourceType !== null &&
        input.period !== undefined &&
        input.period !== null
          ? `source:${input.sourceType}:${input.sourceId as string}:${input.period}${
              typeof input.revenueItemId === "string"
                ? `:${input.revenueItemId}`
                : ""
            }`
          : null);
      const existing = key === null ? undefined : ctx.byKey(key);
      if (existing !== undefined) {
        const same =
          existing.account_id === input.accountId &&
          existing.amount === input.amount &&
          existing.side === (input.side ?? "debit");
        if (!same)
          ctx.fail("keyConflict", { key: input.period ?? (key as string) });
        return ctx.accrual(existing);
      }
      return ctx.insertAccrual(
        {
          accountId: input.accountId,
          kind: "manual",
          side: input.side ?? "debit",
          movementKind: "accrual",
          key,
          sourceType: input.sourceType ?? null,
          sourceId: input.sourceId ?? null,
          revenueItemId: ctx.revenueItem(input.revenueItemId)?.id ?? null,
          period: input.period ?? null,
          date: input.date,
          dueDate: input.dueDate ?? input.date,
          amount: input.amount,
          reference: input.reference ?? input.period ?? "",
          description: input.description ?? null,
        },
        input
      );
    });

  const reverseAccrual = (
    id: AccrualId,
    reason: string | null = null,
    date?: string
  ): Accrual =>
    ctx.tx(() => {
      ctx.checkDays({ date });
      const row = ctx.accrualRow(id);
      if (row.kind === "reversal") ctx.fail("notReversible");
      if (row.reversed_by !== null) ctx.fail("alreadyReversed");
      const why = ctx.reasonFor(row, reason);
      // Late interest and discounts go with the debt they are about.
      charges.takeBackOf(row, why, date);
      const reversal = ctx.reverse(row, why, date);
      charges.settleLine(row);
      // A plan line taken back waits again: `runPlans` posts it anew on its due date.
      if (row.installment_id !== null) {
        const line = ctx.stores.installment.require(
          row.installment_id as string
        );
        ctx.stores.installment.update(
          line.id as string,
          line.version as number,
          { status: "planned", accrual_id: null }
        );
      }
      return reversal;
    });

  const cancelPeriod = (input: CancelPeriodInput): CancelPeriodResult =>
    ctx.tx(() => {
      ctx.invalid(validateCancelPeriodInput(input, texts));
      const kinds = input.kinds ?? ["periodic"];
      const where = [
        "period = ?",
        LIVE,
        `kind IN (${kinds.map(() => "?").join(", ") || "NULL"})`,
      ];
      const params: string[] = [input.period, ...kinds];
      if (input.accountId !== undefined) {
        where.push("account_id = ?");
        params.push(input.accountId);
      }
      if (input.scheduleIds !== undefined) {
        where.push(
          `schedule_id IN (${input.scheduleIds.map(() => "?").join(", ") || "NULL"})`
        );
        params.push(...input.scheduleIds);
      }
      const rows = ctx.all<Row>(
        `SELECT * FROM billingschedule_accrual WHERE ${where.join(" AND ")}
          ORDER BY due_date, id`,
        ...params
      );
      const result: CancelPeriodResult = { reversed: [], skipped: [] };
      for (const row of rows) {
        // Only a line nothing was paid of: a payment matched to it would lose its debt.
        if (
          ctx.accrual(row).openAmount !== row.amount ||
          charges.isPaid(ACCRUAL_SOURCE_TYPE, row.id as string)
        ) {
          result.skipped.push(row.id as AccrualId);
          continue;
        }
        const why = ctx.reasonFor(row, input.reason);
        charges.takeBackOf(row, why, input.date);
        result.reversed.push(ctx.reverse(row, why, input.date));
        charges.settleLine(row);
      }
      return result;
    });

  return {
    getAccrual,
    listAccruals,
    listOverdue,
    accrue,
    reverseAccrual,
    cancelPeriod,
  };
};

export { createAccruals };
