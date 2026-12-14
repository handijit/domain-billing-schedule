import { DatabaseSync } from "node:sqlite";

import { createDataContext, migrateDataTables } from "@handijitcom/data/sqlite";
import { asKurus } from "@handijitcom/decimal";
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
});
