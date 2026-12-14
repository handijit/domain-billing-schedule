import { describe, expect, test } from "vitest";

import type { ScheduleId } from "../../lib/index";
import { MISSING, monthly, rate, refused, setup, tl } from "../support/billing";

describe("periodic charges", () => {
  test("a run charges each period once, the first and last by their days", () => {
    const { service, ali, balanceOf } = setup();
    const schedule = service.saveSchedule({
      accountId: ali,
      sourceType: "contract.contract",
      sourceId: "0193a3c4-7e21-7a3b-9c4d-00000000c001",
      amount: tl(300),
      rule: monthly("2026-09-01"),
      startsOn: "2026-09-16",
      endsOn: "2026-11-10",
      dueOffsetDays: 10,
      description: "Bakım sözleşmesi",
    });
    expect(schedule).toMatchObject({
      currency: "TRY",
      proration: "daily",
      businessDay: "none",
      status: "active",
    });
    const preview = service.previewSchedules({ upTo: "2026-12-31" });
    expect(
      preview.map((line) => [
        line.period,
        line.amount,
        line.usedDays,
        line.periodDays,
        line.date,
        line.dueDate,
        line.exists,
      ])
    ).toEqual([
      ["2026-09", 15_000, 15, 30, "2026-09-16", "2026-09-26", false],
      ["2026-10", 30_000, null, null, "2026-10-01", "2026-10-11", false],
      ["2026-11", 10_000, 10, 30, "2026-11-01", "2026-11-11", false],
    ]);
    const first = service.runSchedules({ upTo: "2026-12-31" });
    expect(first.created.map((line) => line.amount)).toEqual([
      15_000, 30_000, 10_000,
    ]);
    expect(first.created[0]).toMatchObject({
      kind: "periodic",
      side: "debit",
      sourceType: "contract.contract",
      scheduleId: schedule.id,
      reference: "2026-09",
      description: "Bakım sözleşmesi",
      openAmount: 15_000,
    });
    expect(balanceOf(ali)).toBe(55_000);
    // Run twice (S08): nothing is written again.
    expect(service.runSchedules({ upTo: "2026-12-31" })).toEqual({
      created: [],
      skipped: 3,
    });
    expect(balanceOf(ali)).toBe(55_000);
    expect(
      service.previewSchedules({ upTo: "2026-12-31" }).every((l) => l.exists)
    ).toBe(true);
  });

  test("whole periods without proration, an open end and a run's day", () => {
    const { service, ali } = setup();
    service.saveSchedule({
      accountId: ali,
      amount: tl(100),
      rule: monthly("2026-01-01"),
      startsOn: "2026-01-20",
      proration: "none",
    });
    expect(
      service.runSchedules({ upTo: "2026-03-15" }).created.map((l) => l.amount)
    ).toEqual([10_000, 10_000, 10_000]);
    // A run before the rule's start charges nothing.
    const late = service.saveSchedule({
      accountId: ali,
      amount: tl(100),
      rule: monthly("2027-01-01"),
      startsOn: "2027-01-01",
    });
    expect(
      service.previewSchedules({ upTo: "2026-12-31", scheduleIds: [late.id] })
    ).toEqual([]);
  });

  test("a period the service never covers and a prorated amount of nothing are left out", () => {
    const { service, ali } = setup();
    // Starts after the first period ends: the first period has no covered day.
    service.saveSchedule({
      accountId: ali,
      amount: tl(100),
      rule: monthly("2026-01-01"),
      startsOn: "2026-02-10",
      endsOn: "2026-02-28",
    });
    // One kuruş a month for one day rounds to nothing.
    service.saveSchedule({
      accountId: ali,
      amount: 1 as never,
      rule: monthly("2026-01-01"),
      startsOn: "2026-01-31",
      endsOn: "2026-01-31",
    });
    expect(
      service
        .previewSchedules({ upTo: "2026-03-31" })
        .map((l) => [l.period, l.amount])
    ).toEqual([["2026-02", 6_786]]);
  });

  test("due dates move off holidays; outside the holiday calendar is refused", () => {
    const { service, ali } = setup();
    // 2026-10-29 is Republic Day (Thursday): forward goes to Friday the 30th.
    const s = service.saveSchedule({
      accountId: ali,
      amount: tl(100),
      rule: monthly("2026-10-29"),
      startsOn: "2026-10-29",
      endsOn: "2026-10-29",
      businessDay: "forward",
    });
    expect(service.previewSchedules({ upTo: "2026-10-31" })[0]?.dueDate).toBe(
      "2026-10-30"
    );
    service.saveSchedule({
      ...s,
      id: s.id,
      version: s.version,
      status: "ended",
    });
    service.saveSchedule({
      accountId: ali,
      amount: tl(100),
      rule: monthly("2040-01-01"),
      startsOn: "2040-01-01",
      businessDay: "backward",
    });
    refused(
      () => service.runSchedules({ upTo: "2040-02-01" }),
      "outsideHolidayCalendar",
      "INVALID"
    );
  });

  test("a foreign account needs the run's rate", () => {
    const { service, usd } = setup();
    service.saveSchedule({
      accountId: usd,
      amount: 5_000 as never,
      rule: monthly("2026-11-01"),
      startsOn: "2026-11-01",
    });
    refused(
      () => service.runSchedules({ upTo: "2026-11-30" }),
      "rateRequired",
      "INVALID"
    );
    const [line] = service.runSchedules({
      upTo: "2026-11-30",
      rates: { USD: rate(40) },
      rateDate: "2026-11-01",
    }).created;
    expect(line).toMatchObject({
      currency: "USD",
      amount: 5_000,
      rate: 40_000_000,
      rateDate: "2026-11-01",
      amountBase: 200_000,
    });
  });

  test("only the schedules asked for, without the excluded, and only active ones", () => {
    const { service, ali, supplier } = setup();
    const a = service.saveSchedule({
      accountId: ali,
      amount: tl(10),
      rule: monthly("2026-11-01"),
      startsOn: "2026-11-01",
    });
    const b = service.saveSchedule({
      accountId: supplier,
      amount: tl(20),
      rule: monthly("2026-11-01"),
      startsOn: "2026-11-01",
      status: "paused",
    });
    const c = service.saveSchedule({
      accountId: supplier,
      amount: tl(30),
      rule: monthly("2026-11-01"),
      startsOn: "2026-11-01",
    });
    expect(
      service.previewSchedules({ upTo: "2026-11-30" }).map((l) => l.scheduleId)
    ).toEqual([a.id, c.id]);
    expect(
      service
        .previewSchedules({ upTo: "2026-11-30", scheduleIds: [a.id, b.id] })
        .map((l) => l.scheduleId)
    ).toEqual([a.id]);
    expect(
      service
        .previewSchedules({ upTo: "2026-11-30", exclude: [a.id] })
        .map((l) => l.scheduleId)
    ).toEqual([c.id]);
    expect(service.listSchedules().map((s) => s.id)).toEqual([
      a.id,
      b.id,
      c.id,
    ]);
    expect(
      service
        .listSchedules({ accountId: supplier, status: "paused" })
        .map((s) => s.id)
    ).toEqual([b.id]);
  });

  test("a schedule's changes: periods locked once charged, the account never", () => {
    const { service, ali, supplier } = setup();
    const s = service.saveSchedule({
      accountId: ali,
      sourceType: "safekeeping.item",
      sourceId: "0193a3c4-7e21-7a3b-9c4d-00000000d001",
      amount: tl(100),
      rule: monthly("2026-11-01"),
      startsOn: "2026-11-01",
    });
    // Before a charge the rule may change.
    const moved = service.saveSchedule({
      ...s,
      id: s.id,
      version: s.version,
      rule: monthly("2026-11-05"),
    });
    expect(moved.rule.start).toBe("2026-11-05");
    service.runSchedules({ upTo: "2026-11-30" });
    const fields = refused(
      () =>
        service.saveSchedule({
          ...moved,
          id: moved.id,
          version: moved.version,
          rule: monthly("2026-11-01"),
        }),
      "scheduleCharged",
      "BLOCKED"
    );
    expect(Object.keys(fields)).toEqual(["rule"]);
    // The rule's end and the amount still change.
    const ended = service.saveSchedule({
      ...moved,
      id: moved.id,
      version: moved.version,
      rule: { ...moved.rule, end: { until: "2027-01-01" } },
      amount: tl(120),
      endsOn: "2026-12-31",
    });
    expect([ended.amount, ended.endsOn, ended.version]).toEqual([
      12_000,
      "2026-12-31",
      3,
    ]);
    expect(
      refused(
        () =>
          service.saveSchedule({
            ...ended,
            id: ended.id,
            version: ended.version,
            accountId: supplier,
          }),
        "invalid"
      )
    ).toEqual({ accountId: "Listedeki seçeneklerden birini seçin." });
    expect(
      service.listSchedules({
        sourceType: "safekeeping.item",
        sourceId: s.sourceId as string,
      })
    ).toHaveLength(1);
    service.removeSchedule(s.id, ended.version);
    refused(() => service.getSchedule(s.id), "notFound", "NOT_FOUND");
    refused(() => service.removeSchedule(MISSING as ScheduleId, 1), "notFound");
  });

  test("an unknown account and a bad input are refused", () => {
    const { service } = setup();
    refused(
      () =>
        service.saveSchedule({
          accountId: MISSING as never,
          amount: tl(1),
          rule: monthly("2026-11-01"),
          startsOn: "2026-11-01",
        }),
      "accountNotFound",
      "NOT_FOUND"
    );
    expect(
      refused(
        () =>
          service.saveSchedule({
            accountId: MISSING as never,
            amount: 0 as never,
            rule: monthly("2026-11-01"),
            startsOn: "2026-11-01",
          }),
        "invalid",
        "INVALID"
      )
    ).toEqual({ amount: "Sıfırdan büyük bir tutar girin." });
  });
});
