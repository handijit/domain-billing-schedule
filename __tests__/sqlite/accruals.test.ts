import type { AccountId } from "@handijitcom/domain-party";
import { describe, expect, test } from "vitest";

import type { AccrualId } from "../../lib/index";
import {
  MISSING,
  monthly,
  openOn,
  rate,
  refused,
  setup,
  tl,
} from "../support/billing";

const free0 = (accountId: AccountId) => ({
  accountId,
  amount: tl(2),
  date: "2026-11-05",
});

describe("lines by hand and their reversal", () => {
  test("a charge by hand: its default key, the same charge again, another refused", () => {
    const { service, ali, supplier, usd, balanceOf } = setup();
    const input = {
      accountId: ali,
      amount: tl(80),
      date: "2026-11-02",
      period: "2026-11",
      sourceType: "safekeeping.item",
      sourceId: "0193a3c4-7e21-7a3b-9c4d-00000000d001",
    };
    const line = service.accrue(input);
    expect(line).toMatchObject({
      kind: "manual",
      side: "debit",
      key: "source:safekeeping.item:0193a3c4-7e21-7a3b-9c4d-00000000d001:2026-11",
      dueDate: "2026-11-02",
      reference: "2026-11",
      description: null,
    });
    expect(service.accrue(input).id).toBe(line.id);
    refused(
      () => service.accrue({ ...input, amount: tl(81) }),
      "keyConflict",
      "CONFLICT"
    );
    refused(
      () => service.accrue({ ...input, accountId: supplier }),
      "keyConflict"
    );
    refused(() => service.accrue({ ...input, side: "credit" }), "keyConflict");
    const credit = service.accrue({
      accountId: ali,
      amount: tl(5),
      date: "2026-11-03",
      dueDate: "2026-11-30",
      side: "credit",
      key: "iade-1",
      reference: "İADE",
      description: "İade",
    });
    expect([credit.key, credit.side, credit.reference]).toEqual([
      "iade-1",
      "credit",
      "İADE",
    ]);
    expect(
      service.reverseAccrual(
        service.accrue({ ...free0(ali), side: "credit" }).id
      ).side
    ).toBe("debit");
    // Without a source or a period there is no key: each call writes a line.
    const free = { accountId: ali, amount: tl(1), date: "2026-11-04" };
    expect(service.accrue(free).id).not.toBe(service.accrue(free).id);
    expect(service.accrue({ ...free, period: "2026" }).key).toBeNull();
    expect(balanceOf(ali)).toBe(8_000 - 500 + 300);
    expect(
      service.accrue({
        accountId: usd,
        amount: 100 as never,
        date: "2026-11-04",
        rate: rate(40),
      }).amountBase
    ).toBe(4_000);
    expect(
      refused(() => service.accrue({ ...free, amount: 0 as never }), "invalid")
    ).toEqual({
      amount: "Sıfırdan büyük bir tutar girin.",
    });
  });

  test("a reversal posts the opposite movement once; a reversal is never reversed", () => {
    const events: string[] = [];
    const { service, ali, balanceOf } = setup({
      onEvent: (e) => events.push(e.type),
    });
    const line = service.accrue({
      accountId: ali,
      amount: tl(40),
      date: "2026-11-02",
      reference: "R-1",
    });
    const reversal = service.reverseAccrual(line.id);
    expect(reversal).toMatchObject({
      kind: "reversal",
      side: "credit",
      key: null,
      reversalOf: line.id,
      description: "İptal: R-1",
      openAmount: null,
    });
    expect(service.getAccrual(line.id)).toMatchObject({
      reversedBy: reversal.id,
      openAmount: null,
    });
    expect(balanceOf(ali)).toBe(0);
    refused(
      () => service.reverseAccrual(line.id),
      "alreadyReversed",
      "WRONG_STATUS"
    );
    refused(
      () => service.reverseAccrual(reversal.id),
      "notReversible",
      "WRONG_STATUS"
    );
    refused(
      () => service.getAccrual(MISSING as AccrualId),
      "notFound",
      "NOT_FOUND"
    );
    expect(events).toEqual(["accrual.posted", "accrual.reversed"]);
  });

  test("a line taken back on a later day is still owed at the month's end", () => {
    const base = setup();
    const { service, ali } = base;
    const line = service.accrue({
      accountId: ali,
      amount: tl(3_100),
      date: "2026-01-05",
    });
    const before = openOn(base, "2026-01-31");
    expect(before).toEqual([
      { account_id: ali, side: "debit", open_amount: tl(3_100) },
    ]);
    refused(
      () => service.reverseAccrual(line.id, null, "20.02.2026"),
      "invalid"
    );
    const reversal = service.reverseAccrual(line.id, null, "2026-02-20");
    expect(reversal.date).toBe("2026-02-20");
    expect(openOn(base, "2026-01-31")).toEqual(before);
    expect(openOn(base, "2026-02-19")).toEqual(before);
    expect(openOn(base, "2026-02-20")).toEqual([]);
  });

  test("the interest on the line goes back on the same day", () => {
    const base = setup();
    const { service, ali } = base;
    service.saveLateRule({
      name: "Genel",
      isGeneral: true,
      ratePct: 300 as never,
      startsOn: "2026-01-01",
    });
    const line = service.accrue({
      accountId: ali,
      amount: tl(100),
      date: "2026-01-05",
    });
    expect(service.applyLateCharges({ asOf: "2026-02-04" })).toHaveLength(1);
    const before = openOn(base, "2026-02-10");
    expect(before).toHaveLength(2);
    service.reverseAccrual(line.id, "Yanlış", "2026-02-20");
    expect(openOn(base, "2026-02-10")).toEqual(before);
    expect(openOn(base, "2026-02-20")).toEqual([]);
  });

  test("without a day it goes back today, with one before the line's own on the line's day", () => {
    for (const [day, on, open] of [
      [undefined, "2026-11-12", 1],
      ["2025-12-31", "2026-01-05", 0],
    ] as const) {
      const base = setup();
      const line = base.service.accrue({
        accountId: base.ali,
        amount: tl(10),
        date: "2026-01-05",
      });
      expect(base.service.reverseAccrual(line.id, null, day).date).toBe(on);
      expect(openOn(base, "2026-01-31")).toHaveLength(open);
      expect(openOn(base, "2026-11-12")).toEqual([]);
    }
    // A line of a day to come has no earlier day to go back on.
    const { service, ali } = setup();
    const ahead = service.accrue({
      accountId: ali,
      amount: tl(10),
      date: "2027-01-05",
    });
    expect(service.reverseAccrual(ahead.id).date).toBe("2027-01-05");
  });
});

