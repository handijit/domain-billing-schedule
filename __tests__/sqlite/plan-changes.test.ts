import { asPct2 } from "@handijitcom/decimal";
import type { MovementId } from "@handijitcom/domain-party";
import { describe, expect, test } from "vitest";

import type { PlanDetail, PlanInput } from "../../lib/index";
import { MISSING, rate, refused, setup, tl } from "../support/billing";

const LINE = "billingschedule.installment";

const world = (input: Partial<PlanInput> = {}) => {
  const debts = new Map<string, MovementId[]>();
  const base = setup({ planDebts: (plan) => debts.get(plan.name) ?? [] });
  const plan = base.service.createPlan({
    accountId: base.ali,
    name: "Satış",
    date: "2026-01-31",
    total: tl(1_200),
    count: 6,
    firstDue: "2026-02-28",
    ...input,
  });
  const lines = (id = plan.id) =>
    base.service
      .getPlan(id)
      .installments.map(({ seq, amount, dueDate, status }) => [
        seq,
        amount as number,
        dueDate,
        status,
      ]);
  const change = (more: object = {}) =>
    base.service.changePlan({
      planId: plan.id,
      version: base.service.getPlan(plan.id).version,
      date: "2026-03-15",
      reason: "Ödeme güçlüğü",
      count: 3,
      firstDue: "2026-04-30",
      ...more,
    });
  /** What a plan is, versions and postings aside. */
  const shape = (detail: PlanDetail) => ({
    total: detail.total,
    downPayment: detail.downPayment,
    count: detail.count,
    method: detail.method,
    lines: lines(detail.id),
  });
  return { ...base, debts, plan, lines, change, shape };
};

