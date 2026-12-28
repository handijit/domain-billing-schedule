import { describe, expect, test } from "vitest";

import type { PlanId } from "../../lib/index";
import { MISSING, openOn, rate, refused, setup, tl } from "../support/billing";

describe("payment plans", () => {
  test("equal instalments with a down payment, posted when made; the kuruş on the last", () => {
    const events: string[] = [];
    const { service, ali, balanceOf } = setup({
      onEvent: (event) => events.push(event.type),
    });
    const plan = service.createPlan({
      accountId: ali,
      sourceType: "commercialdocument.document",
      sourceId: "0193a3c4-7e21-7a3b-9c4d-00000000e001",
      name: "Klima satışı",
      date: "2026-11-12",
      total: tl(1000),
      downPayment: tl(100),
      count: 7,
      firstDue: "2026-12-12",
    });
    expect(plan).toMatchObject({
      kind: "installment",
      direction: "receivable",
      method: "equal",
      accrue: "on_create",
      status: "active",
      count: 7,
      currency: "TRY",
    });
    expect(
      plan.installments.map((line) => [
        line.seq,
        line.kind,
        line.dueDate,
        line.amount,
        line.status,
      ])
    ).toEqual([
      [0, "down_payment", "2026-11-12", 10_000, "accrued"],
      [1, "installment", "2026-12-12", 12_857, "accrued"],
      [2, "installment", "2027-01-12", 12_857, "accrued"],
      [3, "installment", "2027-02-12", 12_857, "accrued"],
      [4, "installment", "2027-03-12", 12_857, "accrued"],
      [5, "installment", "2027-04-12", 12_857, "accrued"],
      [6, "installment", "2027-05-12", 12_857, "accrued"],
      [7, "installment", "2027-06-12", 12_858, "accrued"],
    ]);
    expect(balanceOf(ali)).toBe(100_000);
    const lines = service.listAccruals({ planId: plan.id }).rows;
    expect(lines.map((line) => line.description).slice(0, 2)).toEqual([
      "Klima satışı peşinat",
      "Klima satışı 1. taksit",
    ]);
    expect(lines[0]).toMatchObject({
      kind: "installment",
      date: "2026-11-12",
      key: `installment:${plan.installments[0]?.id ?? ""}`,
    });
    expect(events.filter((type) => type === "accrual.posted")).toHaveLength(8);
    expect(events.at(-1)).toBe("plan.created");
    expect(service.getPlan(plan.id)).toEqual(plan);
  });

  test("lines on their due day (on_due), hand-set dates, a rule's dates and a payable plan", () => {
    const { service, ali, supplier, balanceOf } = setup();
    const due = service.createPlan({
      accountId: ali,
      name: "Taksit",
      date: "2026-11-01",
      total: tl(300),
      count: 3,
      dates: ["2026-11-10", "2026-12-10", "2027-01-10"],
      accrue: "on_due",
    });
    expect(balanceOf(ali)).toBe(0);
    expect(
      service
        .runPlans({ upTo: "2026-12-10" })
        .created.map((l) => [l.date, l.amount])
    ).toEqual([
      ["2026-11-10", 10_000],
      ["2026-12-10", 10_000],
    ]);
    expect(service.runPlans({ upTo: "2026-12-10" }).created).toEqual([]);
    const ruled = service.createPlan({
      accountId: supplier,
      direction: "payable",
      kind: "contract",
      name: "Kira",
      date: "2026-11-01",
      total: tl(200),
      count: 2,
      rule: { schema: 1, frequency: "monthly", start: "2026-11-30" },
      businessDay: "forward",
      accrue: "none",
    });
    expect(ruled.installments.map((l) => l.dueDate)).toEqual([
      "2026-11-30",
      "2026-12-30",
    ]);
    // `none` is never posted; only the plans asked for.
    expect(
      service.runPlans({ upTo: "2027-12-31", planIds: [ruled.id] }).created
    ).toEqual([]);
    expect(
      service.runPlans({ upTo: "2027-12-31", planIds: [due.id] }).created
    ).toHaveLength(1);
    const payable = service.createPlan({
      accountId: supplier,
      direction: "payable",
      name: "Alış",
      date: "2026-11-01",
      total: tl(50),
      count: 1,
      firstDue: "2026-11-01",
    });
    expect(service.listAccruals({ planId: payable.id }).rows[0]?.side).toBe(
      "credit"
    );
    expect(balanceOf(supplier)).toBe(-5_000);
    expect(service.listPlans({ accountId: supplier }).map((p) => p.id)).toEqual(
      [ruled.id, payable.id]
    );
    expect(service.listPlans({ status: "active", sourceType: "x.y" })).toEqual(
      []
    );
    expect(service.listPlans()).toHaveLength(3);
  });

  test("manual lines, a line of nothing cancelled, preview without writing", () => {
    const { service, ali, usd } = setup();
    const lines = service.previewPlan({
      accountId: ali,
      name: "Elle",
      date: "2026-11-01",
      total: tl(100),
      method: "manual",
      downPayment: tl(10),
      downPaymentDate: "2026-11-02",
      lines: [
        { dueDate: "2026-12-01", amount: tl(30) },
        { dueDate: "2027-01-01", amount: tl(60) },
      ],
    });
    expect(lines).toEqual([
      { kind: "down_payment", dueDate: "2026-11-02", amount: 1_000 },
      { kind: "installment", dueDate: "2026-12-01", amount: 3_000 },
      { kind: "installment", dueDate: "2027-01-01", amount: 6_000 },
    ]);
    expect(service.listPlans()).toEqual([]);
    // Two kuruş in three lines: the first is nothing and is cancelled, not posted.
    const tiny = service.createPlan({
      accountId: usd,
      name: "Küçük",
      date: "2026-11-01",
      total: 2 as never,
      count: 3,
      firstDue: "2026-11-01",
      rate: rate(40),
    });
    expect(tiny.installments.map((l) => [l.amount, l.status])).toEqual([
      [0, "cancelled"],
      [1, "accrued"],
      [1, "accrued"],
    ]);
    expect(
      refused(
        () =>
          service.previewPlan({
            accountId: ali,
            name: "",
            date: "2026-11-01",
            total: tl(1),
            count: 1,
            firstDue: "2026-11-01",
          }),
        "invalid"
      )
    ).toEqual({ name: "Bu alan zorunlu." });
  });

  test("a rule the holiday calendar cannot place is the form's error", () => {
    const { service, ali } = setup();
    const fields = refused(
      () =>
        service.createPlan({
          accountId: ali,
          name: "Uzak",
          date: "2040-01-01",
          total: tl(100),
          count: 2,
          rule: {
            schema: 1,
            frequency: "monthly",
            start: "2040-01-15",
            nonBusinessDay: { action: "forward" },
          },
        }),
      "invalid"
    );
    expect(Object.keys(fields)).toEqual(["rule"]);
  });

  test("a plan nothing was paid of is cancelled whole; a paid one is refused", () => {
    const events: string[] = [];
    const { service, ali, balanceOf, collect } = setup({
      onEvent: (event) => events.push(event.type),
    });
    const make = () =>
      service.createPlan({
        accountId: ali,
        name: "Plan",
        date: "2026-11-01",
        total: tl(300),
        count: 3,
        firstDue: "2026-11-01",
        accrue: "on_due",
      });
    const plan = make();
    service.runPlans({ upTo: "2026-11-30" });
    // A line reversed by hand waits again.
    const [first] = service.listAccruals({ planId: plan.id }).rows;
    service.reverseAccrual(first?.id as never);
    expect(service.getPlan(plan.id).installments[0]?.status).toBe("planned");
    service.runPlans({ upTo: "2026-11-30" });
    const result = service.cancelPlan(plan.id, plan.version, null);
    expect(result.reversed.map((line) => line.description)).toEqual([
      "Plan iptal edildi: Plan",
    ]);
    expect(result.plan.status).toBe("cancelled");
    expect(
      result.plan.installments.every((line) => line.status === "cancelled")
    ).toBe(true);
    expect(balanceOf(ali)).toBe(0);
    expect(events).toContain("plan.cancelled");
    refused(
      () => service.cancelPlan(plan.id, result.plan.version),
      "planNotActive",
      "WRONG_STATUS"
    );
    expect(service.listPlans({ status: "cancelled" })).toHaveLength(1);

    const paid = make();
    service.runPlans({ upTo: "2026-11-30" });
    collect(ali, tl(50), "2026-11-05");
    refused(
      () => service.cancelPlan(paid.id, paid.version),
      "planPaid",
      "BLOCKED"
    );
    const other = make();
    const done = service.cancelPlan(other.id, other.version, "Vazgeçildi");
    expect(done.reversed).toEqual([]);
    refused(() => service.getPlan(MISSING as PlanId), "notFound");
  });

  // Guard: without a day the reversals went to the lines' own days, and a statement up to a day
  // already past read otherwise after the cancellation.
  test("what was owed on a past day is the same after a cancellation without a day", () => {
    const { service, ali, db } = setup();
    const owed = (day: string) =>
      db
        .prepare(
          `SELECT SUM(CASE side WHEN 'debit' THEN amount ELSE -amount END) AS owed
             FROM party_movement WHERE account_id = ? AND date <= ?`
        )
        .get(ali, day)?.["owed"];
    const line = (period: string) =>
      service.accrue({
        accountId: ali,
        date: `${period}-01`,
        period,
        amount: tl(50),
      });
    const plan = service.createPlan({
      accountId: ali,
      name: "Plan",
      date: "2026-10-01",
      total: tl(300),
      count: 3,
      firstDue: "2026-10-01",
    });
    const single = line("2026-10");
    line("2026-09");
    const before = owed("2026-10-31");
    expect(before).toBe(tl(400));
    const { reversed } = service.cancelPlan(plan.id, plan.version);
    service.reverseAccrual(single.id);
    service.cancelPeriod({ period: "2026-09", kinds: ["manual"] });
    expect(owed("2026-10-31")).toBe(before);
    expect(new Set(reversed.map(({ date }) => date))).toEqual(
      new Set(["2026-11-12"])
    );
    expect(owed("2027-12-31")).toBe(0);
  });

  test("an unknown account is refused", () => {
    const { service } = setup();
    refused(
      () =>
        service.createPlan({
          accountId: MISSING as never,
          name: "X",
          date: "2026-11-01",
          total: tl(1),
          count: 1,
          firstDue: "2026-11-01",
        }),
      "accountNotFound"
    );
  });
});

