import { describe, expect, test } from "vitest";

import type { AttendanceLineInput } from "../../lib/index";
import { MISSING, openOn, rate, refused, setup, tl } from "../support/billing";

const SOURCE = { sourceType: "test.enrolment", sourceId: "e1" };

const world = () => {
  const base = setup();
  const meals = base.service.saveRevenueItem({ name: "Yemek" });
  const set = (more: Partial<AttendanceLineInput> = {}) =>
    base.service.setAttendanceLine({
      accountId: base.ali,
      kind: "refund",
      ...SOURCE,
      period: "2026-11",
      units: 3,
      unitAmount: tl(100),
      date: "2026-11-30",
      ...more,
    });
  const accrue = (amount: number, more: object = {}) =>
    base.service.accrue({
      accountId: base.ali,
      amount: tl(amount),
      date: "2026-11-01",
      period: "2026-11",
      ...SOURCE,
      ...more,
    });
  const most = (work: () => unknown): string => {
    try {
      work();
    } catch (error) {
      return (error as Error).message;
    }
    return "";
  };
  return { ...base, meals, set, accrue, most };
};

describe("attendance lines", () => {
  test("a refund by days: set again it changes, 0 takes it back", () => {
    const { ali, set, accrue, balanceOf } = world();
    accrue(2_000);
    const line = set();
    expect(line).toMatchObject({
      side: "credit",
      purpose: "attendance_refund",
      amount: tl(300),
      usedDays: 3,
      periodDays: 30,
      period: "2026-11",
      description: "2026-11 devamsızlık iadesi (3 gün)",
    });
    expect(set()?.id).toBe(line?.id);
    expect(balanceOf(ali)).toBe(tl(1_700));
    const more = set({ units: 5, description: "Kasım yemek" });
    expect(more?.id).not.toBe(line?.id);
    expect(more?.description).toBe("Kasım yemek");
    expect(balanceOf(ali)).toBe(tl(1_500));
    expect(set({ units: 0 })).toBeNull();
    expect(set({ units: 0 })).toBeNull();
    expect(balanceOf(ali)).toBe(tl(2_000));
    refused(() => set({ units: 31 }), "invalid");
    refused(() => set({ accountId: MISSING as never }), "accountNotFound");
  });

  test("a refund is at most what was charged, less the other refunds", () => {
    const { meals, set, accrue, most } = world();
    expect(most(() => set())).toBe(
      "İade, yazılan borcu aşıyor. En çok 0,00 iade edilebilir."
    );
    accrue(250);
    expect(most(() => set())).toContain("En çok 250,00");
    // Another month's charge does not count.
    accrue(5_000, { period: "2026-10" });
    expect(most(() => set())).toContain("En çok 250,00");
    // An item's refund is measured on the item's charges.
    accrue(320, { revenueItemId: meals.id });
    const item = { revenueItemId: meals.id };
    expect(set(item)?.revenueItemId).toBe(meals.id);
    expect(most(() => set({ ...item, units: 4 }))).toContain("En çok 320,00");
    // Without an item: all of the month (570,00) less the 300,00 given.
    expect(most(() => set())).toContain("En çok 270,00");
    expect(set({ units: 2 })?.amount).toBe(tl(200));
  });

  test("a yearly plan names no month: all of it is the limit", () => {
    const { service, ali, set, most } = world();
    service.createPlan({
      accountId: ali,
      name: "Yıllık",
      date: "2026-09-01",
      total: tl(500),
      count: 5,
      firstDue: "2026-09-30",
      ...SOURCE,
    });
    expect(set({ units: 4 })?.amount).toBe(tl(400));
    expect(most(() => set({ period: "2026-12", units: 2 }))).toContain(
      "En çok 100,00"
    );
  });

  test("a charge for days attended has no limit, and its interest goes with it", () => {
    const { service, ali, supplier, usd, set, balanceOf } = world();
    const charge = { kind: "charge", dueDate: "2026-12-10" } as const;
    const line = set(charge);
    expect(line).toMatchObject({
      side: "debit",
      purpose: "attendance_charge",
      dueDate: "2026-12-10",
      description: "2026-11 katılım ücreti (3 gün)",
    });
    service.saveLateRule({
      name: "Genel",
      isGeneral: true,
      ratePct: 300 as never,
      startsOn: "2026-01-01",
    });
    expect(service.applyLateCharges({ asOf: "2027-01-09" })).toMatchObject([
      { amount: 900 },
    ]);
    // Corrected to another payer: the line and its interest leave the first one.
    set({ ...charge, accountId: supplier });
    expect([balanceOf(ali), balanceOf(supplier)]).toEqual([0, tl(300)]);
    const foreign = { ...charge, accountId: usd, period: "2026-12" };
    refused(() => set(foreign), "rateRequired");
    expect(set({ ...foreign, rate: rate(40) })?.currency).toBe("USD");
  });

  test("a line replaced on a later day stands until that day", () => {
    const base = world();
    const { ali, set } = base;
    const charge = { kind: "charge" } as const;
    set(charge);
    const owed = (amount: number) => [
      { account_id: ali, side: "debit", open_amount: tl(amount) },
    ];
    refused(() => set({ ...charge, units: 5, reversedOn: "x" }), "invalid");
    set({
      ...charge,
      units: 5,
      date: "2026-12-15",
      reversedOn: "2026-12-15",
    });
    expect(openOn(base, "2026-11-30")).toEqual(owed(300));
    expect(openOn(base, "2026-12-14")).toEqual(owed(300));
    expect(openOn(base, "2026-12-15")).toEqual(owed(500));
    // Taken back without a day: as if the second line never was.
    set({ ...charge, units: 0 });
    expect(openOn(base, "2026-12-14")).toEqual(owed(300));
    expect(openOn(base, "2026-12-15")).toEqual([]);
  });
});
