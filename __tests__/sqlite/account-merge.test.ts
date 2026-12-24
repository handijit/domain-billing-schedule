import { asPct2 } from "@handijitcom/decimal";
import type { AccountId } from "@handijitcom/domain-party";
import { describe, expect, test } from "vitest";

import { monthly, setup, tl } from "../support/billing";

/** Two cards of one customer, Ali's and a duplicate, each with an account of its own. */
const world = () => {
  const base = setup();
  const twin = base.party.contacts.save({ kind: "customer", name: "Ali V." });
  const twinAccount = base.party.accounts.ensure(twin.id).id;
  const merge = () =>
    base.party.contacts.merge({
      keepId: base.aliContact.id,
      mergeId: twin.id,
      mergeVersion: base.party.contacts.get(twin.id)?.version as number,
    });
  const rule = (accountId: AccountId, name: string) =>
    base.service.saveLateRule({
      name,
      accountId,
      ratePct: asPct2(300),
      startsOn: "2026-01-01",
    });
  return { ...base, twinAccount, merge, rule };
};

describe("two party accounts merged", () => {
  test("every record moves to the account that stays and works on there", () => {
    const { service, ali, twinAccount, merge, rule, moves, balanceOf, db } =
      world();
    const schedule = service.saveSchedule({
      accountId: twinAccount,
      amount: tl(10),
      rule: monthly("2026-01-01"),
      startsOn: "2026-01-01",
    });
    service.runSchedules({ upTo: "2026-01-31" });
    const plan = service.createPlan({
      accountId: twinAccount,
      name: "P",
      date: "2026-01-01",
      total: tl(90),
      count: 3,
      firstDue: "2026-01-31",
    });
    const recurring = service.saveRecurring({
      name: "R",
      rule: monthly("2026-01-01"),
      accountId: twinAccount,
      amount: tl(5),
    });
    const task = service.saveRecurringTask({
      kind: "invoice",
      name: "T",
      rule: monthly("2026-01-01"),
      accountId: twinAccount,
    });
    const own = rule(twinAccount, "İkiz");
    const [charge] = service.applyLateCharges({ asOf: "2026-01-31" });
    const before = balanceOf(twinAccount);

    merge();
    expect(moves).toHaveLength(1);
    expect(moves[0]).toMatchObject({
      "billingschedule_schedule.account_id": 1,
      "billingschedule_plan.account_id": 1,
      "billingschedule_recurring.account_id": 1,
      "billingschedule_recurring_task.account_id": 1,
      "billingschedule_accrual.account_id": 5,
      "billingschedule_late_rule.account_id": 1,
      "billingschedule_charge.account_id": 1,
    });
    expect(balanceOf(ali)).toBe(before);
    expect(
      [
        service.getSchedule(schedule.id),
        service.getPlan(plan.id),
        service.getRecurring(recurring.id),
        service.getRecurringTask(task.id),
        service.getLateRule(own.id),
      ].map((record) => record.accountId)
    ).toEqual([ali, ali, ali, ali, ali]);
    // The same day charges nothing again; the next days go on, on the account that stays.
    expect(service.applyLateCharges({ asOf: "2026-01-31" })).toEqual([]);
    expect(service.listCharges({ accountId: ali })).toMatchObject([
      { id: charge?.id },
    ]);
    expect(
      service
        .runSchedules({ upTo: "2026-02-28" })
        .created.map((line) => line.accountId)
    ).toEqual([ali]);
    service.changePlan({
      planId: plan.id,
      version: service.getPlan(plan.id).version,
      date: "2026-02-01",
      reason: "Yeniden",
      count: 2,
      firstDue: "2026-03-31",
    });
    expect(balanceOf(ali)).toBe(before + tl(10));
    // Each moved row is in the journal.
    const journaled = db
      .prepare(
        "SELECT count(*) AS n FROM data_journal WHERE table_name = 'billingschedule_schedule' AND op = 'update'"
      )
      .get() as { n: number };
    expect(journaled.n).toBe(1);
  });

  test("what an account has only once: the one that stays keeps its own", () => {
    const { service, party, ali, twinAccount, merge, rule } = world();
    for (const id of [ali, twinAccount]) {
      party.ledger.setOpeningBalance({
        accountId: id,
        date: "2026-01-01",
        amount: tl(100),
      });
      service.postpone({
        sourceType: "party.account",
        sourceId: id,
        currentDueDate: "2026-01-01",
        dueDate: id === ali ? "2026-03-01" : "2026-04-01",
        reason: "Rica",
      });
    }
    const kept = rule(ali, "Ali");
    rule(twinAccount, "İkiz");
    // The twin's devir was taken back since: its postponement has no debt to stay with.
    party.ledger.setOpeningBalance({
      accountId: twinAccount,
      date: "2026-01-01",
      amount: tl(0),
    });
    merge();
    expect(service.listLateRules().map((each) => each.id)).toEqual([kept.id]);
    expect(service.listPostponements()).toMatchObject([
      { sourceId: ali, effectiveDate: "2026-03-01" },
    ]);
    expect(
      service.previewLateCharges({
        asOf: "2026-03-11",
        accountId: ali,
        scope: "account",
      })
    ).toMatchObject([
      { baseType: "party.account", baseId: ali, amount: 100, daysLate: 10 },
    ]);
  });

  test("a lone postponed opening balance moves with its charges", () => {
    const { service, party, ali, twinAccount, merge, rule } = world();
    party.ledger.setOpeningBalance({
      accountId: twinAccount,
      date: "2026-01-01",
      amount: tl(100),
    });
    service.postpone({
      sourceType: "party.account",
      sourceId: twinAccount,
      currentDueDate: "2026-01-01",
      dueDate: "2026-03-01",
      reason: "Rica",
    });
    rule(twinAccount, "İkiz");
    const scope = { scope: "account" } as const;
    service.applyLateCharges({
      asOf: "2026-03-11",
      accountId: twinAccount,
      ...scope,
    });
    merge();
    expect(service.listPostponements()[0]?.sourceId).toBe(ali);
    expect(
      service.previewLateCharges({
        asOf: "2026-03-11",
        accountId: ali,
        ...scope,
      })
    ).toEqual([]);
    expect(() => service.movePartyAccount(ali, ali)).toThrow(TypeError);
  });
});
