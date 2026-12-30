# @handijitcom/domain-billing-schedule

> Formerly `@handijit/domain-billing-schedule` 0.4.5 (unpublished); see [Migrating](#migrating-from-handijitdomain-billing-schedule).

[![npm version](https://img.shields.io/npm/v/@handijitcom/domain-billing-schedule.svg)](https://www.npmjs.com/package/@handijitcom/domain-billing-schedule)
[![license](https://img.shields.io/npm/l/@handijitcom/domain-billing-schedule.svg)](./LICENSE)

The accruals (tahakkuk) of Han Dijit's engines, in plain TypeScript on `@handijitcom/data`'s
contract layer: **periodic charges** with pro-rata first and last periods (a maintenance
contract's monthly fee, dues), **payment plans** with a down payment and equal or hand-set
instalments, their **change** and **postponement**, **late interest** counted by days and the
**early payment discount**, **recurring charges** and **recurring tasks** of the host, **revenue
items**, **attendance lines**, **charges by hand**, their **reversal**, a **period's
cancellation** and the **overdue lines**. Every line is posted once to
[`@handijitcom/domain-party`](https://www.npmjs.com/package/@handijitcom/domain-party)'s ledger
(`source_type = 'billingschedule.accrual'`); payment allocation, statements and aging stay there.

- **Idempotent runs.** Each period, plan line and occurrence has a unique key; a run that finds
  it writes nothing, so a run can be repeated, interrupted, or made after months. A schedule's
  periods cannot change once one is posted; a late day is charged once.
- **Rates are the user's.** The package knows and suggests no late rate, legal or other.
- **Rules from their owners.** Periods from `@handijitcom/recurrence`, holidays and business days
  from `@handijitcom/tr-codes`, days from `@handijitcom/date`, money from `@handijitcom/decimal`
  (rounded once, half away from zero; instalments split with `lastShare`, ORTAK §4).
- **On the data contract (ORTAK §2–§7).** `billingschedule_` tables declared with their class,
  UUIDv7 keys, `version`, ISO 8601 times and soft deletes; the accrual lines are a ledger (a
  correction is a reversal). Two schema steps, the second only
  adding to the first; `BILLING_SCHEDULE_MODULE` for an engine's
  migration chain.
- **Refusals in ORTAK §10's codes** with the refusal in `details.reason`. No encrypted field
  (ORTAK §9).

## Table of contents

- [Requirements](#requirements)
- [Installation](#installation)
- [Quick start](#quick-start)
- [Tables](#tables)
- [API reference](#api-reference)
- [Semantics](#semantics)
- [Errors](#errors)
- [Contributing](#contributing)
- [Releasing](#releasing)
- [Migrating from @handijit/domain-billing-schedule](#migrating-from-handijitdomain-billing-schedule)
- [License](#license)

## Requirements

- Node.js 24 or later (`node:sqlite`); in a program, the data process of Electron.
- Peers: `@handijitcom/data` 2.1 (ids, tables, record store, service bridge),
  `@handijitcom/date` 1.3 (day and month arithmetic, the company's today), `@handijitcom/decimal` 1
  (proration, the instalment split), `@handijitcom/domain-party` 1.2 (the accounts and the
  ledger), `@handijitcom/recurrence` 1 (periods and due dates), `@handijitcom/tr` 1.1 (sort keys)
  and `@handijitcom/tr-codes` 1 (the public-holiday calendar).

## Installation

```sh
npm install @handijitcom/domain-billing-schedule @handijitcom/data @handijitcom/date @handijitcom/decimal @handijitcom/domain-party @handijitcom/recurrence @handijitcom/tr @handijitcom/tr-codes
```

## Quick start

```ts
import { DatabaseSync } from "node:sqlite";

import { createDataContext, migrateDataTables } from "@handijitcom/data/sqlite";
import { asKurus } from "@handijitcom/decimal";
import { BILLING_SCHEDULE_MOVEMENT_KINDS } from "@handijitcom/domain-billing-schedule";
import {
  createBillingScheduleService,
  migrateBillingScheduleSchema,
} from "@handijitcom/domain-billing-schedule/sqlite";
import {
  createPartyStore,
  migratePartySchema,
} from "@handijitcom/domain-party/sqlite";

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
// A maintenance contract's monthly fee from the 16th of September: September is charged 15/30.
billing.saveSchedule({
  accountId,
  sourceType: "contract.contract",
  sourceId: "0193a3c4-7e21-7a3b-9c4d-00000000c001",
  amount: asKurus(300_00),
  rule: { schema: 1, frequency: "monthly", start: "2026-09-01" },
  startsOn: "2026-09-16",
  dueOffsetDays: 10,
});
billing.runSchedules({ upTo: "2026-11-30" }).created.map((line) => line.amount); // [150_00, 300_00, 300_00]
billing.runSchedules({ upTo: "2026-11-30" }).created.length; // 0: each period once
party.ledger.balance(accountId).balance; // 750_00
billing.listOverdue().map((line) => line.dueDate); // ["2026-09-26", "2026-10-11", "2026-11-11"]
```

A plan postponed, late and changed (`asPct2` is `@handijitcom/decimal`'s):

```ts
const plan = billing.createPlan({
  accountId,
  name: "Pano",
  date: "2026-11-12",
  total: asKurus(1_000_00),
  count: 3,
  firstDue: "2026-11-30",
}); // 333,33 · 333,33 · 333,34 on 30 November, 30 December and 30 January
billing.saveLateRule({
  name: "Genel",
  isGeneral: true,
  ratePct: asPct2(3_00), // the user's own rate: 3 % a month, counted by days
  startsOn: "2026-11-12",
});
billing.postponePlan({
  planId: plan.id,
  months: 1,
  from: "2026-12-01",
  reason: "Müşteri istedi",
});
billing
  .applyLateCharges({ asOf: "2026-12-30", baseIds: [plan.installments[0]!.id] })
  .map((charge) => charge.amount); // [10_00]: 30 days on 333,33
billing.applyLateCharges({
  asOf: "2026-12-30",
  baseIds: [plan.installments[0]!.id],
}).length; // 0: each day once
const change = billing.changePlan({
  planId: plan.id,
  version: plan.version,
  date: "2026-12-30",
  reason: "Yeniden yapılandırma",
  count: 6,
  firstDue: "2027-01-31",
});
billing.getPlanStanding(plan.id).open; // 1_000_00 in six lines
billing.undoPlanChange(change.id); // the three lines again
```

## Tables

| Table                            | Class  | What                                                                         |
| -------------------------------- | ------ | ---------------------------------------------------------------------------- |
| `billingschedule_schedule`       | main   | A periodic charge: an amount every period of a rule, from a start to end     |
| `billingschedule_plan`           | main   | A payment plan: a down payment and instalments                               |
| `billingschedule_installment`    | main   | A plan line: due date, amount, the accrual line that posted it               |
| `billingschedule_accrual`        | ledger | An accrual line posted once to the party ledger; `reversed_by` its bond      |
| `billingschedule_recurring`      | main   | A recurring charge: an amount on every occurrence of a rule                  |
| `billingschedule_revenue_item`   | main   | What a charge is for: a code, a name, a VAT rate, a late rule                |
| `billingschedule_late_rule`      | main   | A late and early payment rule: of an account, of an item's lines, or general |
| `billingschedule_charge`         | main   | Late interest charged on a debt up to a day, or a discount given on it       |
| `billingschedule_due_override`   | main   | A postponed due date, one in force per record                                |
| `billingschedule_plan_change`    | main   | A plan change with the plan before and after it                              |
| `billingschedule_recurring_task` | main   | What the host does on every occurrence of a rule                             |
| `billingschedule_recurring_run`  | main   | An occurrence carried out, once per task and planned day                     |

A party account and a ledger movement are `domain-party`'s (`party_account`, `party_movement`)
by foreign key; the record a charge is for (`contract.contract`, `safekeeping.item`) is
polymorphic (`source_type` + `source_id`).

## API reference

### Pure (`@handijitcom/domain-billing-schedule`)

- Lists: `PLAN_KINDS`, `PLAN_METHODS`, `ACCRUE_MODES`, `DIRECTIONS`, `BUSINESS_DAY_RULES`,
  `PRORATIONS`, `RUN_STATUSES`, `LATE_BASES`, `ATTENDANCE_KINDS`, `BILLING_SCHEDULE_MOVEMENT_KINDS`, `ACCRUAL_SOURCE_TYPE`,
  `BILLING_SCHEDULE_RECORD_TYPES`, `MAX_DAYS`, `MAX_INSTALLMENTS`, `MAX_RATE_PCT`.
- Arithmetic: `prorate`, `daysIn`, `coveredDays`, `periodsBetween`, `isPeriodRule`, `lineDates`,
  `monthlyRule`, `planLines`, `rollDue`, `inHolidayCalendar`, `LAST_DAY`, `lateCharge`,
  `earlyDiscount`, `paidEarlyDiscount`, `lastEarlyDay`, `spreadPayments`, `sameOccurrences`,
  `resumeDay`.
- Checks: `validateScheduleInput`, `validatePlanInput`, `validatePlanSource`, `validateAccrualInput`,
  `validateRecurringInput`, `validateCancelPeriodInput`, `validateRevenueItemInput`,
  `validateLateRuleInput`, `validatePostponeInput`, `validatePostponePlanInput`,
  `validatePlanChangeInput`, `validateRecurringTaskInput`, `validateAttendanceLineInput` (field → Turkish sentence).
- Texts and errors: `BILLING_SCHEDULE_TEXTS`, `mergeBillingScheduleTexts`, `fillText`,
  `BillingScheduleError`, `billingScheduleError`, `isBillingScheduleError`,
  `reviveBillingScheduleError`, `BILLING_SCHEDULE_REFUSAL_CODES`, `hasErrors`, `toFieldIssues`,
  `fieldErrorsOf`.
- Bridge: `BILLING_SCHEDULE_API_METHODS`, `BILLING_SCHEDULE_WRITE_METHODS`,
  `BILLING_SCHEDULE_ERROR_REVIVERS`, `createBillingScheduleClient`,
  `createBillingScheduleDispatcher`, `asBillingScheduleClient`.

### SQLite (`@handijitcom/domain-billing-schedule/sqlite`)

- `migrateBillingScheduleSchema(db, { transaction? })`, `billingScheduleSchemaVersion(db)`,
  `BILLING_SCHEDULE_SCHEMA_SQL`, `BILLING_SCHEDULE_SCHEMA_STEPS`,
  `BILLING_SCHEDULE_SCHEMA_VERSION`, `BILLING_SCHEDULE_TABLES`, `BILLING_SCHEDULE_MODULE`
  (`{ name: "billingschedule", layer: "domain", tables, steps, after: ["party"] }`).
- `createBillingScheduleService(data, { ledger, planDebts?, recurringHandlers?, timeZone?, texts?,
onEvent? })`. `ledger` is `createPartyStore`'s `ledger`: late interest, discounts and plan
  changes read its `allocations` and `movements`, a postponement sets its `setDue`.
  - Schedules: `getSchedule`, `listSchedules`, `saveSchedule`, `removeSchedule`,
    `previewSchedules`, `runSchedules`.
  - Plans: `getPlan`, `listPlans`, `previewPlan`, `createPlan`, `cancelPlan`,
    `movePlanSource`, `runPlans`,
    `getPlanStanding`, `listDueInstallments`.
  - Plan changes: `previewPlanChange`, `changePlan`, `undoPlanChange`, `listPlanChanges`.
  - Postponements: `postpone`, `postponePlan`, `undoPostponement`, `listPostponements`.
  - Revenue items and late rules: `getRevenueItem`, `listRevenueItems`, `saveRevenueItem`,
    `removeRevenueItem`, `getLateRule`, `listLateRules`, `lateRuleFor`, `saveLateRule`,
    `removeLateRule`.
  - Late interest and discounts: `previewLateCharges`, `applyLateCharges`,
    `previewEarlyDiscounts`, `applyEarlyDiscount`, `listCharges`, `reverseCharges`.
  - Attendance: `setAttendanceLine`.
  - Recurring charges: `getRecurring`, `listRecurring`, `saveRecurring`, `removeRecurring`,
    `runRecurring`.
  - Recurring tasks: `getRecurringTask`, `listRecurringTasks`, `saveRecurringTask`,
    `removeRecurringTask`, `runRecurringTasks`, `listRecurringRuns`, `undoRecurringRun`.
  - Lines: `getAccrual`, `listAccruals`, `listOverdue`, `accrue`, `reverseAccrual`,
    `cancelPeriod`.
  - `movePartyAccount(fromId, toId, reason?)`: only in the data process, for `createPartyStore`'s
    `onAccountMerge`; moves this module's records of a merged account.
  - `onEvent` hears `accrual.posted`, `accrual.reversed`, `plan.created`, `plan.cancelled`,
    `plan.updated`, `plan.changed`, `charge.applied`, `charge.reversed`, `due.postponed`,
    `due.restored` and `recurring.ran` in the write's transaction; a throw undoes the write.

## Semantics

- **Periods:** a schedule's rule (no time, exceptions or holiday handling) gives each period's
  start; a period ends the day before the next start. A period the service covers in part is
  charged by its days (`daily`, rounded once) or whole (`none`). A period's line is dated on the
  later of the period's and the service's start; its due date is that plus `dueOffsetDays`,
  moved off a holiday as `businessDay` says. Key: `schedule:<id>:<occurrence>`.
- **Plans:** `equal` splits the total less the down payment into `count` parts, the kuruş
  difference on the last; due dates from `firstDue` (monthly), a rule or `dates`. `manual` takes
  the lines as given (with the down payment they add up to the total). `on_create` posts every
  line on the plan's day, `on_due` each on the day it is expected (`runPlans`), `none` keeps the
  dates only. A line of nothing is cancelled, never posted. Key: `installment:<line>`.
- **Recurring charges:** each occurrence from the day after the latest one charged is charged
  once on its day; a reversed occurrence is never charged again. A rule changed after a charge
  goes on from the old rule's next period (`resumeOn`), so no period is charged twice. Key:
  `recurring:<id>:<occurrence>`.
- **Recurring tasks:** each occurrence not carried out yet, the missed ones too, is handed to
  `recurringHandlers[kind]` in the run's transaction, once; a kind without a handler waits.
  `undoRecurringRun` lets the next run carry it out again.
- **Late interest:** open amount × the day's rate × days ÷ 30 (`monthly30`) or 365 / 360, on the
  debt alone (never on interest), from the day it is expected on; nothing within `graceDays`.
  That day is the one the party ledger was told last (`setDue`), else the postponement's, else
  the due date; a debt due in parts is late part by part, a payment closing the earliest first.
  The rule is the account's, else the revenue item's, else the general one, and reaches back no
  further than its `startsOn`. A run charges the whole less what was charged before, so any run
  repeated charges nothing. `waive` forgives a charge for good; a reversed one is charged again.
  `scope: "account"` counts the account's other debts (its invoices); `document` only records
  the charge that a document of the host posts. Run it before changing a rule or a plan.
- **Early payment discount:** a payment matched to a debt at least `earlyMinDays` before it is due
  earns its share of `earlyPct`; what `previewEarlyDiscounts` asks for closes the debt to the
  kuruş. When the payment is taken back, `reverseCharges({ paymentId, date })` takes its discount
  back, on `date` when the payment's month is closed by then.
- **What a debt is known by:** `baseType` and `baseId` are its source (an accrual or plan line, an
  invoice, `party.account` for a devir); a movement without a source, and one a merge of two
  accounts brought beside another of its source, is `party.movement` and its own id. A host that
  postpones such a debt or reads `billingschedule_due_override` by movement uses the same rule
  (`party_movement.part_id` marks it).
- **Postponement:** the record keeps its due date; `effectiveDueDate` is the day it is expected on.
  Only to a later day, only while something is open; undone, the day before it is back.
- **Plan change:** a paid line stays, and so does an open one asked for again with the day it is expected
  on and its open amount: neither is written. Any other part-paid line stays by what was paid, the rest
  plus `difference` goes to new lines. One on the day of a line it replaces is as old as that line (its
  debt counts from the same day), with its number when nothing of it was paid. A posted line changes by a reversal and a new posting on the
  change's day (never before the line's own), its payments matched again: the days before the change
  stay as they were, a locked period among them. The latest change is undone while its new lines are
  unpaid. Post the document of a financing charge after the change, and take it back after the
  change is undone.
- **A plan that posts nothing** (`none`) lays out a debt the host posted: `planDebts(plan)` names
  its movements (the whole debt, the down payment in it), and what is paid of them is shared over
  the lines, the earliest expected first.
- **Attendance lines:** `units × unitAmount` for one record, month and revenue item; set again
  they are replaced, 0 takes them back (on `reversedOn`, default the replaced line's own day). A refund is at most the record's charges of that month
  (of all its lines when none names a month) less its other refunds.
- **By hand:** `accrue` takes a key, or makes `source:<type>:<id>:<period>` from a source and a
  period (with the revenue item's id after it when one is given); the same charge again returns the line, another one under the key is refused.
- **Corrections:** `reverseAccrual` posts the opposite movement (a plan line waits again) and takes
  back the interest and discounts of the line, on the day given: what was owed on the days before
  stays as it was. Without a day they are taken back today: a statement up to a day already past stays as it was read.
  `runSchedules` and `runPlans` write a line taken back again on `postedOn` (its period, due date and
  age stay; a line written for the first time stays on its own day);
  `cancelPeriod` reverses a period's lines nothing was paid of (a later run charges them anew);
  `cancelPlan` reverses a plan's posted lines and cancels the rest while nothing of it is paid.
- **Another document:** `movePlanSource` takes a plan and all its lines, paid or not, to the document
  that replaced its own (an invoice cancelled and issued anew); the account does not change.
- **Overdue:** `listOverdue` lists the live lines expected before the day (default the
  company's today) that the ledger still has open, with the days past due.

## Errors

Every refusal is a `BillingScheduleError` (`@handijitcom/data`'s `ServiceError`) with a Turkish
sentence, an ORTAK §10 code and `details.reason`:

| Code           | Reasons                                                                                                                                                                                                                                                                |
| -------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `INVALID`      | `invalid` (`fields` lists each field), `rateRequired`, `outsideHolidayCalendar`                                                                                                                                                                                        |
| `NOT_FOUND`    | `notFound`, `accountNotFound`                                                                                                                                                                                                                                          |
| `CONFLICT`     | `keyConflict`, `ruleExists`                                                                                                                                                                                                                                            |
| `WRONG_STATUS` | `planNotActive`, `alreadyReversed`, `notReversible`, `notLatestChange`, `changeUndone`, `planMoved`                                                                                                                                                                    |
| `BLOCKED`      | `scheduleCharged`, `planPaid`, `planWithoutSource`, `itemInUse`, `ruleInUse`, `ruleCharged`, `alreadyPaid`, `nothingToPostpone`, `nothingToChange`, `planWouldBeEmpty`, `changePaid`, `chargePaid`, `noLateRule`, `notEarly`, `nothingToDiscount`, `refundAboveCharge` |

A stale `version` is `@handijitcom/data`'s `VERSION_CONFLICT`.

## Contributing

```sh
npm ci
npm run verify   # lint, architecture, typecheck, tests (100 %), build, build checks, size, publint, attw, smoke
```

## Releasing

A push to `master` with a version not yet on npm publishes it with provenance, tags it and
creates the GitHub Release from this package's `CHANGELOG.md`.

## Migrating from @handijit/domain-billing-schedule

- Names: `TahakkukError` → `BillingScheduleError`, `createTahakkukService` →
  `createBillingScheduleService` (its `cari` option is now the required `ledger`), `tahakkuk_`
  tables → `billingschedule_`, `cari_movement_id` → `party_movement_id`, the source type
  `tahakkuk.accrual` → `billingschedule.accrual`, `TAHAKKUK_CARI_KINDS` →
  `BILLING_SCHEDULE_MOVEMENT_KINDS` (`accrual`, `installment`).
- Refusal codes are ORTAK §10's; the old code is `details.reason` in camelCase.
- A change names its `version` (`INVALID` without it).
- A recurring charge is an accrual only; its lines carry `recurringId` instead of a source and
  `runRecurring` returns `{ created, skipped }`. The host's handlers are for recurring tasks.
- Not here: loans (annuity, equal principal), rent, leasing, card and tax instalments, the
  season's end, milestone lines, documents bound to plan lines, one line per household
  (`perAccount`) and `program-tools`' contract gate.

## License

[MIT](./LICENSE)
