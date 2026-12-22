import { addDays, daysBetween } from "@handijitcom/date";
import { asKurus, divideRounded, mulDiv } from "@handijitcom/decimal";
import type { Kurus, Pct2 } from "@handijitcom/decimal";

import type { LateBasis, LateRate } from "../types/model";

// Late interest and the early payment discount, pure. The rate is always the caller's: nothing
// here knows, or suggests, a legal one.

/** A payment that closed part of a debt, on the day it did. */
type DatedPayment = {
  date: string;
  amount: number;
};

/** What `lateCharge` takes. */
type LateChargeInput = {
  /** The whole debt. */
  amount: Kurus;
  dueDate: string;
  /** The parts of the debt closed so far, in any order. */
  payments: readonly DatedPayment[];
  /** The day the interest is counted to, included. */
  asOf: string;
  basis: LateBasis;
  /** The rate of the days before the first dated rate (every day when there is none). */
  ratePct: Pct2;
  /** Dated rates, each from its day on; a day takes the latest one begun. Default none. */
  rates?: readonly LateRate[];
  /** Default 0. */
  graceDays?: number;
  /** Days up to this one, included, are not counted (they were charged already). */
  countedTo?: string;
};

/** What `lateCharge` found. */
type LateCharge = {
  /** The interest, rounded once. */
  charge: Kurus;
  /** Days past the due date on `asOf` (0 when not late). */
  daysLate: number;
  /** What was still open on `asOf`. */
  open: Kurus;
};

const DIVISORS: Readonly<Record<LateBasis, bigint>> = {
  monthly30: 30n,
  annual365: 365n,
  annual360: 360n,
};

/**
 * Simple late interest (gecikme farkı): the open amount × the day's rate × the days it stayed
 * open after the due date ÷ 30 (a monthly rate) or ÷ 365 or 360 (a yearly one), summed over the
 * stretches between payments and rate changes and rounded once; never compounded. A debt paid
 * in full within `graceDays` is charged nothing and nothing is charged before the grace ends;
 * after it the days count from the due date.
 */
const lateCharge = (input: LateChargeInput): LateCharge => {
  const { amount, dueDate, asOf, ratePct, basis, graceDays = 0 } = input;
  const payments = input.payments
    .filter((payment) => payment.date <= asOf)
    .toSorted((a, b) => a.date.localeCompare(b.date));
  const rates = (input.rates ?? []).toSorted((a, b) =>
    a.from.localeCompare(b.from)
  );
  const openOn = (day: string): number =>
    Math.max(
      0,
      payments.reduce(
        (open, payment) => (payment.date <= day ? open - payment.amount : open),
        amount as number
      )
    );
  const open = asKurus(openOn(asOf));
  const daysLate = Math.max(0, daysBetween(dueDate, asOf));
  const graceEnd = addDays(dueDate, graceDays);
  const start =
    input.countedTo !== undefined && input.countedTo > dueDate
      ? input.countedTo
      : dueDate;
  if (asOf <= graceEnd || asOf <= start || openOn(graceEnd) === 0)
    return { charge: asKurus(0), daysLate, open };
  const rateOn = (day: string): number =>
    rates.reduce(
      (rate, each) => (each.from <= day ? each.ratePct : rate),
      ratePct as number
    );
  // The balance changes after a payment's day and the rate on a dated rate's first day: the days
  // in (cursor, edge] all have one balance and one rate.
  const edges = [
    ...payments.map((payment) => payment.date),
    ...rates.map((rate) => addDays(rate.from, -1)),
    asOf,
  ]
    .filter((day) => day > start && day <= asOf)
    .toSorted((a, b) => a.localeCompare(b));
  let cursor = start;
  let sum = 0n;
  for (const edge of edges) {
    sum +=
      BigInt(openOn(cursor)) *
      BigInt(daysBetween(cursor, edge)) *
      BigInt(rateOn(addDays(cursor, 1)));
    cursor = edge;
  }
  return {
    charge: asKurus(Number(divideRounded(sum, 10_000n * DIVISORS[basis]))),
    daysLate,
    open,
  };
};

/** The discount of closing `amount` of a debt early: `amount × ratePct`, rounded once. */
const earlyDiscount = (amount: Kurus, ratePct: Pct2): Kurus =>
  asKurus(mulDiv(amount, ratePct, 10_000));

/**
 * The discount an early payment of `paid` earned, the payment being what is left after it: at
 * 2 %, 9 800 paid closes 10 000 and earns 200.
 */
const paidEarlyDiscount = (paid: Kurus, ratePct: Pct2): Kurus =>
  asKurus(mulDiv(paid, ratePct, 10_000 - ratePct));

/** The last day a payment is early on: `minDays` before the due date. */
const lastEarlyDay = (dueDate: string, minDays: number): string =>
  addDays(dueDate, -minDays);

export { earlyDiscount, lastEarlyDay, lateCharge, paidEarlyDiscount };
export type { DatedPayment, LateCharge, LateChargeInput };