describe("lists", () => {
  test("accrual lines by filter, live ones by default, a page at a time", () => {
    const { service, ali, supplier } = setup();
    const s = service.saveSchedule({
      accountId: ali,
      amount: tl(10),
      rule: monthly("2026-09-01"),
      startsOn: "2026-09-01",
    });
    service.runSchedules({ upTo: "2026-11-30" });
    const plan = service.createPlan({
      accountId: supplier,
      name: "P",
      date: "2026-10-05",
      total: tl(20),
      count: 1,
      firstDue: "2026-10-05",
    });
    const r = service.saveRecurring({
      name: "R",
      rule: monthly("2026-10-20"),
      accountId: ali,
      amount: tl(1),
    });
    service.runRecurring({ asOf: "2026-10-31" });
    const manual = service.accrue({
      accountId: ali,
      amount: tl(3),
      date: "2026-10-10",
      sourceType: "x.y",
      sourceId: "1",
    });
    service.reverseAccrual(manual.id);
    const page = service.listAccruals({ limit: 2, offset: 1 });
    expect([page.total, page.rows.map((l) => l.date)]).toEqual([
      5,
      ["2026-10-01", "2026-10-05"],
    ]);
    expect(service.listAccruals({ scheduleId: s.id }).total).toBe(3);
    expect(service.listAccruals({ planId: plan.id }).total).toBe(1);
    expect(service.listAccruals({ recurringId: r.id }).total).toBe(1);
    expect(service.listAccruals({ accountId: supplier }).total).toBe(1);
    expect(
      service.listAccruals({
        kind: "periodic",
        from: "2026-10-01",
        to: "2026-10-31",
      }).total
    ).toBe(1);
    expect(
      service.listAccruals({ sourceType: "x.y", sourceId: "1" }).total
    ).toBe(0);
    expect(
      service.listAccruals({ sourceType: "x.y", includeReversed: true }).total
    ).toBe(2);
    expect(
      service.listAccruals().rows.every((l) => l.openAmount !== null)
    ).toBe(true);
  });

  test("overdue lines: due before the day, something still open", () => {
    const { service, ali, supplier, collect } = setup();
    const s = service.saveSchedule({
      accountId: ali,
      sourceType: "contract.contract",
      sourceId: "c-1",
      amount: tl(100),
      rule: monthly("2026-09-01"),
      startsOn: "2026-09-01",
      dueOffsetDays: 5,
    });
    service.runSchedules({ upTo: "2026-11-30" });
    service.accrue({ accountId: supplier, amount: tl(7), date: "2026-11-01" });
    collect(ali, tl(150), "2026-10-01");
    // Today is 12 November 2026 in Istanbul: September is paid, October half, November's due is the 6th.
    const overdue = service.listOverdue();
    expect(
      overdue.map((l) => [l.dueDate, l.openAmount, l.daysOverdue])
    ).toEqual([
      ["2026-10-06", 5_000, 37],
      ["2026-11-01", 700, 11],
      ["2026-11-06", 10_000, 6],
    ]);
    expect(
      service
        .listOverdue({
          asOf: "2026-11-06",
          sourceType: "contract.contract",
          sourceId: "c-1",
          scheduleId: s.id,
          accountId: ali,
        })
        .map((l) => l.dueDate)
    ).toEqual(["2026-10-06"]);
    expect(service.listOverdue({ planId: MISSING as never })).toEqual([]);
    expect(
      refused(() => service.listOverdue({ asOf: "12.11.2026" }), "invalid")
    ).toEqual({
      asOf: "Geçerli bir tarih girin (GG.AA.YYYY).",
    });
  });
});

