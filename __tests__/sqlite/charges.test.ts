import { asPct2 } from "@handijitcom/decimal";
import type { AccountId, MovementId } from "@handijitcom/domain-party";
import { describe, expect, test } from "vitest";

import type { BillingScheduleEvent, LateRuleInput } from "../../lib/index";
import { BILLING_SCHEDULE_MOVEMENT_KINDS } from "../../lib/index";
import { createBillingScheduleService } from "../../lib/sqlite";
import { MISSING, rate, refused, setup, tl } from "../support/billing";

const pct = (value: number) => asPct2(value * 100);
const SALE = "0193a3c4-7e21-7a3b-9c4d-00000000e001";

const world = (rule: Partial<LateRuleInput> = {}) => {
  const events: BillingScheduleEvent[] = [];
  const debts = new Map<string, MovementId[]>();
  const base = setup({
    onEvent: (event) => events.push(event),
    planDebts: (plan) => debts.get(plan.name) ?? [],
  });
  const general = base.service.saveLateRule({
    name: "Genel",
    isGeneral: true,
    ratePct: pct(3),
    startsOn: "2026-01-01",
    ...rule,
  });
  const charge = (asOf: string, more: object = {}) =>
    base.service
      .applyLateCharges({ asOf, ...more })
      .map((each) => each.amount as number);
  const invoice = (
    amount: number,
    date: string,
    dueDate: string,
    id = SALE,
    accountId: AccountId = base.ali
  ) =>
    base.party.ledger.post({
      accountId,
      date,
      dueDate,
      kind: "invoice",
      side: "debit",
      amount: tl(amount),
      sourceType: "sales.invoice",
      sourceId: id,
      reference: "FTR-1",
    });
  return { ...base, events, debts, general, charge, invoice };
};