describe("a plan change", () => {
  test("what the account owed before the change's day stays as it was", () => {
    const { party, collect, ali, change } = world();
    collect(ali, tl(250), "2026-03-01");
    const owed = (to: string) =>
      party.ledger.statement({ accountId: ali, to }).closing;
    const before = ["2026-01-31", "2026-02-28", "2026-03-14"].map(owed);
    change({ difference: tl(50) });
    expect(["2026-01-31", "2026-02-28", "2026-03-14"].map(owed)).toEqual(
      before
    );
    expect(owed("2026-03-15")).toBe(tl(1_000));
  });

  test("a plan is cancelled on the day given", () => {
    const { service, party, ali, plan } = world();
    const { reversed } = service.cancelPlan(
      plan.id,
      plan.version,
      "Vazgeçildi",
      "2026-02-10"
    );
    expect(new Set(reversed.map(({ date }) => date))).toEqual(
      new Set(["2026-02-10"])
    );
    expect(
      party.ledger.statement({ accountId: ali, to: "2026-02-09" }).closing
    ).toBe(tl(1_200));
    expect(party.ledger.balance(ali).balance).toBe(0);
  });

  test("paid lines stay, a part-paid one by its payment, the rest anew", () => {
    const { service, party, collect, ali, plan, lines, change, balanceOf } =
      world();
    collect(ali, tl(250), "2026-03-01");
    const preview = service.previewPlanChange({
      planId: plan.id,
      date: "2026-03-15",
      count: 3,
      firstDue: "2026-04-30",
      difference: tl(50),
    });
    expect([preview.carried, preview.total]).toEqual([tl(950), tl(1_000)]);
    expect(preview.kept.map((line) => line.amount)).toEqual([tl(200), tl(50)]);
    const first = service.getPlan(plan.id).installments[0];
    const done = change({ difference: tl(50) });
    expect(done).toMatchObject({
      changeNo: 1,
      carried: tl(950),
      difference: tl(50),
      status: "active",
      reason: "Ödeme güçlüğü",
    });
    // 1 000,00 in three: the kuruş on the last; the 31st kept through a short month.
    expect(lines()).toEqual([
      [1, tl(200), "2026-02-28", "accrued"],
      [2, tl(50), "2026-03-28", "accrued"],
      [3, 33_333, "2026-04-30", "accrued"],
      [4, 33_333, "2026-05-30", "accrued"],
      [5, 33_334, "2026-06-30", "accrued"],
    ]);
    const after = service.getPlan(plan.id);
    expect(after).toMatchObject({
      total: tl(1_250),
      count: 5,
      downPayment: 0,
      method: "manual",
    });
    // The paid line is the very same record.
    expect(after.installments[0]).toEqual(first);
    // The payments still match what they paid.
    expect(
      service.getPlanStanding(plan.id, { asOf: "2026-03-15" })
    ).toMatchObject({ paid: tl(250), open: tl(1_000), overdue: 0 });
    expect(balanceOf(ali)).toBe(tl(1_000));
    expect(
      party.ledger
        .movements({ accountId: ali })
        .rows.filter((row) => row.side === "credit" && row.reversalOf === null)
        .map((row) => row.openAmount)
    ).toEqual([0]);
    expect(done.before.lines.map((line) => line.amount)).toEqual(
      Array.from({ length: 6 }, () => tl(200))
    );
    expect(service.listPlanChanges(plan.id)).toEqual([done]);
  });

  test("taken back it is the plan it was, payments and all", () => {
    const { service, collect, ali, plan, change, shape, balanceOf } = world({
      downPayment: tl(100),
    });
    collect(ali, tl(250), "2026-03-01");
    const before = shape(service.getPlan(plan.id));
    const standing = service.getPlanStanding(plan.id);
    const done = change();
    expect(service.getPlan(plan.id).downPayment).toBe(tl(100));
    const undone = service.undoPlanChange(done.id);
    expect(undone.status).toBe("undone");
    expect(shape(service.getPlan(plan.id))).toEqual(before);
    const again = service.getPlanStanding(plan.id);
    expect([again.paid, again.open]).toEqual([standing.paid, standing.open]);
    expect(again.lines.map((line) => line.paid)).toEqual(
      standing.lines.map((line) => line.paid)
    );
    expect(balanceOf(ali)).toBe(tl(950));
    refused(
      () => service.undoPlanChange(done.id),
      "changeUndone",
      "WRONG_STATUS"
    );
    // A later change numbers on.
    expect(change().changeNo).toBe(2);
    refused(() => service.undoPlanChange(MISSING as never), "notFound");
  });

  test("only the latest, while its lines are unpaid and as it left them", () => {
    const { service, party, collect, ali, plan, change } = world();
    const early = collect(ali, tl(50), "2026-02-01");
    const first = change();
    const second = change({ count: 2, reason: "İkinci" });
    refused(() => service.undoPlanChange(first.id), "notLatestChange");
    const payment = collect(ali, tl(10), "2026-04-30");
    refused(() => service.undoPlanChange(second.id), "changePaid", "BLOCKED");
    party.ledger.reverse(payment.id);
    service.undoPlanChange(second.id, "Vazgeçildi");
    // A kept line taken back by hand: the change no longer stands on what it left.
    const kept = service.getPlan(plan.id).installments[0];
    service.reverseAccrual(kept?.accrualId as never);
    refused(() => service.undoPlanChange(first.id), "planMoved");
    // What had paid the line pays the next one; taken back too, nothing of the plan is paid: it is
    // cancelled, and changed no more.
    party.ledger.reverse(early.id);
    service.cancelPlan(plan.id, service.getPlan(plan.id).version);
    refused(() => service.undoPlanChange(first.id), "planNotActive");
    refused(() => change(), "planNotActive");
  });

  test("a part-paid line keeps its payment beside an older debt of the account", () => {
    const { service, party, collect, ali, plan, change } = world();
    collect(ali, tl(50), "2026-03-01");
    party.ledger.post({
      accountId: ali,
      date: "2026-01-01",
      kind: "charge",
      side: "debit",
      amount: tl(500),
    });
    change();
    const [kept] = service.getPlan(plan.id).installments;
    expect(kept?.amount).toBe(tl(50));
    const { partyMovementId } = service.getAccrual(kept?.accrualId as never);
    expect(party.ledger.get(partyMovementId)?.openAmount).toBe(0);
  });

  test("interest charged before stays; interest on the new lines goes", () => {
    const { service, party, ali, plan, change, balanceOf } = world();
    service.saveLateRule({
      name: "Genel",
      isGeneral: true,
      ratePct: asPct2(300),
      startsOn: "2026-01-01",
    });
    service.applyLateCharges({ asOf: "2026-03-10" });
    expect(balanceOf(ali)).toBe(tl(1_200) + 200);
    const done = change({ firstDue: "2026-03-20" });
    expect(balanceOf(ali)).toBe(tl(1_200) + 200);
    const [added] = service.applyLateCharges({ asOf: "2026-03-30" });
    expect(added?.amount).toBe(400);
    const payment = party.ledger.post({
      accountId: ali,
      date: "2026-03-30",
      kind: "collection",
      side: "credit",
      amount: tl(4),
    });
    const match = party.ledger.allocate(
      service.getAccrual(added?.accrualId as never).partyMovementId,
      payment.id
    );
    refused(() => service.undoPlanChange(done.id), "chargePaid", "BLOCKED");
    party.ledger.unallocate(match.id);
    service.undoPlanChange(done.id);
    expect(service.listCharges().map((charge) => charge.status)).toEqual([
      "active",
      "reversed",
    ]);
    expect(service.getPlan(plan.id).installments).toHaveLength(6);
    expect(balanceOf(ali)).toBe(tl(1_200) + 200 - tl(4));
  });

  test("what is taken off closes the plan; an empty one is cancelled instead", () => {
    const { service, collect, ali, plan, change, lines, balanceOf } = world();
    refused(
      () => change({ difference: -tl(1_200), count: undefined }),
      "planWouldBeEmpty",
      "BLOCKED"
    );
    collect(ali, tl(450), "2026-03-01");
    const done = change({ difference: -tl(750), count: undefined });
    expect(done.after.lines).toHaveLength(3);
    expect(balanceOf(ali)).toBe(0);
    expect(service.getPlanStanding(plan.id).next).toBeNull();
    refused(() => change(), "nothingToChange");
    service.undoPlanChange(done.id);
    expect(lines()).toHaveLength(6);
    expect(balanceOf(ali)).toBe(tl(750));
    expect(refused(() => change({ difference: -tl(751) }), "invalid")).toEqual({
      difference: "Düşülen tutar kalan borcu (750,00) aşamaz.",
    });
    expect(() => change({ version: 99 })).toThrow(
      expect.objectContaining({ code: "VERSION_CONFLICT" })
    );
    expect(lines()).toHaveLength(6);
  });

  test("lines posted when due, a payable plan, and a foreign account", () => {
    const due = world({ accrue: "on_due" });
    due.service.runPlans({ upTo: "2026-02-28" });
    const done = due.change();
    // The posted line was unpaid: it is laid out anew with the rest, nothing posted yet.
    expect(due.lines().map((line) => line[3])).toEqual([
      "planned",
      "planned",
      "planned",
    ]);
    expect(due.balanceOf(due.ali)).toBe(0);
    due.service.runPlans({ upTo: "2026-04-30" });
    due.service.undoPlanChange(done.id);
    expect(due.lines().map((line) => line[3])).toEqual([
      "accrued",
      ...Array.from({ length: 5 }, () => "planned"),
    ]);
    expect(due.balanceOf(due.ali)).toBe(tl(200));

    const { service, party, supplier, usd } = setup();
    const owed = service.createPlan({
      accountId: supplier,
      direction: "payable",
      name: "Alış",
      date: "2026-01-01",
      total: tl(300),
      count: 3,
      firstDue: "2026-02-01",
    });
    party.ledger.post({
      accountId: supplier,
      date: "2026-02-01",
      kind: "payment",
      side: "debit",
      amount: tl(50),
    });
    party.ledger.autoAllocate(supplier);
    service.changePlan({
      planId: owed.id,
      version: owed.version,
      date: "2026-02-01",
      reason: "Anlaşma",
      method: "manual",
      lines: [{ dueDate: "2026-06-01", amount: tl(250) }],
    });
    expect(service.getPlanStanding(owed.id)).toMatchObject({
      paid: tl(50),
      open: tl(250),
    });
    expect(party.ledger.balance(supplier).balance).toBe(-tl(250));

    const dollars = service.createPlan({
      accountId: usd,
      name: "USD",
      date: "2026-01-01",
      total: tl(300),
      count: 3,
      firstDue: "2026-02-01",
      rate: rate(40),
    });
    party.ledger.post({
      accountId: usd,
      date: "2026-02-01",
      kind: "collection",
      side: "credit",
      amount: tl(50),
      rate: rate(42),
    });
    party.ledger.autoAllocate(usd);
    const dollarChange = {
      planId: dollars.id,
      version: dollars.version,
      date: "2026-02-01",
      reason: "Anlaşma",
      count: 1,
      firstDue: "2026-06-01",
    };
    refused(() => service.changePlan(dollarChange), "rateRequired");
    service.changePlan({ ...dollarChange, rates: { USD: rate(43) } });
    const [kept, added] = service.getPlan(dollars.id).installments;
    // The kept line keeps its own rate; the new one is posted at the day's.
    expect(service.getAccrual(kept?.accrualId as never).rate).toBe(40_000_000);
    expect(service.getAccrual(added?.accrualId as never).rate).toBe(43_000_000);
    expect(party.ledger.balance(usd).balance).toBe(tl(250));
  });

  test("a plan that posts nothing: by the payments of its debt", () => {
    const { service, party, ali, plan, debts, collect, change, lines, shape } =
      world({ accrue: "none" });
    const invoice = (amount: number, date: string, id: string) =>
      party.ledger.post({
        accountId: ali,
        date,
        kind: "invoice",
        side: "debit",
        amount: tl(amount),
        sourceType: "sales.invoice",
        sourceId: id,
      });
    const bill = invoice(1_200, "2026-01-31", MISSING);
    debts.set("Satış", [bill.id, MISSING as never]);
    collect(ali, tl(250), "2026-03-01");
    const before = shape(service.getPlan(plan.id));
    const done = change({ difference: tl(60) });
    expect(lines().map((line) => line[1])).toEqual([
      tl(200),
      tl(50),
      33_666,
      33_667,
      33_667,
    ]);
    // The financing charge's invoice is posted after it.
    const charge = invoice(
      60,
      "2026-03-15",
      "0193a3c4-7e21-7a3b-9c4d-00000000e009"
    );
    debts.set("Satış", [bill.id, charge.id]);
    expect(
      service.getPlanStanding(plan.id, { asOf: "2026-05-01" })
    ).toMatchObject({
      paid: tl(250),
      open: tl(1_010),
      overdue: 33_666,
      overdueCount: 1,
      next: { seq: 3, daysOverdue: 1, state: "overdue" },
    });
    party.ledger.reverse(charge.id);
    service.undoPlanChange(done.id);
    expect(shape(service.getPlan(plan.id))).toEqual(before);
    expect(service.getPlanStanding(plan.id).paid).toBe(tl(250));

    // The host said nothing of its debt: what is paid is not guessed.
    const bare = setup();
    const unknown = bare.service.createPlan({
      accountId: bare.ali,
      name: "Satış",
      date: "2026-01-31",
      total: tl(10),
      count: 1,
      firstDue: "2026-02-28",
      accrue: "none",
    });
    expect(() => bare.service.getPlanStanding(unknown.id)).toThrow(TypeError);
    // A postponement needs no payments.
    bare.service.postpone({
      sourceType: LINE,
      sourceId: unknown.installments[0]?.id as string,
      dueDate: "2026-03-31",
      reason: "Rica",
    });
    expect(
      bare.service.postponePlan({
        planId: unknown.id,
        months: 1,
        reason: "Rica",
      })
    ).toHaveLength(1);
  });

  test("lines of nothing are no part of what is unpaid", () => {
    const { service, ali } = setup();
    // Two kuruş over three lines: the first is a line of nothing.
    const plan = service.createPlan({
      accountId: ali,
      name: "Küçük",
      date: "2026-01-01",
      total: 2 as never,
      count: 3,
      firstDue: "2026-02-01",
    });
    const input = {
      planId: plan.id,
      date: "2026-01-01",
      count: 1,
      firstDue: "2026-06-01",
    };
    expect(service.previewPlanChange(input)).toMatchObject({
      carried: 2,
      kept: [],
    });
    const done = service.changePlan({
      ...input,
      version: plan.version,
      reason: "Tek seferde",
    });
    service.undoPlanChange(done.id);
    expect(
      service
        .getPlan(plan.id)
        .installments.map((line) => [line.amount, line.status])
    ).toEqual([
      [0, "cancelled"],
      [1, "accrued"],
      [1, "accrued"],
    ]);
  });

  test("six left become nine, no kuruş lost", () => {
    const { service, plan, change } = world({ total: 855_855 as never });
    change({ count: 9 });
    const amounts = service
      .getPlan(plan.id)
      .installments.map((line) => line.amount as number);
    expect(amounts).toHaveLength(9);
    expect(amounts.reduce((sum, amount) => sum + amount, 0)).toBe(855_855);
    expect(Math.max(...amounts) - Math.min(...amounts)).toBeLessThan(9);
  });
});

