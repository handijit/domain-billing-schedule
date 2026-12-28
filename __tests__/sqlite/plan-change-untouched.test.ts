import { describe, expect, test } from "vitest";

import type { PlanInput } from "../../lib/index";
import { MISSING, setup, tl } from "../support/billing";

// A change writes only what it changes: an open line asked for with the same day and amount is
// the same record after it, its debt and its lateness as they were.

const JAN = "2026-01-22";
const FEB = "2026-02-22";
const MAR = "2026-03-22";
const APR = "2026-04-22";

const world = (input: Partial<PlanInput> = {}) => {
  const base = setup({ planDebts: () => debts });
  const debts: never[] = [];
  const { service, party, ali } = base;
  const plan = service.createPlan({
    accountId: ali,
    name: "Tedavi",
    date: JAN,
    method: "manual",
    total: tl(3_000),
    lines: [JAN, FEB, MAR].map((dueDate) => ({ dueDate, amount: tl(1_000) })),
    ...input,
  });
  const lines = () => service.getPlan(plan.id).installments;
  const request = (asked: readonly (readonly [string, number])[]) => {
    const amounts = asked.map(([dueDate, lira]) => ({
      dueDate,
      amount: tl(lira),
    }));
    return {
      planId: plan.id,
      date: "2026-03-01",
      method: "manual" as const,
      lines: amounts,
      difference:
        amounts.reduce((sum, { amount }) => sum + amount, 0) -
        service.getPlanStanding(plan.id).open,
    };
  };
  const change = (...asked: readonly (readonly [string, number])[]) =>
    service.changePlan({
      ...request(asked),
      version: service.getPlan(plan.id).version,
      reason: "Fiyat değişti",
    });
  const movementOf = (at: number) =>
    service.getAccrual(lines()[at]?.accrualId as never).partyMovementId;
  /** The payment day the host writes on each line's debt. */
  const setDays = () => {
    for (const [at, { dueDate }] of lines().entries())
      party.ledger.setDue({ movementId: movementOf(at), dueOn: dueDate });
  };
  const overdue = () =>
    party.ledger
      .openDebts({ accountId: ali, today: "2026-03-02" })
      .filter((debt) => debt.overdue)
      .map(({ dueOn, movement }) => [dueOn, movement.openAmount])
      .toSorted();
  const owed = (to: string) =>
    party.ledger.statement({ accountId: ali, to }).closing;
  const shape = () =>
    lines().map(({ seq, dueDate, amount }) => [seq, dueDate, amount]);
  return {
    ...base,
    plan,
    debts,
    lines,
    request,
    change,
    movementOf,
    setDays,
    overdue,
    owed,
    shape,
  };
};

