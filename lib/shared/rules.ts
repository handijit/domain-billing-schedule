import { addDays, daysBetween } from "@handijitcom/date";
import { allocate, asKurus, mulDiv } from "@handijitcom/decimal";
import type { Kurus } from "@handijitcom/decimal";
import { nextOccurrence, occurrencesBetween } from "@handijitcom/recurrence";
import type { CalendarRule, Occurrence } from "@handijitcom/recurrence";
import { HOLIDAY_COVERAGE, rollToBusinessDay } from "@handijitcom/tr-codes";

import type { PlanLine } from "../types/api";
import type { BusinessDayRule, PlanMethod } from "../types/model";

// The module's arithmetic, pure: proration by days, the periods of a schedule and the lines of
// a payment plan. Money goes through `@handijitcom/decimal` (rounded once, half away from zero;
// the kuruş difference on the last line), days through `@handijitcom/date`, holidays through
// `@handijitcom/tr-codes` and rules through `@handijitcom/recurrence`; nothing here keeps a
// calendar of its own.

/** A day after every due date: the far end of a search for a rule's occurrences. */
const LAST_DAY = "9999-12-31";

const later = (a: string, b: string): string => (a > b ? a : b);
const earlier = (a: string, b: string): string => (a < b ? a : b);

/**
 * `amount × usedDays ÷ periodDays`, rounded once to the minor unit: the charge of a period the
 * service covers in part (a contract that starts on the 16th of a 30-day month pays 15/30).
 */
const prorate = (
  amount: Kurus,
  usedDays: number,
  periodDays: number
): Kurus => {
  if (
    !Number.isSafeInteger(periodDays) ||
    periodDays < 1 ||
    !Number.isSafeInteger(usedDays) ||
    usedDays < 0 ||
    usedDays > periodDays
  )
    throw new RangeError(
      `prorate: usedDays must be 0 to periodDays and periodDays at least 1, received ${String(usedDays)} of ${String(periodDays)}`
    );
  return asKurus(mulDiv(amount, usedDays, periodDays));
};

/** The days of `[from, to]` both included (0 when `to` is before `from`). */
const daysIn = (from: string, to: string): number =>
  from > to ? 0 : daysBetween(from, to) + 1;

/**
 * The days of a period the service covers: the overlap of `[periodStart, periodEnd]` with
 * `[startsOn, endsOn]` (an open end runs on), both ends included.
 */
const coveredDays = (
  periodStart: string,
  periodEnd: string,
  startsOn: string,
  endsOn: string | null
): number =>
  daysIn(
    later(periodStart, startsOn),
    endsOn === null ? periodEnd : earlier(periodEnd, endsOn)
  );

/** Whether `@handijitcom/tr-codes`' holiday calendar reaches a day. */
const inHolidayCalendar = (date: string): boolean =>
  date >= HOLIDAY_COVERAGE.from && date <= HOLIDAY_COVERAGE.to;

/**
 * A due date moved off a weekend day or a public holiday as the rule says. A day the holiday
 * calendar does not reach throws `@handijitcom/tr-codes`' `RangeError` (the service refuses it
 * first, `outsideHolidayCalendar`).
 */
const rollDue = (date: string, rule: BusinessDayRule): string =>
  rule === "none" ? date : rollToBusinessDay(date, rule);

/** One period of a schedule's rule. */
type Period = {
  /** The occurrence's stable key: a period's identity for the unique key. */
  key: string;
  start: string;
  end: string;
  /** `YYYY-MM` of its first day. */
  period: string;
};

/**
 * The periods of a schedule's rule that start from `from` to `to` (both included): each starts
 * on an occurrence and ends the day before the next one would start, also past the rule's end.
 * The rule must have no time, exceptions or holiday handling (`isPeriodRule`).
 */
const periodsBetween = (
  rule: CalendarRule,
  from: string,
  to: string
): Period[] => {
  const open = Object.fromEntries(
    Object.entries(rule).filter(([field]) => field !== "end")
  ) as CalendarRule;
  return occurrencesBetween(rule, from, to, { limit: 100_000 }).map(
    (occurrence: Occurrence) => {
      // The open rule never ends and repeats (daily to yearly), so it always has a next start.
      const next = nextOccurrence(
        open,
        addDays(occurrence.planned, 1)
      ) as Occurrence;
      return {
        key: occurrence.key,
        start: occurrence.planned,
        end: addDays(next.planned, -1),
        period: occurrence.planned.slice(0, 7),
      };
    }
  );
};

/**
 * Whether a rule can give a schedule its periods: an all-day rule whose occurrences are its
 * planned days (no exceptions, no holiday handling). The due date has its own business-day rule.
 */
const isPeriodRule = (rule: CalendarRule): boolean =>
  rule.time === undefined &&
  rule.except === undefined &&
  rule.nonBusinessDay === undefined;

/** The first `count` occurrence days of a rule: a plan's due dates. */
const lineDates = (rule: CalendarRule, count: number): string[] =>
  occurrencesBetween(rule, rule.start, LAST_DAY, { limit: count }).map(
    (occurrence) => occurrence.date
  );

/** The monthly rule of a plan's lines from the first due date: one line a month, `count` times. */
const monthlyRule = (firstDue: string, count: number): CalendarRule => ({
  schema: 1,
  frequency: "monthly",
  start: firstDue,
  end: { count },
});

/** What `planLines` takes. */
type PlanLinesInput = {
  method: PlanMethod;
  /** The whole amount, the down payment included. */
  total: Kurus;
  downPayment: Kurus;
  /** The down payment's due date. */
  downPaymentDate: string;
  /** The lines' due dates after the down payment (`equal`). */
  dueDates: readonly string[];
  /** The lines of `manual`, in order. */
  lines?: readonly { dueDate: string; amount: Kurus }[];
};

/**
 * The lines of a payment plan: the down payment (when there is one) and then the lines of the
 * method. `equal` splits the rest into equal parts, the kuruş difference on the last
 * (`lastShare`, ORTAK §4); `manual` takes the lines as given.
 */
const planLines = (input: PlanLinesInput): PlanLine[] => {
  const lines: PlanLine[] =
    input.downPayment > 0
      ? [
          {
            kind: "down_payment",
            dueDate: input.downPaymentDate,
            amount: input.downPayment,
          },
        ]
      : [];
  if (input.method === "manual") {
    for (const line of input.lines ?? [])
      lines.push({
        kind: "installment",
        dueDate: line.dueDate,
        amount: line.amount,
      });
    return lines;
  }
  const parts = allocate(
    input.total - input.downPayment,
    input.dueDates.map(() => 1),
    "lastShare"
  );
  input.dueDates.forEach((dueDate, index) =>
    lines.push({
      kind: "installment",
      dueDate,
      amount: asKurus(parts[index] as number),
    })
  );
  return lines;
};

export {
  coveredDays,
  daysIn,
  inHolidayCalendar,
  isPeriodRule,
  LAST_DAY,
  lineDates,
  monthlyRule,
  periodsBetween,
  planLines,
  prorate,
  rollDue,
};
export type { Period, PlanLinesInput };