describe("the day the party ledger was told", () => {
  /** A debt of 1.200 from 1 January, due that day, at 3 % a month. */
  const told = () => {
    const base = world();
    const { id, partyMovementId: movementId } = base.service.accrue({
      accountId: base.ali,
      amount: tl(1_200),
      date: "2026-01-01",
      reference: "Aidat",
    });
    const late = (asOf: string) =>
      base.service
        .previewLateCharges({ asOf })
        .map(({ amount, daysLate, dueDate, open }) => [
          dueDate,
          daysLate,
          open,
          amount,
        ]);
    const setDue = (dueOn: string | null) =>
      base.party.ledger.setDue({ movementId, dueOn });
    return { ...base, id, movementId, late, setDue };
  };

  test("is what interest counts from: nothing before it, its own days after it", () => {
    const { late, setDue } = told();
    expect(late("2026-01-31")).toEqual([["2026-01-01", 30, 120_000, 3_600]]);
    setDue("2026-03-01");
    expect(late("2026-01-31")).toEqual([]);
    expect(late("2026-03-01")).toEqual([]);
    expect(late("2026-03-11")).toEqual([["2026-03-01", 10, 120_000, 1_200]]);
    setDue(null);
    expect(late("2026-01-31")).toEqual([["2026-01-01", 30, 120_000, 3_600]]);
  });

  test("stands before the postponement, which tells it its own day and takes it back", () => {
    const { service, id, late, setDue } = told();
    const { id: postponed, version } = service.postpone({
      sourceType: "billingschedule.accrual",
      sourceId: id,
      dueDate: "2026-02-01",
      reason: "Hastalık",
    });
    expect(late("2026-02-11")).toEqual([["2026-02-01", 10, 120_000, 1_200]]);
    setDue("2026-02-06");
    expect(late("2026-02-11")).toEqual([["2026-02-06", 5, 120_000, 600]]);
    service.undoPostponement(postponed, version);
    expect(late("2026-01-31")).toEqual([["2026-01-01", 30, 120_000, 3_600]]);
  });

  test("leaves what was charged as it is, and charges each day after it once", () => {
    const { service, charge, late, setDue } = told();
    expect(charge("2026-01-31")).toEqual([3_600]);
    setDue("2026-03-01");
    expect(charge("2026-02-15")).toEqual([]);
    expect(late("2026-03-11")).toEqual([["2026-03-01", 10, 120_000, 1_200]]);
    expect(charge("2026-03-11")).toEqual([1_200]);
    expect(charge("2026-03-11")).toEqual([]);
    expect(
      service.listCharges().map(({ amount, status }) => [amount, status])
    ).toEqual([
      [3_600, "active"],
      [1_200, "active"],
    ]);
  });

  test("of a debt due in parts is each part's own, on what is open of it", () => {
    const { party, ali, collect, charge, late, movementId } = told();
    party.ledger.setDue({
      movementId,
      parts: [
        { dueOn: "2026-02-01", amount: tl(400) },
        { dueOn: "2026-03-01", amount: tl(400) },
        { dueOn: "2026-05-01", amount: tl(400) },
      ],
    });
    expect(late("2026-02-01")).toEqual([]);
    expect(late("2026-02-11")).toEqual([["2026-02-01", 10, 40_000, 400]]);
    // The first is closed ten days late, and 100 of the second in its time.
    collect(ali, tl(500), "2026-02-11");
    expect(late("2026-03-01")).toEqual([["2026-02-01", 28, 0, 400]]);
    // 400 of the first, and 300 × 3 % × 10 ÷ 30 of the second.
    expect(late("2026-03-11")).toEqual([["2026-02-01", 38, 30_000, 700]]);
    expect(charge("2026-03-11")).toEqual([700]);
    expect(charge("2026-03-21")).toEqual([300]);
  });

  test("of parts paid in their time leaves the late one to say since when", () => {
    const { party, ali, collect, late, movementId } = told();
    party.ledger.setDue({
      movementId,
      parts: [
        { dueOn: "2026-02-01", amount: tl(400) },
        { dueOn: "2026-03-01", amount: tl(800) },
      ],
    });
    collect(ali, tl(400), "2026-01-15");
    expect(late("2026-03-01")).toEqual([]);
    expect(late("2026-03-11")).toEqual([["2026-03-01", 10, 80_000, 800]]);
  });

  test("is heard for another module's debt, and moves its early discount", () => {
    const { service, party, ali, invoice, movementId } = told();
    party.ledger.setDue({ movementId, dueOn: "2027-01-01" });
    const { id } = invoice(1_000, "2026-01-01", "2026-01-10");
    party.ledger.setDue({ movementId: id, dueOn: "2026-02-10" });
    const due = (asOf: string) =>
      service
        .previewLateCharges({ asOf, scope: "account", accountId: ali })
        .map(({ amount, dueDate }) => [dueDate, amount]);
    expect(due("2026-02-10")).toEqual([]);
    expect(due("2026-02-20")).toEqual([["2026-02-10", 1_000]]);
    const [rule] = service.listLateRules();
    service.saveLateRule({
      ...(rule as NonNullable<typeof rule>),
      earlyPct: pct(2),
      earlyMinDays: 5,
    });
    expect(
      service
        .previewEarlyDiscounts({
          accountId: ali,
          paidOn: "2026-02-05",
          scope: "account",
        })
        .map(({ dueDate, lastDay }) => [dueDate, lastDay])
    ).toContainEqual(["2026-02-10", "2026-02-05"]);
  });

  test("is not asked for in a file that keeps none", () => {
    const { db, late } = told();
    db.exec("PRAGMA foreign_keys = OFF; DROP TABLE party_item_due");
    expect(late("2026-01-31")).toEqual([["2026-01-01", 30, 120_000, 3_600]]);
  });
});

