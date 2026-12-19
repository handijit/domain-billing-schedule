# Changelog

All notable changes to this package are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the package follows
[Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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