describe("a period's cancellation", () => {
  test("open lines of the period are reversed, paid ones left; a run charges the period anew", () => {
    const { service, ali, supplier, collect, balanceOf } = setup();
    const a = service.saveSchedule({
      accountId: ali,
      amount: tl(100),
      rule: monthly("2026-11-01"),
      startsOn: "2026-11-01",
    });
    const b = service.saveSchedule({
      accountId: supplier,
      amount: tl(100),
      rule: monthly("2026-11-01"),
      startsOn: "2026-11-01",
    });
    service.runSchedules({ upTo: "2026-12-31" });
    const [november] = service.listAccruals({
      accountId: ali,
      kind: "periodic",
    }).rows;
    collect(ali, tl(100), "2026-11-25");
    const manual = service.accrue({
      accountId: supplier,
      amount: tl(5),
      date: "2026-11-02",
      period: "2026-11",
    });
    const result = service.cancelPeriod({
      period: "2026-11",
      reason: "Yanlış dönem",
    });
    expect(result.skipped).toEqual([november?.id]);
    expect(
      result.reversed.map((line) => [line.kind, line.description])
    ).toEqual([["reversal", "Yanlış dönem"]]);
    expect(balanceOf(supplier)).toBe(10_000 + 500);
    const more = service.cancelPeriod({
      period: "2026-11",
      kinds: ["manual"],
      accountId: supplier,
    });
    expect(
      more.reversed.map((line) => [line.reversalOf, line.description])
    ).toEqual([[manual.id, "İptal: 2026-11"]]);
    expect(
      service.cancelPeriod({ period: "2026-11", scheduleIds: [b.id] })
    ).toEqual({ reversed: [], skipped: [] });
    expect(
      service.cancelPeriod({ period: "2026-12", scheduleIds: [], kinds: [] })
    ).toEqual({ reversed: [], skipped: [] });
    expect(
      service.runSchedules({ upTo: "2026-11-30", scheduleIds: [b.id] }).created
    ).toHaveLength(1);
    expect(
      refused(() => service.cancelPeriod({ period: "2026-13" }), "invalid")
    ).toEqual({
      period: "Dönemi YYYY-AA biçiminde girin.",
    });
    void a;
  });
});
