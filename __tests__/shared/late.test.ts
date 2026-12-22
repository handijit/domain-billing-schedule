import { asKurus, asPct2 } from "@handijitcom/decimal";
import { describe, expect, test } from "vitest";

import {
  earlyDiscount,
  lastEarlyDay,
  lateCharge,
  paidEarlyDiscount,
} from "../../lib/index";
import type { LateChargeInput } from "../../lib/index";

const base: LateChargeInput = {
  amount: asKurus(100_000),
  dueDate: "2026-01-01",
  payments: [],
  asOf: "2026-01-31",
  basis: "monthly30",
  ratePct: asPct2(300),
};
const late = (more: Partial<LateChargeInput> = {}) =>
  lateCharge({ ...base, ...more });

describe("late interest", () => {
  test("a month's rate over 30 days, a year's over 365 or 360", () => {
    // 1 000,00 × 3 % × 30 / 30 = 30,00.
    expect(late()).toEqual({ charge: 3_000, daysLate: 30, open: 100_000 });
    expect(late({ asOf: "2026-01-11" }).charge).toBe(1_000);
    // 1 000,00 × 36,5 % × 30 / 365 = 30,00; / 360 = 30,42.
    const yearly = { ratePct: asPct2(3_650) };
    expect(late({ basis: "annual365", ...yearly }).charge).toBe(3_000);
    expect(late({ basis: "annual360", ...yearly }).charge).toBe(3_042);
  });

  test("not late on the due date or before it, nor without a rate", () => {
    expect(late({ asOf: "2026-01-01" })).toEqual({
      charge: 0,
      daysLate: 0,
      open: 100_000,
    });
    expect(late({ asOf: "2025-12-01" }).daysLate).toBe(0);
    expect(late({ ratePct: asPct2(0) }).charge).toBe(0);
  });

  test("each day on what was open that day, payments in any order", () => {
    // 10 days × 1 000 + 10 × 600 + 10 × 100 → 17 000 × 3 % / 30 = 17,00.
    const payments = [
      { date: "2026-01-21", amount: 50_000 },
      { date: "2026-01-11", amount: 40_000 },
      { date: "2026-02-10", amount: 10_000 },
    ];
    expect(late({ payments })).toEqual({
      charge: 1_700,
      daysLate: 30,
      open: 10_000,
    });
    // Paid on the due date or before: no day is late. Overpaid: never below zero.
    expect(
      late({ payments: [{ date: "2026-01-01", amount: 100_000 }] }).charge
    ).toBe(0);
    expect(
      late({ payments: [{ date: "2026-01-11", amount: 150_000 }] })
    ).toEqual({ charge: 1_000, daysLate: 30, open: 0 });
  });

  test("dated rates price only their own days", () => {
    const rates = [
      { from: "2026-01-22", ratePct: asPct2(900) },
      { from: "2026-01-12", ratePct: asPct2(600) },
    ];
    // Ten days each at 3, 6 and 9 %.
    expect(late({ rates }).charge).toBe(6_000);
  });

  test("the grace: nothing within it, from the due date after it", () => {
    expect(late({ graceDays: 10, asOf: "2026-01-11" }).charge).toBe(0);
    expect(late({ graceDays: 10, asOf: "2026-01-12" }).charge).toBe(1_100);
    expect(
      late({
        graceDays: 10,
        payments: [{ date: "2026-01-11", amount: 100_000 }],
      }).charge
    ).toBe(0);
  });

  test("days counted before are not counted again", () => {
    expect(late({ countedTo: "2026-01-21" }).charge).toBe(1_000);
    expect(late({ countedTo: "2026-02-21" }).charge).toBe(0);
    expect(late({ countedTo: "2025-12-21" }).charge).toBe(3_000);
  });

  test("large amounts stay exact", () => {
    expect(
      late({ amount: asKurus(900_000_000_000_000), asOf: "2026-01-02" }).charge
    ).toBe(900_000_000_000);
  });
});

describe("the early discount", () => {
  test("of the debt, and earned by what was paid", () => {
    expect(earlyDiscount(asKurus(1_000_000), asPct2(200))).toBe(20_000);
    expect(paidEarlyDiscount(asKurus(980_000), asPct2(200))).toBe(20_000);
    expect(paidEarlyDiscount(asKurus(490_000), asPct2(200))).toBe(10_000);
    expect(lastEarlyDay("2026-03-01", 5)).toBe("2026-02-24");
  });
});
