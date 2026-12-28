import type { Row } from "@handijitcom/data";
import { getDaysInMonth } from "@handijitcom/date";
import { asKurus } from "@handijitcom/decimal";
import type { Kurus } from "@handijitcom/decimal";
import {
  fillText,
  validateAttendanceLineInput,
} from "@handijitcom/domain-billing-schedule";
import type {
  Accrual,
  AttendanceLineInput,
  BillingScheduleApi,
} from "@handijitcom/domain-billing-schedule";
import { formatLira } from "@handijitcom/tr";

import type { ChargeBook } from "./charges";
import type { Context } from "./context";

// Attendance lines (katılıma bağlı satır): a credit for the days a record was not attended or a
// charge for the days it was, one line per record, month and revenue item. Setting it again with
// other days replaces it; a refund never goes above what was charged.

type AttendancePart = Pick<BillingScheduleApi, "setAttendanceLine">;

const createAttendance = (
  ctx: Context,
  charges: ChargeBook
): AttendancePart => {
  const { texts } = ctx;

  /**
   * What can still be refunded: the record's ordinary charges of the month (all of its charges
   * when none names the month, as a plan's lines), of the revenue item when some carry it, less
   * the refunds already given on them.
   */
  const refundable = (input: AttendanceLineInput, key: string): Kurus => {
    const lines = ctx.all<Row>(
      `SELECT * FROM billingschedule_accrual
        WHERE account_id = ? AND source_type = ? AND source_id = ?
          AND reversal_of IS NULL AND reversed_by IS NULL
          AND (purpose IS NULL OR purpose = 'attendance_refund')`,
      input.accountId,
      input.sourceType,
      input.sourceId
    );
    const charged = lines.filter(
      (row) => row.purpose === null && row.side === "debit"
    );
    const refunds = lines.filter(
      (row) => row.purpose !== null && row.accrual_key !== key
    );
    const inMonth = (row: Row): boolean => row.period === input.period;
    const ofItem = (row: Row): boolean =>
      row.revenue_item_id === input.revenueItemId;
    const tests = [
      ...(charged.some(inMonth) ? [inMonth] : []),
      ...(charged.some(ofItem) ? [ofItem] : []),
    ];
    const sum = (rows: readonly Row[]): number =>
      rows
        .filter((row) => tests.every((test) => test(row)))
        .reduce((total, row) => total + (row.amount as number), 0);
    return asKurus(Math.max(0, sum(charged) - sum(refunds)));
  };

  const setAttendanceLine = (input: AttendanceLineInput): Accrual | null =>
    ctx.tx(() => {
      ctx.invalid(validateAttendanceLineInput(input, texts));
      const { kind, sourceType, sourceId, period, units, date } = input;
      ctx.account(input.accountId);
      const revenueItem = ctx.revenueItem(input.revenueItemId);
      const key = [
        "attendance",
        kind,
        sourceType,
        sourceId,
        period,
        ...(revenueItem === null ? [] : [revenueItem.id]),
      ].join(":");
      const amount = asKurus(units * input.unitAmount);
      const current = ctx.byKey(key);
      if (
        current !== undefined &&
        current.account_id === input.accountId &&
        current.amount === amount &&
        current.used_days === units
      )
        return ctx.accrual(current);
      if (kind === "refund" && units > 0) {
        const max = refundable(input, key);
        if (amount > max)
          ctx.fail("refundAboveCharge", {
            max: formatLira(max, { symbol: false }),
          });
      }
      if (current !== undefined) {
        const why = ctx.reasonFor(current, null);
        // The new line stands on `date`, in the month it corrects: the old one leaves that month too.
        const day = input.reversedOn ?? (current.date as string);
        charges.takeBackOf(current, why, day);
        ctx.reverse(current, why, day);
      }
      if (units === 0) return null;
      const [year, month] = period.split("-").map(Number) as [number, number];
      const isRefund = kind === "refund";
      return ctx.insertAccrual(
        {
          accountId: input.accountId,
          kind: "manual",
          side: isRefund ? "credit" : "debit",
          movementKind: "accrual",
          key,
          purpose: isRefund ? "attendance_refund" : "attendance_charge",
          revenueItemId: revenueItem?.id ?? null,
          sourceType,
          sourceId,
          period,
          usedDays: units,
          periodDays: getDaysInMonth(year, month),
          date,
          dueDate: input.dueDate ?? date,
          amount,
          reference: period,
          description:
            input.description ??
            fillText(
              isRefund
                ? texts.descriptions.attendanceRefund
                : texts.descriptions.attendanceCharge,
              { period, units }
            ),
        },
        input
      );
    });

  return { setAttendanceLine };
};

export { createAttendance };
