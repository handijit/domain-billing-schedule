# @handijitcom/domain-billing-schedule

> Formerly `@handijit/domain-billing-schedule` 0.4.5 (unpublished); see [Migrating](#migrating-from-handijitdomain-billing-schedule).

[![npm version](https://img.shields.io/npm/v/@handijitcom/domain-billing-schedule.svg)](https://www.npmjs.com/package/@handijitcom/domain-billing-schedule)
[![license](https://img.shields.io/npm/l/@handijitcom/domain-billing-schedule.svg)](./LICENSE)

The accruals (tahakkuk) of the Han Dijit service engine's `contract` module, in plain TypeScript
on `@handijitcom/data`'s contract layer: **periodic charges** with pro-rata first and last
periods (a maintenance contract's monthly fee, a safekeeping fee), **payment plans** with a down
payment and equal or hand-set instalments, **recurring charges**, **charges by hand**, their
**reversal**, a **period's cancellation** and the **overdue lines**. Every line is posted once to
[`@handijitcom/domain-party`](https://www.npmjs.com/package/@handijitcom/domain-party)'s ledger
(`source_type = 'billingschedule.accrual'`); payment allocation, statements and aging stay there.

- **Idempotent runs.** Each period, plan line and occurrence has a unique key; a run that finds
  it writes nothing, so a run can be repeated or interrupted. A schedule's periods cannot change
  once one is posted.
- **Rules from their owners.** Periods from `@handijitcom/recurrence`, holidays and business days
  from `@handijitcom/tr-codes`, days from `@handijitcom/date`, money from `@handijitcom/decimal`
  (rounded once, half away from zero; instalments split with `lastShare`, ORTAK §4).
- **On the data contract (ORTAK §2–§7).** `billingschedule_` tables declared with their class,
  UUIDv7 keys, `version`, ISO 8601 times and soft deletes; the accrual lines are a ledger (a
  correction is a reversal). One schema step; `BILLING_SCHEDULE_MODULE` for an engine's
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
  `@handijitcom/date` 1 (day arithmetic, the company's today), `@handijitcom/decimal` 1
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

## Tables

| Table                         | Class  | What                                                                     |
| ----------------------------- | ------ | ------------------------------------------------------------------------ |
| `billingschedule_schedule`    | main   | A periodic charge: an amount every period of a rule, from a start to end |
| `billingschedule_plan`        | main   | A payment plan: a down payment and instalments                           |
| `billingschedule_installment` | main   | A plan line: due date, amount, the accrual line that posted it           |
| `billingschedule_accrual`     | ledger | An accrual line posted once to the party ledger; `reversed_by` its bond  |
| `billingschedule_recurring`   | main   | A recurring charge: an amount on every occurrence of a rule              |

A party account and a ledger movement are `domain-party`'s (`party_account`, `party_movement`)
by foreign key; the record a charge is for (`contract.contract`, `safekeeping.item`) is
polymorphic (`source_type` + `source_id`).

## API reference

### Pure (`@handijitcom/domain-billing-schedule`)

- Lists: `PLAN_KINDS`, `PLAN_METHODS`, `ACCRUE_MODES`, `DIRECTIONS`, `BUSINESS_DAY_RULES`,
  `PRORATIONS`, `RUN_STATUSES`, `BILLING_SCHEDULE_MOVEMENT_KINDS`, `ACCRUAL_SOURCE_TYPE`,
  `BILLING_SCHEDULE_RECORD_TYPES`, `MAX_DAYS`, `MAX_INSTALLMENTS`.
- Arithmetic: `prorate`, `daysIn`, `coveredDays`, `periodsBetween`, `isPeriodRule`, `lineDates`,
  `monthlyRule`, `planLines`, `rollDue`, `inHolidayCalendar`, `LAST_DAY`.
- Checks: `validateScheduleInput`, `validatePlanInput`, `validateAccrualInput`,
  `validateRecurringInput`, `validateCancelPeriodInput` (field → Turkish sentence).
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
- `createBillingScheduleService(data, { ledger, timeZone?, texts?, onEvent? })`:
  - Schedules: `getSchedule`, `listSchedules`, `saveSchedule`, `removeSchedule`,
    `previewSchedules`, `runSchedules`.
  - Plans: `getPlan`, `listPlans`, `previewPlan`, `createPlan`, `cancelPlan`, `runPlans`.
  - Recurring charges: `getRecurring`, `listRecurring`, `saveRecurring`, `removeRecurring`,
    `runRecurring`.
  - Lines: `getAccrual`, `listAccruals`, `listOverdue`, `accrue`, `reverseAccrual`,
    `cancelPeriod`.
  - `onEvent` hears `accrual.posted`, `accrual.reversed`, `plan.created`, `plan.cancelled` and
    `plan.updated` in the write's transaction; a throw undoes the write.

## Semantics

- **Periods:** a schedule's rule (no time, exceptions or holiday handling) gives each period's
  start; a period ends the day before the next start. A period the service covers in part is
  charged by its days (`daily`, rounded once) or whole (`none`). A period's line is dated on the
  later of the period's and the service's start; its due date is that plus `dueOffsetDays`,
  moved off a holiday as `businessDay` says. Key: `schedule:<id>:<occurrence>`.
- **Plans:** `equal` splits the total less the down payment into `count` parts, the kuruş
  difference on the last; due dates from `firstDue` (monthly), a rule or `dates`. `manual` takes
  the lines as given (with the down payment they add up to the total). `on_create` posts every
  line on the plan's day, `on_due` each on its due date (`runPlans`), `none` keeps the dates
  only. A line of nothing is cancelled, never posted. Key: `installment:<line>`.
- **Recurring charges:** each occurrence from the day after the latest one charged is charged
  once on its day; a reversed occurrence is never charged again. Key:
  `recurring:<id>:<occurrence>`.
- **By hand:** `accrue` takes a key, or makes `source:<type>:<id>:<period>` from a source and a
  period; the same charge again returns the line, another one under the key is refused.
- **Corrections:** `reverseAccrual` posts the opposite movement (a plan line waits again);
  `cancelPeriod` reverses a period's lines nothing was paid of (a later run charges them anew);
  `cancelPlan` reverses a plan's posted lines and cancels the rest while nothing of it is paid.
- **Overdue:** `listOverdue` lists the live lines due before the day (default the company's
  today) that the ledger still has open, with the days past due.

## Errors

Every refusal is a `BillingScheduleError` (`@handijitcom/data`'s `ServiceError`) with a Turkish
sentence, an ORTAK §10 code and `details.reason`:

| Code           | Reasons                                                                         |
| -------------- | ------------------------------------------------------------------------------- |
| `INVALID`      | `invalid` (`fields` lists each field), `rateRequired`, `outsideHolidayCalendar` |
| `NOT_FOUND`    | `notFound`, `accountNotFound`                                                   |
| `CONFLICT`     | `keyConflict`                                                                   |
| `WRONG_STATUS` | `planNotActive`, `alreadyReversed`, `notReversible`                             |
| `BLOCKED`      | `scheduleCharged`, `planPaid`                                                   |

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
- A recurring charge is an accrual only (`kind`, `template`, `class` and the host's handlers are
  gone); its lines carry `recurringId` instead of a source. `runRecurring` returns
  `{ created, skipped }`.
- Removed (outside the service engine's scope): revenue items, late rules and late interest, loans
  (annuity, equal principal), rent, leasing, card and tax instalments, the season's end and its
  financing charge (vade farkı), milestone lines, plan changes (postponement, restructuring,
  early close, termination, refund settlement), due shifting and due overrides, documents bound
  to plan lines, one line per household (`perAccount`), planned payments and occurrence amount
  overrides, and `program-tools`' contract gate.

## License

[MIT](./LICENSE)
