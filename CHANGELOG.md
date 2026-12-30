# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the package follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

## [1.8.1] - 2026-12-30

### Fixed

- Late interest and the early discount count from the payment day the party ledger was told last (`setDue`), then from
  the postponement, then from the due date. A day set on the ledger alone was not heard, and interest ran from the
  first day. Interest of a debt due in parts runs on what is open of each part from the part's own day; its line in
  `previewLateCharges` is of the oldest part charged, `open` of every part that is past its day. Its early discount
  counts from the postponement or the due date as before. Charges already posted stay as they are.

### Changed

- The size budget of `/sqlite` is 34.3 kB; it measures 33.94 kB with the ledger's payment day and the interest of a debt
  due in parts.

## [1.8.0] - 2026-12-28

### Added

- `cancelPeriod` takes `date`, the day its lines are taken back on.

### Fixed

- `cancelPlan`, `reverseAccrual`, `reverseCharges` and `cancelPeriod` called without a day write their reversals today, never
  before a line's own day. They were written on each line's own day, so the balance a past statement carried over changed.
  The attendance charge that replaces another one still takes the old one back on its own day, as the new one stands in
  the same month.

## [1.7.0] - 2026-12-28

### Changed

- `changePlan` writes only what changes. An open line asked for with the day it is expected on and its open amount stays
  the same record: its id, number, debt, payment day and lateness. `previewPlanChange` lists it under `kept`, not
  `lines`. A line of another amount on that day takes the number of the line it replaces, and its debt counts from that
  line's day, so it stays late.
- `undoPlanChange` leaves those lines alone too, also when they were paid or posted since; a line it brings back is as
  old as it was. Two changes one after the other can be taken back one by one.

## [1.6.0] - 2026-12-25

### Added

- `postedOn` of `runSchedules`, `previewSchedules` and `runPlans`: the day a line written before under the same key and
  taken back since is written on again, so that a month already reported keeps its debt. Its period, its due date and
  the debt's age stay, a day before the line's own counts as the line's, and a line written for the first time stays on
  its own day. Without it nothing changes.

### Changed

- Needs `@handijitcom/domain-party` 1.23.0 (`countsFrom` of `ledger.post`).

## [1.5.1] - 2026-12-25

### Fixed

- An accrual is found by its key's index and a plan's instalments by theirs; each accrual written read
  every one before it.

## [1.5.0] - 2026-12-25

### Added

- `reverseAccrual(id, reason, date)` and `setAttendanceLine({ …, reversedOn })`: the day a line and the late interest
  and discounts on it are taken back on, so that a month already reported keeps its debt. A day before a line's own
  counts as the line's; without one they stay on the lines' own days, as before.

## [1.4.0] - 2026-12-24

### Added

- `reverseCharges({ …, date })`: the day the reversals are written on, for a payment taken back after its month was
  closed. A day before a line's own counts as the line's; without one they stay on the lines' own days, as before.

### Changed

- Requires @handijitcom/domain-party ^1.20.0, whose merge of two accounts leaves two debts of one source side by side.

### Fixed

- Two debts of one source on one account (the devir of each merged card) are known apart: the one the merge brought
  over has the base `party.movement` and its movement's id in the previews, the charges and the postponements, any other
  debt its source as before. Late interest runs on each, a postponement stays with its own debt and one payment earns
  the early discount of both. `movePartyAccount` gives the charges and the postponement written under the source before
  the merge to their own movement and journals it, so that domain-party's `unmerge` puts them back. A devir set anew in
  place of the two counts the interest charged on both, after a further merge too, and one
  taken back leaves its interest and its postponement to no other debt, also when a merge taken back is
  made the other way round.
- `cancelPlan(…, date)` and `undoPlanChange` take the late interest and the discounts of the lines back on the day
  they take the lines themselves back, not on the charges' own days.

## [1.3.0] - 2026-12-24

### Added

- `movePlanSource(id, version, { sourceType, sourceId, name? })`: a plan and every accrual line of it, the reversed
  ones and the late interest and discounts of its lines included, name another document, for an invoice that was
  cancelled and issued anew. The ledger, the due dates, what is paid, the postponements and the plan's changes stay
  as they are, and data's undo takes it back. A cancelled plan is refused, and one that names no document
  (`planWithoutSource`).

## [1.2.1] - 2026-12-24

### Changed

- Requires @handijitcom/domain-party ^1.19.0, whose reversal passes what had paid a line on to the account's next
  debt. A line posted again with another amount (`changePlan`, `undoPlanChange`) asks it not to: the line's own
  payments are matched to it again, as before. domain-party 1.19.0 needs this version beside it.

## [1.2.0] - 2026-12-22

### Added

- `cancelPlan(id, version, reason, date)`: the day a plan's lines are taken back on.

### Fixed

- A plan change (`changePlan`, `undoPlanChange`) is written on its own day. It took the posted lines
  back on the day they were posted, so a plan whose month was locked could not be changed, and what
  the account owed on a day before the change read differently after it.

## [1.1.0] - 2026-12-22

### Added