test("a line taken back is posted again on `postedOn`, a new one on its own day", () => {
  const base = setup();
  const { service, ali, party } = base;
  const plan = service.createPlan({
    accountId: ali,
    name: "Taksit",
    date: "2026-11-01",
    total: tl(200),
    count: 2,
    dates: ["2026-11-10", "2026-12-10"],
    accrue: "on_due",
  });
  const [first] = service.runPlans({ upTo: "2026-11-30" }).created;
  service.reverseAccrual(first?.id as never, null, "2026-12-12");
  refused(
    () => service.runPlans({ upTo: "2026-12-31", postedOn: "x" }),
    "invalid"
  );
  const { created } = service.runPlans({
    upTo: "2026-12-31",
    postedOn: "2026-12-15",
  });
  expect(created.map((line) => [line.date, line.dueDate])).toEqual([
    ["2026-12-15", "2026-11-10"],
    ["2026-12-10", "2026-12-10"],
  ]);
  expect(
    party.ledger
      .movements({ accountId: ali })
      .rows.find(({ id }) => id === created[0]?.partyMovementId)
  ).toMatchObject({ countsFrom: "2026-11-10" });
  expect(service.getPlan(plan.id).installments[0]?.status).toBe("accrued");
  const open = (day: string) =>
    openOn(base, day).map((row) => row["open_amount"]);
  expect(open("2026-12-09")).toEqual([tl(100)]);
  expect(open("2026-12-31")).toEqual([tl(100), tl(100)]);
});