describe("late interest", () => {
  test("each day once: the same day again, and a run after months", () => {
    const { service, ali, charge, balanceOf, events } = world();
    service.accrue({
      accountId: ali,
      amount: tl(1_000),
      date: "2026-01-01",
      reference: "Ocak",
    });
    expect(service.previewLateCharges({ asOf: "2026-01-01" })).toEqual([]);
    expect(service.previewLateCharges({ asOf: "2026-01-31" })).toMatchObject([
      {
        accountId: ali,
        baseType: "billingschedule.accrual",
        reference: "Ocak",
        daysLate: 30,
        open: 100_000,
        total: 3_000,
        charged: 0,
        amount: 3_000,
      },
    ]);
    expect(charge("2026-01-31")).toEqual([3_000]);
    expect(charge("2026-01-31")).toEqual([]);
    expect(charge("2026-01-20")).toEqual([]);
    // 150 days in all at 3 % a month, on the debt alone: the interest earns none.
    expect(charge("2026-05-31")).toEqual([12_000]);
    expect(balanceOf(ali)).toBe(115_000);
    const [line] = service.listAccruals({ from: "2026-01-31" }).rows;
    expect(line).toMatchObject({
      kind: "manual",
      purpose: "late_charge",
      date: "2026-01-31",
      dueDate: "2026-01-31",
      description: "Ocak gecikme farkı (31.01.2026 gününe kadar)",
    });
    expect(
      events.filter((event) => event.type === "charge.applied")
    ).toHaveLength(2);
  });

  test("daily runs add up to the one run, to the kuruş", () => {
    const daily = world({ basis: "annual365", ratePct: pct(47.3) });
    const once = world({ basis: "annual365", ratePct: pct(47.3) });
    for (const { service, ali } of [daily, once])
      service.accrue({
        accountId: ali,
        amount: tl(333.33),
        date: "2026-01-01",
      });
    let sum = 0;
    for (let day = 2; day <= 28; day += 1)
      for (const amount of daily.charge(
        `2026-01-${String(day).padStart(2, "0")}`
      ))
        sum += amount;
    expect(once.charge("2026-01-28")).toEqual([sum]);
  });

  test("a part payment lowers the days after it; a full one ends them", () => {
    const { service, ali, collect, charge } = world();
    service.accrue({ accountId: ali, amount: tl(1_000), date: "2026-01-01" });
    collect(ali, tl(600), "2026-01-11");
    expect(charge("2026-01-21")).toEqual([1_000 + 400]);
    collect(ali, tl(400), "2026-01-31");
    // Paid late: its last ten days are still owed.
    expect(charge("2026-03-31")).toEqual([400]);
    expect(charge("2026-04-30")).toEqual([]);
    // A payment recorded late, for a day already charged, charges no less than nothing.
    const back = world();
    back.service.accrue({
      accountId: back.ali,
      amount: tl(1_000),
      date: "2026-01-01",
    });
    expect(back.charge("2026-01-31")).toEqual([3_000]);
    back.collect(back.ali, tl(1_000), "2026-01-11");
    expect(back.charge("2026-02-28")).toEqual([]);
  });

  test("forgiven interest is not charged again, reversed interest is", () => {
    const { service, ali, charge, balanceOf, events } = world();
    service.accrue({ accountId: ali, amount: tl(1_000), date: "2026-01-01" });
    charge("2026-01-31");
    const [first] = service.listCharges({ accountId: ali, kind: "late" });
    const waived = service.reverseCharges({
      chargeIds: [first?.id as never, first?.id as never],
      waive: true,
      reason: "Müşteri memnuniyeti",
    });
    expect(waived.map((each) => each.status)).toEqual(["waived"]);
    expect(balanceOf(ali)).toBe(100_000);
    expect(charge("2026-01-31")).toEqual([]);
    expect(
      service.reverseCharges({ chargeIds: [first?.id as never], waive: true })
    ).toEqual([]);
    // Waived by mistake: reversed instead, its days are charged again.
    expect(
      service
        .reverseCharges({ chargeIds: [first?.id as never] })
        .map((each) => each.status)
    ).toEqual(["reversed"]);
    expect(charge("2026-01-31")).toEqual([3_000]);
    // Its accrual line reversed by hand is interest forgiven too.
    const [again] = service.listCharges({ status: "active" });
    service.reverseAccrual(again?.accrualId as never);
    expect(charge("2026-01-31")).toEqual([]);
    expect(
      events.filter((event) => event.type === "charge.reversed")
    ).toHaveLength(3);
    refused(
      () => service.reverseCharges({ chargeIds: [MISSING as never] }),
      "notFound"
    );
    expect(() => service.reverseCharges({})).toThrow(TypeError);
  });

  test("the debt taken back takes its interest with it", () => {
    const { service, ali, charge, balanceOf } = world();
    const line = service.accrue({
      accountId: ali,
      amount: tl(1_000),
      date: "2026-01-01",
      period: "2026-01",
    });
    charge("2026-01-31");
    service.reverseAccrual(line.id);
    expect(balanceOf(ali)).toBe(0);
    expect(service.listCharges()[0]?.status).toBe("reversed");
  });

  test("a period is not cancelled under paid interest", () => {
    const { service, party, ali, charge } = world();
    const line = service.accrue({
      accountId: ali,
      amount: tl(1_000),
      date: "2026-01-01",
      period: "2026-01",
    });
    charge("2026-01-31");
    const [interest] = service.listCharges();
    const payment = party.ledger.post({
      accountId: ali,
      date: "2026-02-01",
      kind: "collection",
      side: "credit",
      amount: tl(30),
    });
    const posted = service.getAccrual(interest?.accrualId as never);
    const match = party.ledger.allocate(posted.partyMovementId, payment.id);
    const cancel = () =>
      service.cancelPeriod({ period: "2026-01", kinds: ["manual"] });
    expect(cancel()).toEqual({ reversed: [], skipped: [line.id] });
    party.ledger.unallocate(match.id);
    expect(cancel().reversed).toHaveLength(1);
    expect(service.listCharges({ status: "reversed" })).toHaveLength(1);
  });

  test("another rule goes on from the last day charged", () => {
    const { service, ali, charge } = world();
    service.accrue({ accountId: ali, amount: tl(1_000), date: "2026-01-01" });
    charge("2026-01-31");
    const own = service.saveLateRule({
      name: "Ali",
      accountId: ali,
      ratePct: pct(6),
      startsOn: "2026-01-01",
    });
    // Ten days at 6 %, January not priced again.
    expect(charge("2026-02-10")).toEqual([2_000]);
    expect(charge("2026-02-20")).toEqual([2_000]);
    service.saveLateRule({
      id: own.id,
      version: own.version,
      name: "Ali",
      accountId: ali,
      ratePct: pct(6),
      startsOn: "2026-01-01",
      isActive: false,
    });
    expect(charge("2026-03-02")).toEqual([1_000]);
  });

  test("a rule reaches back no further than its first day; its item is charged", () => {
    const { service, ali } = setup();
    const item = service.saveRevenueItem({ name: "Vade farkı" });
    service.accrue({ accountId: ali, amount: tl(1_000), date: "2026-01-01" });
    expect(service.applyLateCharges({ asOf: "2026-11-12" })).toEqual([]);
    service.saveLateRule({
      name: "Genel",
      isGeneral: true,
      ratePct: pct(3),
      revenueItemId: item.id,
    });
    // Saved on 12 November: that day is the first one counted.
    const [first] = service.applyLateCharges({
      asOf: "2026-11-21",
      dueDate: "2026-11-30",
    });
    expect(first?.amount).toBe(1_000);
    expect(service.getAccrual(first?.accrualId as never)).toMatchObject({
      revenueItemId: item.id,
      dueDate: "2026-11-30",
    });
    expect(
      refused(() => service.applyLateCharges({ asOf: "2026-13-01" }), "invalid")
    ).toEqual({
      asOf: "Geçerli bir tarih girin (GG.AA.YYYY).",
      dueDate: "Geçerli bir tarih girin (GG.AA.YYYY).",
    });
  });

  test("the whole account: invoices, never payments, interest or its document", () => {
    const { service, party, ali, supplier, charge, collect, invoice } = world();
    const bill = invoice(1_000, "2026-01-01", "2026-01-31");
    party.ledger.post({
      accountId: ali,
      date: "2026-01-01",
      dueDate: "2026-01-31",
      kind: "adjustment",
      side: "debit",
      amount: tl(100),
      description: "Düzeltme",
    });
    party.ledger.post({
      accountId: ali,
      date: "2026-01-01",
      kind: "payment",
      side: "debit",
      amount: tl(500),
    });
    const gone = invoice(
      700,
      "2026-01-01",
      "2026-01-31",
      "0193a3c4-7e21-7a3b-9c4d-00000000e002"
    );
    party.ledger.reverse(gone.id);
    invoice(
      9,
      "2026-01-01",
      "2026-01-31",
      "0193a3c4-7e21-7a3b-9c4d-00000000e003",
      supplier
    );
    service.accrue({ accountId: ali, amount: tl(10), date: "2026-01-31" });
    const scope = { scope: "account", accountId: ali } as const;
    expect(
      service
        .previewLateCharges({ asOf: "2026-03-02", ...scope })
        .map(({ baseType, amount }) => [baseType, amount])
    ).toEqual([
      ["billingschedule.accrual", 30],
      ["sales.invoice", 3_000],
      ["party.movement", 300],
    ]);
    // The host's own invoice posts it: only recorded here, and no debt to be late with.
    const document = { type: "sales.invoice", id: MISSING };
    expect(
      charge("2026-03-02", { ...scope, document, baseIds: [SALE] })
    ).toEqual([3_000]);
    invoice(30, "2026-03-02", "2026-03-02", MISSING);
    expect(service.listAccruals({ from: "2026-03-01" }).total).toBe(0);
    const [recorded] = service.listCharges({ document });
    expect(recorded).toMatchObject({
      accrualId: null,
      documentId: MISSING,
      baseId: SALE,
    });
    expect(charge("2026-04-01", scope)).toEqual([60, 3_000, 600]);
    // The document cancelled: its days are charged again.
    party.ledger.reverse(
      party.ledger.findBySource("sales.invoice", MISSING)?.id as MovementId
    );
    service.reverseCharges({ document });
    expect(charge("2026-04-01", scope)).toEqual([3_000]);
    collect(ali, tl(1_000), "2026-04-02");
    expect(bill.reference).toBe("FTR-1");
    expect(
      refused(
        () =>
          service.previewLateCharges({ asOf: "2026-04-01", scope: "account" }),
        "invalid"
      )
    ).toEqual({ accountId: "Bir cari hesap seçin." });
  });

  test("an account of more movements than one page is read whole", () => {
    const { data, party, ali, invoice } = world();
    invoice(1_000, "2026-01-01", "2026-01-31");
    invoice(500, "2026-01-01", "2026-01-31", MISSING);
    const { rows } = party.ledger.movements({ accountId: ali });
    const service = createBillingScheduleService(data, {
      ledger: {
        ...party.ledger,
        movements: ({ offset = 0 }) => ({
          rows: offset === 0 ? rows.slice(0, 1) : rows.slice(1),
          total: 2_001,
        }),
      },
    });
    expect(
      service.previewLateCharges({
        asOf: "2026-03-02",
        scope: "account",
        accountId: ali,
      })
    ).toHaveLength(2);
  });

  test("a plan that posts nothing: its lines are the debts, not its invoice", () => {
    const { service, ali, debts, invoice, collect, charge } = world();
    const bill = invoice(900, "2026-01-01", "2026-01-01");
    debts.set("Satış", [bill.id]);
    const plan = service.createPlan({
      accountId: ali,
      name: "Satış",
      date: "2026-01-01",
      total: tl(900),
      count: 3,
      firstDue: "2026-01-31",
      accrue: "none",
    });
    collect(ali, tl(300), "2026-02-10");
    // The 31 January line paid ten days late: 300 × 3 % × 10/30 = 3,00.
    expect(charge("2026-02-28", { scope: "account", accountId: ali })).toEqual([
      300,
    ]);
    // The 28 February line, thirty days: 9,00.
    const [line] = service.previewLateCharges({ asOf: "2026-03-30" });
    expect(line).toMatchObject({
      baseType: "billingschedule.installment",
      baseId: plan.installments[1]?.id,
      movementId: null,
      reference: "Satış 2. taksit",
      amount: 900,
    });
    // Without the option such plans are left out.
    const bare = setup();
    bare.service.createPlan({
      accountId: bare.ali,
      name: "Satış",
      date: "2026-01-01",
      total: tl(900),
      count: 3,
      firstDue: "2026-01-31",
      accrue: "none",
    });
    bare.service.saveLateRule({
      name: "Genel",
      isGeneral: true,
      ratePct: pct(3),
      startsOn: "2026-01-01",
    });
    expect(bare.service.previewLateCharges({ asOf: "2026-06-01" })).toEqual([]);
  });

  test("a plan with interest: cancelled together, refused while it is paid", () => {
    const { service, party, ali, charge, balanceOf } = world();
    const plan = service.createPlan({
      accountId: ali,
      name: "Taksit",
      date: "2026-01-01",
      total: tl(300),
      count: 3,
      firstDue: "2026-01-31",
    });
    expect(charge("2026-03-02")).toEqual([300, 20]);
    const [interest] = service.listCharges();
    const payment = party.ledger.post({
      accountId: ali,
      date: "2026-03-02",
      kind: "collection",
      side: "credit",
      amount: tl(1),
    });
    const match = party.ledger.allocate(
      service.getAccrual(interest?.accrualId as never).partyMovementId,
      payment.id
    );
    refused(
      () => service.cancelPlan(plan.id, plan.version),
      "chargePaid",
      "BLOCKED"
    );
    party.ledger.unallocate(match.id);
    service.postpone({
      sourceType: "billingschedule.installment",
      sourceId: plan.installments[2]?.id as string,
      dueDate: "2026-04-30",
      reason: "Rica",
    });
    service.cancelPlan(plan.id, plan.version);
    expect(balanceOf(ali)).toBe(-100);
    expect(service.listPostponements()).toEqual([]);
    expect(service.listCharges({ status: "active" })).toEqual([]);
  });

  test("the interest of a cancelled plan goes back on the cancellation's day", () => {
    const { service, ali, charge } = world();
    const plan = service.createPlan({
      accountId: ali,
      name: "Taksit",
      date: "2026-01-01",
      total: tl(300),
      count: 3,
      firstDue: "2026-01-31",
    });
    charge("2026-03-02");
    const [interest] = service.listCharges();
    service.cancelPlan(plan.id, plan.version, null, "2026-04-02");
    const { reversedBy } = service.getAccrual(interest?.accrualId as never);
    expect(service.getAccrual(reversedBy as never).date).toBe("2026-04-02");
  });

  test("a foreign account's interest is posted at the rate given", () => {
    const { service, usd, balanceOf } = world();
    service.accrue({
      accountId: usd,
      amount: tl(1_000),
      date: "2026-01-01",
      rate: rate(40),
    });
    refused(
      () => service.applyLateCharges({ asOf: "2026-01-31" }),
      "rateRequired"
    );
    const [charged] = service.applyLateCharges({
      asOf: "2026-01-31",
      rates: { USD: rate(42) },
      rateDate: "2026-01-30",
    });
    expect(charged).toMatchObject({ amount: 3_000, currency: "USD" });
    expect(balanceOf(usd)).toBe(103_000);
    expect(service.getAccrual(charged?.accrualId as never).amountBase).toBe(
      126_000
    );
  });

  test("a ledger with the service face alone says what it lacks", () => {
    const { data, party, ali } = setup();
    const {
      allocations: _a,
      movements: _m,
      setDue: _s,
      ...face
    } = party.ledger as unknown as Record<string, unknown>;
    void [_a, _m, _s];
    const service = createBillingScheduleService(data, {
      ledger: face as never,
    });
    expect(BILLING_SCHEDULE_MOVEMENT_KINDS).toHaveLength(2);
    expect(() =>
      service.previewLateCharges({
        asOf: "2026-01-31",
        scope: "account",
        accountId: ali,
      })
    ).toThrow(TypeError);
    const line = service.accrue({
      accountId: ali,
      amount: tl(1),
      date: "2026-01-01",
    });
    expect(() => service.previewLateCharges({ asOf: "2026-01-31" })).toThrow(
      TypeError
    );
    // What needs none of them works, a postponement too.
    service.postpone({
      sourceType: "billingschedule.accrual",
      sourceId: line.id,
      dueDate: "2026-02-01",
      reason: "Rica",
    });
  });
});