- **Late interest** (`saveLateRule`, `previewLateCharges`, `applyLateCharges`): simple, by days, on a
  monthly (30) or yearly (365, 360) basis, with dated rates and grace days; a rule of an account,
  of a revenue item or general. Each day of a debt is charged once, whatever is run again.
- **The early payment discount** (`previewEarlyDiscounts`, `applyEarlyDiscount`) and taking either
  back (`reverseCharges`, with `waive` for forgiven interest).
- **Plan changes** (`previewPlanChange`, `changePlan`, `undoPlanChange`, `listPlanChanges`) and what
  is paid of a plan line by line (`getPlanStanding`, `listDueInstallments`), also for a plan that
  posts nothing (the `planDebts` option).
- **Postponements** (`postpone`, `postponePlan`, `undoPostponement`, `listPostponements`) of a plan
  line, an accrual line or another package's record; `effectiveDueDate` on lines and instalments.
- **Recurring tasks** (`saveRecurringTask`, `runRecurringTasks`, `undoRecurringRun`): the host's
  work on each occurrence (the `recurringHandlers` option), once each.
- **Revenue items** (`saveRevenueItem` …) and `revenueItemId` on schedules, plans and lines.
- **Attendance lines** (`setAttendanceLine`): a month's refund or charge by days, the refund limited
  to what was charged.
- `movePartyAccount` for `domain-party`'s `onAccountMerge`.
- Schema step 2: seven new tables and empty columns on the first ones; a file's rows stay as they
  are.

### Changed

- The peer `@handijitcom/date` is `^1.3.0`.
- `reverseAccrual`, `cancelPeriod` and `cancelPlan` take back the late interest and discounts of the
  lines they reverse; `cancelPeriod` skips and `cancelPlan` refuses a line whose interest is paid.

### Fixed

- A recurring charge whose rule changes in the middle of a period no longer charges that period a
  second time: it goes on from the old rule's next period (`resumeOn`).
- The refusal of plan lines that do not add up shows the total in lira, not in kuruş; `keyConflict`
  names the period instead of the technical key; `outsideHolidayCalendar` shows the day as
  GG.AA.YYYY.

## [1.0.1] - 2026-12-19

### Changed

- `createBillingScheduleDispatcher`'s doc names the license (revoked, expired or released), not a
  trial or a subscription (D43).

## [1.0.0] - 2026-12-14

First release under the `@handijitcom` scope: previously `@handijit/domain-billing-schedule`
0.4.5 (formerly `@handijit/domain-tahakkuk`), unpublished and used by no program, rebuilt for the
service engine's `contract` module (wave 2): contract and safekeeping accruals. The archive build
(on its own data, decimal, tr, tr-codes, recurrence and cari store) and this one were run side by
side on 7,000 random calls of the kept pure functions and checks and 40 random SQLite worlds
(5,847 compared steps, 3,554 lines written); with the names below mapped they differ only in the
deliberate changes listed here, and every account's ledger balance is the same to the kuruş.

### Changed

- **Renamed** to `@handijitcom/domain-billing-schedule` on `@handijitcom/data` 2.1, `date` 1,
  `decimal` 1, `domain-party` 1.2, `recurrence` 1, `tr` 1.1 and `tr-codes` 1; `TahakkukError` is
  `BillingScheduleError`, `createTahakkukService` is `createBillingScheduleService`, the tables
  are `billingschedule_`, the source type of a ledger movement is `billingschedule.accrual`.
- The party ledger (`ledger`, `domain-party`'s `LedgerService`) is a required option; a line's
  movement is `partyMovementId` (`party_movement_id`).
- Refusals use ORTAK §10's codes with `details.reason` (`BILLING_SCHEDULE_REFUSAL_CODES`).
- A change of a schedule or a recurring charge names its `version` (`INVALID` without it).
- A charge by hand's default key is `source:<type>:<id>:<period>` (no revenue item).
- A recurring charge is an accrual only; its lines carry `recurringId` (a foreign key) instead
  of a source, and `runRecurring` returns `{ created, skipped }`.
- One schema step (`BILLING_SCHEDULE_SCHEMA_SQL`, `BILLING_SCHEDULE_MODULE`, after `party`).
- A recurring charge's list is in Turkish order (`name_sort`, `sortKeyTr`).

### Added

- `listOverdue`: the live lines due before a day (default the company's today) that the ledger
  still has open, with the days past due (the engine's `contract.overdue.list`).
- `cancelPlan`: a plan nothing was paid of is cancelled whole, its posted lines reversed
  (`planPaid` otherwise); it replaces the plan changes for a plan made by mistake.

### Removed

Service engine Ek A and FAZ5 R2: revenue items, late rules and late interest, loans (annuity,
equal principal), rent, leasing, card and tax instalments, the season's end and its financing
charge (vade farkı), milestone lines, plan changes (postponement, restructuring, early close,
termination, refund settlement) and their table, due shifting and due overrides, documents bound
to plan lines, one line per household (`perAccount`), planned payments, the host's recurring
kinds and occurrence amount overrides (and the recurring run tables), and `program-tools`'
contract gate (D10).
