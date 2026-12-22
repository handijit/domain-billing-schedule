#!/bin/sh
# The gate measures the source; this measures the tarball a consumer installs. It packs the built
# package, installs the tarball into an empty project with its peers from npm, loads both entries
# by their published names as an ES module and as CommonJS, and runs real work through them: a
# migrated file where a contract's monthly fee is charged once per period (the first by its
# days) to the party ledger, a plan's instalments split with the kuruş on the last, and a
# charge under a taken key refused with its reason; then the plan changed, late interest
# charged once and all of it taken back.
# Run it after `npm run build`. Network access is needed for the peers.
set -e

ROOT="$(pwd)"
TARBALL="$ROOT/$(npm pack --silent | tail -n 1)"

WORK="$(mktemp -d)"
trap 'rm -rf "$WORK"; rm -f "$TARBALL"' EXIT
cd "$WORK"
npm init -y >/dev/null
npm install --ignore-scripts --no-audit --no-fund --loglevel=error \
  "$TARBALL" "@handijitcom/data@^2.1.0" "@handijitcom/date@^1.3.0" \
  "@handijitcom/decimal@^1.0.0" "@handijitcom/domain-party@^1.2.0" \
  "@handijitcom/recurrence@^1.0.0" "@handijitcom/tr-codes@^1.0.0" \
  "@handijitcom/tr@^1.1.0"

cat > esm.mjs <<'JS'
import { DatabaseSync } from "node:sqlite";

import { createDataContext, migrateDataTables } from "@handijitcom/data/sqlite";
import { createPartyStore, migratePartySchema } from "@handijitcom/domain-party/sqlite";
import { BILLING_SCHEDULE_MOVEMENT_KINDS, isBillingScheduleError } from "@handijitcom/domain-billing-schedule";
import { BILLING_SCHEDULE_MODULE, createBillingScheduleService, migrateBillingScheduleSchema } from "@handijitcom/domain-billing-schedule/sqlite";

const db = new DatabaseSync(":memory:");
migrateDataTables(db);
migratePartySchema(db);
migrateBillingScheduleSchema(db);
const data = createDataContext(db, { now: () => Date.parse("2026-11-12T07:00:00.000Z") });
const party = createPartyStore(data, { kinds: BILLING_SCHEDULE_MOVEMENT_KINDS });
const billing = createBillingScheduleService(data, { ledger: party.ledger });
const accountId = party.accounts.ensure(party.contacts.save({ kind: "customer", name: "Acme" }).id).id;
billing.saveSchedule({ accountId, amount: 30000, rule: { schema: 1, frequency: "monthly", start: "2026-10-01" }, startsOn: "2026-10-16" });
const first = billing.runSchedules({ upTo: "2026-11-30" }).created.map((line) => line.amount);
const second = billing.runSchedules({ upTo: "2026-11-30" }).created.length;
const plan = billing.createPlan({ accountId, name: "Taksit", date: "2026-11-12", total: 1000, count: 3, firstDue: "2026-12-12" });
billing.accrue({ accountId, amount: 100, date: "2026-11-12", key: "k" });
let reason;
try {
  billing.accrue({ accountId, amount: 200, date: "2026-11-12", key: "k" });
} catch (error) {
  if (isBillingScheduleError(error)) reason = error.details.reason;
}
const balance = party.ledger.balance(accountId).balance;
billing.saveLateRule({ name: "Genel", isGeneral: true, ratePct: 300, startsOn: "2026-11-12" });
const change = billing.changePlan({ planId: plan.id, version: plan.version, date: "2026-11-12", reason: "Yeniden", count: 2, firstDue: "2026-12-12" });
const late = () => billing.applyLateCharges({ asOf: "2027-01-11", baseIds: [change.after.lines[0].id] }).map((charge) => charge.amount);
const interest = [late(), late()];
billing.undoPlanChange(change.id);
if (JSON.stringify(interest) !== "[[15],[]]" || party.ledger.balance(accountId).balance !== balance)
  throw new Error("ESM: a plan change and its interest do not come back to where they started");
if (
  JSON.stringify(first) !== JSON.stringify([15484, 30000]) ||
  second !== 0 ||
  JSON.stringify(plan.installments.map((line) => line.amount)) !== JSON.stringify([333, 333, 334]) ||
  balance !== 15484 + 30000 + 1000 + 100 ||
  reason !== "keyConflict" ||
  BILLING_SCHEDULE_MODULE.after[0] !== "party"
)
  throw new Error("ESM: the entries do not work together");
console.log("@handijitcom/domain-billing-schedule and its /sqlite entry: ESM OK");
JS

cat > cjs.cjs <<'JS'
const { DatabaseSync } = require("node:sqlite");

const { migrateDataTables } = require("@handijitcom/data/sqlite");
const { migratePartySchema } = require("@handijitcom/domain-party/sqlite");
const { BillingScheduleError, prorate } = require("@handijitcom/domain-billing-schedule");
const { migrateBillingScheduleSchema, BILLING_SCHEDULE_SCHEMA_VERSION } = require("@handijitcom/domain-billing-schedule/sqlite");

if (new BillingScheduleError("x", "BLOCKED").name !== "BillingScheduleError" || prorate(30000, 15, 30) !== 15000)
  throw new Error("CJS: the pure entry is broken");
const db = new DatabaseSync(":memory:");
migrateDataTables(db);
migratePartySchema(db);
if (migrateBillingScheduleSchema(db).to !== BILLING_SCHEDULE_SCHEMA_VERSION)
  throw new Error("CJS: the sqlite entry is broken");
console.log("@handijitcom/domain-billing-schedule and its /sqlite entry: CJS OK");
JS

node esm.mjs
node cjs.cjs