describe("the early payment discount", () => {
  const early = { earlyPct: pct(2), earlyMinDays: 5 };

  test("what the preview asks for closes the debt to the kuruş", () => {
    for (const lira of [10_000, 33.33, 0.51, 777.77, 1.25]) {
      const { service, party, ali, invoice } = world(early);
      const bill = invoice(lira, "2026-01-01", "2026-01-31");
      const scope = { accountId: ali, scope: "account" } as const;
      const [line] = service.previewEarlyDiscounts({
        ...scope,
        paidOn: "2026-01-26",
      });
      expect(line).toMatchObject({ lastDay: "2026-01-26", open: tl(lira) });
      expect(
        service.previewEarlyDiscounts({ ...scope, paidOn: "2026-01-27" })
      ).toEqual([]);
      const payment = party.ledger.post({
        accountId: ali,
        date: "2026-01-26",
        kind: "collection",
        side: "credit",
        amount: line?.payable as never,
      });
      party.ledger.autoAllocate(ali);
      const charge = service.applyEarlyDiscount({
        movementId: bill.id,
        paymentId: payment.id,
      });
      expect(charge).toMatchObject({
        kind: "discount",
        amount: line?.discount,
        paymentId: payment.id,
      });
      expect(party.ledger.get(bill.id)?.openAmount).toBe(0);
      expect(party.ledger.balance(ali).balance).toBe(0);
      expect(
        service.previewEarlyDiscounts({ ...scope, paidOn: "2026-01-26" })
      ).toEqual([]);
    }
  });

  test("a part earns its share; taken back with the payment, given once", () => {
    const { service, party, ali, invoice } = world(early);
    const bill = invoice(10_000, "2026-01-01", "2026-01-31");
    const pay = (amount: number, date: string) =>
      party.ledger.post({
        accountId: ali,
        date,
        kind: "collection",
        side: "credit",
        amount: tl(amount),
      });
    const payment = pay(4_900, "2026-01-10");
    const apply = (paymentId: MovementId) =>
      service.applyEarlyDiscount({ movementId: bill.id, paymentId });
    // Not matched to the debt yet.
    refused(() => apply(payment.id), "nothingToDiscount", "BLOCKED");
    party.ledger.allocate(bill.id, payment.id);
    expect(apply(payment.id).amount).toBe(10_000);
    expect(party.ledger.get(bill.id)?.openAmount).toBe(tl(5_000));
    refused(() => apply(payment.id), "nothingToDiscount");
    // The payment taken back: so is its discount, and the debt stands whole.
    party.ledger.reverse(payment.id);
    const taken = service.reverseCharges({ paymentId: payment.id });
    expect(taken.map((each) => each.status)).toEqual(["reversed"]);
    expect(party.ledger.get(bill.id)?.openAmount).toBe(tl(10_000));
    expect(service.reverseCharges({ paymentId: payment.id })).toEqual([]);
    // Given again for another payment, forgiven never: a discount has no waiver.
    const second = pay(9_800, "2026-01-26");
    party.ledger.allocate(bill.id, second.id);
    const again = apply(second.id);
    expect(again.amount).toBe(tl(200));
    expect(
      service
        .reverseCharges({ chargeIds: [again.id], waive: true })
        .map((each) => each.status)
    ).toEqual(["reversed"]);
    // Its line reversed by hand marks it too.
    const third = apply(second.id);
    service.reverseAccrual(third.accrualId as never);
    expect(
      service.listCharges({ paymentId: second.id, status: "active" })
    ).toEqual([]);
  });

  test("refused when late, without a rule, or on what is no debt", () => {
    const { service, ali, invoice, general, charge, collect } = world(early);
    const bill = invoice(1_000, "2026-01-01", "2026-01-31");
    const payment = collect(ali, tl(100), "2026-01-27");
    let message = "";
    try {
      service.applyEarlyDiscount({
        movementId: bill.id,
        paymentId: payment.id,
      });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("26.01.2026");
    refused(
      () =>
        service.applyEarlyDiscount({
          movementId: MISSING as never,
          paymentId: payment.id,
        }),
      "notFound"
    );
    refused(
      () =>
        service.applyEarlyDiscount({
          movementId: bill.id,
          paymentId: MISSING as never,
        }),
      "notFound"
    );
    // A payment is no debt; a line of interest, or a reversed one, neither.
    refused(
      () =>
        service.applyEarlyDiscount({
          movementId: payment.id,
          paymentId: payment.id,
        }),
      "nothingToDiscount"
    );
    const line = service.accrue({
      accountId: ali,
      amount: tl(100),
      date: "2026-01-01",
    });
    charge("2026-03-01");
    const [interest] = service.listCharges({ kind: "late" });
    const posted = service.getAccrual(interest?.accrualId as never);
    service.reverseAccrual(line.id);
    for (const movementId of [posted.partyMovementId, line.partyMovementId])
      refused(
        () => service.applyEarlyDiscount({ movementId, paymentId: payment.id }),
        "nothingToDiscount"
      );
    // Interest still standing is no debt to pay early either.
    const open = service.accrue({
      accountId: ali,
      amount: tl(100),
      date: "2026-01-01",
    });
    charge("2026-03-01");
    const [standing] = service.listCharges({ status: "active" });
    refused(
      () =>
        service.applyEarlyDiscount({
          movementId: service.getAccrual(standing?.accrualId as never)
            .partyMovementId,
          paymentId: payment.id,
        }),
      "nothingToDiscount"
    );
    service.reverseAccrual(open.id);
    service.saveLateRule({
      id: general.id,
      version: general.version,
      name: "Genel",
      isGeneral: true,
      ratePct: pct(3),
      startsOn: "2026-01-01",
    });
    refused(
      () =>
        service.applyEarlyDiscount({
          movementId: bill.id,
          paymentId: payment.id,
        }),
      "noLateRule"
    );
    expect(
      service.previewEarlyDiscounts({ accountId: ali, scope: "account" })
    ).toEqual([]);
    refused(
      () => service.previewEarlyDiscounts({ accountId: MISSING as never }),
      "accountNotFound"
    );
  });

  test("an own line, a foreign account, and the host's document", () => {
    const { service, party, ali, usd } = world(early);
    const line = service.accrue({
      accountId: usd,
      amount: tl(100),
      date: "2026-01-01",
      dueDate: "2026-01-31",
      rate: rate(40),
      rateDate: "2026-01-01",
    });
    const payment = party.ledger.post({
      accountId: usd,
      date: "2026-01-20",
      kind: "collection",
      side: "credit",
      amount: tl(98),
      rate: rate(40),
    });
    party.ledger.autoAllocate(usd);
    const charge = service.applyEarlyDiscount({
      movementId: line.partyMovementId,
      paymentId: payment.id,
    });
    // At the debt's own rate: the discount makes no exchange difference.
    expect(service.getAccrual(charge.accrualId as never)).toMatchObject({
      rate: 40_000_000,
      purpose: "early_discount",
      side: "credit",
    });
    expect(party.ledger.balance(usd).balance).toBe(0);
    const own = service.accrue({
      accountId: ali,
      amount: tl(100),
      date: "2026-01-01",
      dueDate: "2026-12-31",
    });
    const paid = party.ledger.post({
      accountId: ali,
      date: "2026-01-20",
      kind: "collection",
      side: "credit",
      amount: tl(49),
    });
    party.ledger.autoAllocate(ali);
    expect(
      service.previewEarlyDiscounts({ accountId: ali }).map((l) => l.open)
    ).toEqual([tl(51)]);
    const document = { type: "sales.credit_note", id: MISSING };
    expect(
      service.applyEarlyDiscount({
        movementId: own.partyMovementId,
        paymentId: paid.id,
        document,
      })
    ).toMatchObject({ amount: 100, accrualId: null, documentId: MISSING });
    expect(service.reverseCharges({ document })).toHaveLength(1);
  });

  test("its reversal is written on the day given, never before its own", () => {
    const { service, party, ali, invoice, collect } = world(early);
    const taken = (date?: string) => {
      const bill = invoice(1_000, "2026-01-01", "2026-06-30");
      const payment = collect(ali, tl(970), "2026-01-20");
      const { accrualId } = service.applyEarlyDiscount({
        movementId: bill.id,
        paymentId: payment.id,
      });
      service.reverseCharges({
        paymentId: payment.id,
        ...(date === undefined ? {} : { date }),
      });
      party.ledger.reverse(payment.id, { reason: "Yanlış" });
      party.ledger.reverse(bill.id, { reason: "Yanlış" });
      const { reversedBy } = service.getAccrual(accrualId as never);
      return service.getAccrual(reversedBy as never).date;
    };
    // Without a day, today.
    expect(taken()).toBe("2026-11-12");
    expect(taken("2026-02-11")).toBe("2026-02-11");
    expect(taken("2026-01-05")).toBe("2026-01-20");
    refused(
      () => service.reverseCharges({ chargeIds: [], date: "2026-02-30" }),
      "invalid",
      "INVALID"
    );
  });

  test("an invoice paid by a plan has no discount of its own", () => {
    const { service, ali, debts, invoice, collect } = world(early);
    const bill = invoice(900, "2026-01-01", "2026-06-30");
    debts.set("Satış", [bill.id]);
    service.createPlan({
      accountId: ali,
      name: "Satış",
      date: "2026-01-01",
      total: tl(900),
      count: 3,
      firstDue: "2026-01-31",
      accrue: "none",
    });
    const payment = collect(ali, tl(100), "2026-01-02");
    expect(
      service.previewEarlyDiscounts({
        accountId: ali,
        scope: "account",
        paidOn: "2026-01-02",
      })
    ).toEqual([]);
    refused(
      () =>
        service.applyEarlyDiscount({
          movementId: bill.id,
          paymentId: payment.id,
        }),
      "nothingToDiscount"
    );
  });
});