describe("a plan change and the lines it does not change", () => {
  // Guard: with the last instalment made smaller, January's and February's became debts of the
  // change's day and were late no more.
  test("only the last line is written anew; the others keep their record and their lateness", () => {
    const { service, party, ali, lines, change, setDays, overdue, shape } =
      world();
    setDays();
    const before = lines();
    const written = () => party.ledger.movements({ accountId: ali }).total;
    const count = written();
    const done = change([JAN, 1_000], [FEB, 1_000], [MAR, 500]);
    expect(lines().slice(0, 2)).toEqual(before.slice(0, 2));
    expect(shape()[2]).toEqual([3, MAR, tl(500)]);
    // The one reversal and the one new debt.
    expect(written()).toBe(count + 2);
    expect(overdue()).toEqual([
      [JAN, tl(1_000)],
      [FEB, tl(1_000)],
    ]);
    service.undoPlanChange(done.id);
    expect(lines().slice(0, 2)).toEqual(before.slice(0, 2));
    expect(shape()).toEqual([
      [1, JAN, tl(1_000)],
      [2, FEB, tl(1_000)],
      [3, MAR, tl(1_000)],
    ]);
    expect(party.ledger.balance(ali).balance).toBe(tl(3_000));
  });

  test("a line of another amount is as old as the one it replaces, and has its number", () => {
    const { service, change, movementOf, setDays, overdue, owed, shape } =
      world();
    const past = [JAN, "2026-02-28"].map(owed);
    const done = change([JAN, 800], [FEB, 1_000], [MAR, 1_000]);
    expect(shape()).toEqual([
      [1, JAN, tl(800)],
      [2, FEB, tl(1_000)],
      [3, MAR, tl(1_000)],
    ]);
    // Its payment day may be written though the change came after it.
    setDays();
    expect(overdue()).toEqual([
      [JAN, tl(800)],
      [FEB, tl(1_000)],
    ]);
    // What was owed on the days before stays as it was read.
    expect([JAN, "2026-02-28"].map(owed)).toEqual(past);
    expect(owed("2026-03-01")).toBe(tl(2_800));
    const changed = movementOf(0);
    service.undoPlanChange(done.id);
    expect(movementOf(0)).not.toBe(changed);
    setDays();
    expect(overdue()).toEqual([
      [JAN, tl(1_000)],
      [FEB, tl(1_000)],
    ]);
    expect([JAN, "2026-02-28"].map(owed)).toEqual(past);
  });

  test("paid and part-paid lines: the open part asked for again leaves the line whole", () => {
    const { service, ali, collect, lines, request, change, shape } = world();
    collect(ali, tl(1_400), FEB);
    const before = lines();
    const asked = [
      [FEB, 600],
      [MAR, 500],
      [APR, 500],
    ] as const;
    const preview = service.previewPlanChange(request(asked));
    expect([preview.carried, preview.total]).toEqual([tl(1_600), tl(1_600)]);
    expect(preview.kept.map(({ id, amount }) => [id, amount])).toEqual([
      [before[0]?.id, tl(1_000)],
      [before[1]?.id, tl(1_000)],
    ]);
    expect(
      preview.lines.map(({ dueDate, amount }) => [dueDate, amount])
    ).toEqual([
      [MAR, tl(500)],
      [APR, tl(500)],
    ]);
    const done = change(...asked);
    expect(lines().slice(0, 2)).toEqual(before.slice(0, 2));
    expect(shape().slice(2)).toEqual([
      [3, MAR, tl(500)],
      [4, APR, tl(500)],
    ]);
    expect(service.getPlanStanding(done.planId)).toMatchObject({
      total: tl(3_000),
      paid: tl(1_400),
      open: tl(1_600),
    });
    // A payment of a line the change left alone does not hold the change.
    collect(ali, tl(600), "2026-03-02");
    service.undoPlanChange(done.id);
    expect(service.getPlanStanding(done.planId).lines).toMatchObject([
      { paid: tl(1_000), open: 0 },
      { paid: tl(1_000), open: 0 },
      { paid: 0, open: tl(1_000) },
    ]);
  });

  test("a part-paid line asked for less stays by its payment, its rest as old as it", () => {
    const {
      service,
      party,
      ali,
      collect,
      change,
      movementOf,
      shape,
      balanceOf,
    } = world();
    collect(ali, tl(1_400), FEB);
    const done = change([FEB, 300], [MAR, 1_000]);
    expect(shape()).toEqual([
      [1, JAN, tl(1_000)],
      [2, FEB, tl(400)],
      [3, MAR, tl(1_000)],
      [4, FEB, tl(300)],
    ]);
    expect(party.ledger.get(movementOf(3))).toMatchObject({
      date: "2026-03-01",
      countsFrom: JAN,
    });
    expect(balanceOf(ali)).toBe(tl(1_300));
    service.undoPlanChange(done.id);
    expect(balanceOf(ali)).toBe(tl(1_600));
    expect(shape()).toEqual([
      [1, JAN, tl(1_000)],
      [2, FEB, tl(1_000)],
      [3, MAR, tl(1_000)],
    ]);
  });

  test("a line moved to another day is another line", () => {
    const { change, shape, lines } = world();
    const before = lines();
    change([JAN, 1_000], [MAR, 1_000], [APR, 1_000]);
    expect(shape()).toEqual([
      [1, JAN, tl(1_000)],
      [3, MAR, tl(1_000)],
      [4, APR, tl(1_000)],
    ]);
    expect(lines()[1]).toEqual(before[2]);
  });

  test("two changes one after the other are taken back one by one", () => {
    const { service, change, shape, balanceOf, ali } = world();
    const first = change([JAN, 1_000], [FEB, 1_000], [MAR, 500]);
    const second = change([JAN, 700], [FEB, 1_000], [MAR, 500]);
    service.undoPlanChange(second.id);
    expect(balanceOf(ali)).toBe(tl(2_500));
    service.undoPlanChange(first.id);
    expect(shape()).toEqual([
      [1, JAN, tl(1_000)],
      [2, FEB, tl(1_000)],
      [3, MAR, tl(1_000)],
    ]);
    expect(balanceOf(ali)).toBe(tl(3_000));
  });

  test("a line waiting for its day waits on, and its posting does not hold the change", () => {
    const { service, change, lines, balanceOf, ali } = world({
      accrue: "on_due",
    });
    const before = lines();
    const done = change([JAN, 1_000], [FEB, 1_000], [MAR, 500]);
    expect(lines().slice(0, 2)).toEqual(before.slice(0, 2));
    service.runPlans({ upTo: "2026-03-01" });
    expect(balanceOf(ali)).toBe(tl(2_000));
    service.undoPlanChange(done.id);
    expect(lines().map(({ amount, status }) => [amount, status])).toEqual([
      [tl(1_000), "accrued"],
      [tl(1_000), "accrued"],
      [tl(1_000), "planned"],
    ]);
  });

  test("a line taken back by hand is posted by the change", () => {
    const { service, change, lines, balanceOf, ali } = world();
    service.reverseAccrual(lines()[0]?.accrualId as never);
    expect(balanceOf(ali)).toBe(tl(2_000));
    change([JAN, 1_000], [FEB, 1_000], [MAR, 1_000]);
    expect(balanceOf(ali)).toBe(tl(3_000));
    expect(lines().map(({ status }) => status)).toEqual([
      "accrued",
      "accrued",
      "accrued",
    ]);
  });

  test("a postponed line stays when asked for on the day it is expected now", () => {
    const { service, change, lines } = world();
    service.postpone({
      sourceType: "billingschedule.installment",
      sourceId: lines()[1]?.id as string,
      dueDate: APR,
      reason: "Rica",
    });
    const [, postponed] = lines();
    change([JAN, 1_000], [MAR, 500], [APR, 1_000]);
    expect(lines()[1]).toEqual(postponed);
  });

  test("a plan that posts nothing keeps its lines by what is paid of its debt", () => {
    const { service, party, ali, collect, change, debts, lines, plan } = world({
      accrue: "none",
    });
    const bill = party.ledger.post({
      accountId: ali,
      date: JAN,
      kind: "invoice",
      side: "debit",
      amount: tl(3_000),
      sourceType: "sales.invoice",
      sourceId: MISSING,
    });
    debts.push(bill.id as never);
    collect(ali, tl(1_400), FEB);
    const ids = lines().map(({ id }) => id);
    change([FEB, 600], [MAR, 400], [APR, 600]);
    expect(lines().map(({ id }) => ids.indexOf(id))).toEqual([0, 1, -1, -1]);
    expect(
      service
        .getPlanStanding(plan.id)
        .lines.map(({ paid, open }) => [paid, open])
    ).toEqual([
      [tl(1_000), 0],
      [tl(400), tl(600)],
      [0, tl(400)],
      [0, tl(600)],
    ]);
  });
});
