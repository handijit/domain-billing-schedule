import { DatabaseSync } from "node:sqlite";

import { createDataContext, migrateDataTables } from "@handijitcom/data/sqlite";
import { asKurus, asPct2 } from "@handijitcom/decimal";
import {
  createPartyStore,
  migratePartySchema,
} from "@handijitcom/domain-party/sqlite";
import { expect, test } from "vitest";

import { BILLING_SCHEDULE_MOVEMENT_KINDS } from "../lib/index";
import {
  createBillingScheduleService,
  migrateBillingScheduleSchema,
} from "../lib/sqlite";

// The README's quick start, as written there.
test("quick start", () => {
  const db = new DatabaseSync(":memory:");
  migrateDataTables(db);
  migratePartySchema(db);
  migrateBillingScheduleSchema(db);
  const data = createDataContext(db, {
    now: () => Date.parse("2026-11-12T07:00:00.000Z"),
  });
  const party = createPartyStore(data, {
    kinds: BILLING_SCHEDULE_MOVEMENT_KINDS,
  });
  const billing = createBillingScheduleService(data, { ledger: party.ledger });

  const accountId = party.accounts.ensure(
    party.contacts.save({ kind: "customer", name: "Acme Yönetim" }).id
  ).id;
  billing.saveSchedule({
    accountId,
    sourceType: "contract.contract",
    sourceId: "0193a3c4-7e21-7a3b-9c4d-00000000c001",
    amount: asKurus(300_00),
    rule: { schema: 1, frequency: "monthly", start: "2026-09-01" },
    startsOn: "2026-09-16",
    dueOffsetDays: 10,
  });
  expect(
    billing
      .runSchedules({ upTo: "2026-11-30" })
      .created.map((line) => line.amount)
  ).toEqual([150_00, 300_00, 300_00]);
  expect(billing.runSchedules({ upTo: "2026-11-30" }).created.length).toBe(0);
  expect(party.ledger.balance(accountId).balance).toBe(750_00);
  expect(billing.listOverdue().map((line) => line.dueDate)).toEqual([
    "2026-09-26",
    "2026-10-11",
    "2026-11-11",
  ]);

  const plan = billing.createPlan({
    accountId,
    name: "Pano",
    date: "2026-11-12",
    total: asKurus(1_000_00),
    count: 3,
    firstDue: "2026-11-30",
  });
  expect(plan.installments.map((line) => [line.dueDate, line.amount])).toEqual([
    ["2026-11-30", 333_33],
    ["2026-12-30", 333_33],
    ["2027-01-30", 333_34],
  ]);
  billing.saveLateRule({
    name: "Genel",
    isGeneral: true,
    ratePct: asPct2(3_00),
    startsOn: "2026-11-12",
  });
  billing.postponePlan({
    planId: plan.id,
    months: 1,
    from: "2026-12-01",
    reason: "Müşteri istedi",
  });
  const late = () =>
    billing
      .applyLateCharges({
        asOf: "2026-12-30",
        baseIds: [plan.installments[0]?.id as string],
      })
      .map((charge) => charge.amount);
  expect(late()).toEqual([10_00]);
  expect(late()).toEqual([]);
  const change = billing.changePlan({
    planId: plan.id,
    version: plan.version,
    date: "2026-12-30",
    reason: "Yeniden yapılandırma",
    count: 6,
    firstDue: "2027-01-31",
  });
  expect(billing.getPlanStanding(plan.id)).toMatchObject({
    open: 1_000_00,
    lines: { length: 6 },
  });
  billing.undoPlanChange(change.id);
  expect(billing.getPlan(plan.id).installments).toHaveLength(3);
});