describe("a plan's standing", () => {
  test("month ends: the 31st falls on the last day of a shorter month", () => {
    const { service, ali } = setup();
    const dates = (firstDue: string) =>
      service
        .previewPlan({
          accountId: ali,
          name: "P",
          date: firstDue,
          total: tl(4),
          count: 4,
          firstDue,
        })
        .map((line) => line.dueDate);
    expect(dates("2026-12-31")).toEqual([
      "2026-12-31",
      "2027-01-31",
      "2027-02-28",
      "2027-03-31",
    ]);
    expect(dates("2028-01-31")).toEqual([
      "2028-01-31",
      "2028-02-29",
      "2028-03-31",
      "2028-04-30",
    ]);
  });

  test("the open lines of every plan, as a screen lists them", () => {
    const { service, collect, ali, supplier } = setup();
    const plan = (accountId: typeof ali, name: string, firstDue: string) =>
      service.createPlan({
        accountId,
        name,
        date: "2026-10-01",
        total: tl(300),
        count: 3,
        firstDue,
      });
    plan(ali, "A", "2026-10-10");
    plan(supplier, "B", "2026-10-15");
    const gone = plan(ali, "C", "2026-10-01");
    service.cancelPlan(gone.id, gone.version);
    collect(ali, tl(150), "2026-10-10");
    const list = (query?: object) =>
      service
        .listDueInstallments(query)
        .map((line) => [line.planName, line.seq, line.open, line.state]);
    // Today is 12 November.
    expect(list({ overdueOnly: true })).toEqual([
      ["B", 1, tl(100), "overdue"],
      ["A", 2, tl(50), "overdue"],
    ]);
    expect(list({ accountId: ali, asOf: "2026-11-01" })).toEqual([
      ["A", 2, tl(50), "partial"],
      ["A", 3, tl(100), "waiting"],
    ]);
    expect(list({ to: "2026-11-15" })).toHaveLength(3);
    // Expected on one day: the lower line number first.
    const later = service.createPlan({
      accountId: supplier,
      name: "D",
      date: "2026-10-01",
      total: tl(2),
      method: "manual",
      lines: [
        { dueDate: "2027-05-01", amount: tl(1) },
        { dueDate: "2027-05-01", amount: tl(1) },
      ],
    });
    expect(service.getPlanStanding(later.id).next?.seq).toBe(1);
    service.cancelPlan(later.id, later.version);
    expect(list()).toHaveLength(5);
    expect(service.getPlanStanding(gone.id)).toMatchObject({
      total: 0,
      lines: [],
      next: null,
    });
    expect(
      refused(() => service.getPlanStanding(gone.id, { asOf: "x" }), "invalid")
    ).toEqual({ asOf: "Geçerli bir tarih girin (GG.AA.YYYY)." });
  });

  test("a debt larger than the plan: its other part is paid first", () => {
    const debts: MovementId[] = [];
    const { service, party, ali, collect } = setup({ planDebts: () => debts });
    const plan = service.createPlan({
      accountId: ali,
      name: "P",
      date: "2026-01-01",
      total: tl(200),
      count: 2,
      firstDue: "2026-02-01",
      accrue: "none",
    });
    debts.push(
      party.ledger.post({
        accountId: ali,
        date: "2026-01-01",
        kind: "invoice",
        side: "debit",
        amount: tl(300),
        sourceType: "sales.invoice",
        sourceId: MISSING,
      }).id
    );
    collect(ali, tl(60), "2026-01-01");
    collect(ali, tl(90), "2026-02-01");
    expect(service.getPlanStanding(plan.id).lines.map((l) => l.paid)).toEqual([
      tl(50),
      0,
    ]);
  });
});
