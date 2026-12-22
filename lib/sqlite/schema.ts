import {
  COMMON_COLUMNS_SQL,
  migrateModule,
  moduleSchemaVersion,
  SEARCH_COLUMN_SQL,
} from "@handijitcom/data/sqlite";
import type {
  ModuleStep,
  SqlConnection,
  Transaction,
} from "@handijitcom/data/sqlite";

import { BILLING_SCHEDULE_TABLES } from "./tables";

const DATE_CHECK = (column: string): string =>
  `CHECK (${column} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]')`;
const CURRENCY_CHECK = "CHECK (length(currency) BETWEEN 3 AND 8)";
const BUSINESS_DAY = "CHECK (business_day IN ('none', 'forward', 'backward'))";
const RUN_STATUS = "CHECK (status IN ('active', 'paused', 'ended'))";

/**
 * The first version of the module's tables (declared in `BILLING_SCHEDULE_TABLES`).
 *
 * - The main tables (`billingschedule_schedule`, `billingschedule_plan`,
 *   `billingschedule_installment`, `billingschedule_recurring`) carry the common columns: a
 *   UUIDv7 `id`, `version`, ISO 8601 `created_at` and `updated_at`, and `deleted_at`.
 * - The ledger `billingschedule_accrual` is only ever added to; its bond column is `reversed_by`.
 *   Its `accrual_key` is unique among the lines that are neither reversed nor reversals, so
 *   generating a period again writes nothing and a cancelled period can be charged anew; it is a
 *   declared business key, so two files that charged the same period offline meet as a recorded
 *   conflict, never as a failed constraint.
 * - A party account and a ledger movement are `@handijitcom/domain-party`'s (`party_account`,
 *   `party_movement`) by foreign key: migrate `domain-party` first. What a line leaves open is
 *   the party ledger's; nothing here is derived. The record a charge is for is polymorphic
 *   (`source_type` + `source_id`).
 * - A recurring charge's name has its Turkish sort key beside it (`name_sort`, `sortKeyTr`).
 * - Money is an integer in the account's currency's minor unit with its `currency` beside it,
 *   a rate `Rate6` and its lira value `amount_base` (ORTAK §4).
 */
const BILLING_SCHEDULE_SCHEMA_SQL = `
CREATE TABLE billingschedule_schedule (
  ${COMMON_COLUMNS_SQL},
  account_id TEXT NOT NULL REFERENCES party_account (id),
  source_type TEXT,
  source_id TEXT,
  amount INTEGER NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL ${CURRENCY_CHECK},
  rule TEXT NOT NULL CHECK (json_valid(rule)),
  starts_on TEXT NOT NULL ${DATE_CHECK("starts_on")},
  ends_on TEXT ${DATE_CHECK("ends_on")},
  proration TEXT NOT NULL CHECK (proration IN ('none', 'daily')),
  due_offset_days INTEGER NOT NULL DEFAULT 0 CHECK (due_offset_days BETWEEN 0 AND 3650),
  business_day TEXT NOT NULL ${BUSINESS_DAY},
  status TEXT NOT NULL ${RUN_STATUS},
  description TEXT,
  CHECK ((source_type IS NULL) = (source_id IS NULL)),
  CHECK (ends_on IS NULL OR ends_on >= starts_on)
);
CREATE INDEX billingschedule_schedule_account_idx ON billingschedule_schedule (account_id)
  WHERE deleted_at IS NULL;
CREATE INDEX billingschedule_schedule_source_idx
  ON billingschedule_schedule (source_type, source_id) WHERE source_type IS NOT NULL;

CREATE TABLE billingschedule_plan (
  ${COMMON_COLUMNS_SQL},
  account_id TEXT NOT NULL REFERENCES party_account (id),
  kind TEXT NOT NULL CHECK (kind IN ('installment', 'contract', 'other')),
  direction TEXT NOT NULL CHECK (direction IN ('receivable', 'payable')),
  source_type TEXT,
  source_id TEXT,
  name TEXT NOT NULL,
  date TEXT NOT NULL ${DATE_CHECK("date")},
  currency TEXT NOT NULL ${CURRENCY_CHECK},
  total INTEGER NOT NULL CHECK (total > 0),
  down_payment INTEGER NOT NULL DEFAULT 0 CHECK (down_payment >= 0),
  count INTEGER NOT NULL CHECK (count >= 0),
  method TEXT NOT NULL CHECK (method IN ('equal', 'manual')),
  accrue TEXT NOT NULL CHECK (accrue IN ('on_create', 'on_due', 'none')),
  business_day TEXT NOT NULL ${BUSINESS_DAY},
  status TEXT NOT NULL CHECK (status IN ('active', 'cancelled')),
  note TEXT,
  ${SEARCH_COLUMN_SQL},
  CHECK ((source_type IS NULL) = (source_id IS NULL))
);
CREATE INDEX billingschedule_plan_account_idx ON billingschedule_plan (account_id)
  WHERE deleted_at IS NULL;
CREATE INDEX billingschedule_plan_source_idx ON billingschedule_plan (source_type, source_id)
  WHERE source_type IS NOT NULL;

CREATE TABLE billingschedule_recurring (
  ${COMMON_COLUMNS_SQL},
  name TEXT NOT NULL,
  name_sort TEXT NOT NULL,
  rule TEXT NOT NULL CHECK (json_valid(rule)),
  account_id TEXT NOT NULL REFERENCES party_account (id),
  amount INTEGER NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL ${CURRENCY_CHECK},
  status TEXT NOT NULL ${RUN_STATUS},
  note TEXT,
  ${SEARCH_COLUMN_SQL}
);
CREATE INDEX billingschedule_recurring_account_idx ON billingschedule_recurring (account_id)
  WHERE deleted_at IS NULL;
CREATE INDEX billingschedule_recurring_name_idx ON billingschedule_recurring (name_sort, id)
  WHERE deleted_at IS NULL;

CREATE TABLE billingschedule_installment (
  ${COMMON_COLUMNS_SQL},
  plan_id TEXT NOT NULL REFERENCES billingschedule_plan (id),
  seq INTEGER NOT NULL CHECK (seq >= 0),
  kind TEXT NOT NULL CHECK (kind IN ('down_payment', 'installment')),
  due_date TEXT NOT NULL ${DATE_CHECK("due_date")},
  amount INTEGER NOT NULL CHECK (amount >= 0),
  status TEXT NOT NULL CHECK (status IN ('planned', 'accrued', 'cancelled')),
  accrual_id TEXT REFERENCES billingschedule_accrual (id)
);
CREATE UNIQUE INDEX billingschedule_installment_seq_idx
  ON billingschedule_installment (plan_id, seq) WHERE deleted_at IS NULL;
CREATE INDEX billingschedule_installment_due_idx ON billingschedule_installment (due_date)
  WHERE status = 'planned';

CREATE TABLE billingschedule_accrual (
  ${COMMON_COLUMNS_SQL},
  account_id TEXT NOT NULL REFERENCES party_account (id),
  kind TEXT NOT NULL
    CHECK (kind IN ('periodic', 'installment', 'manual', 'recurring', 'reversal')),
  side TEXT NOT NULL CHECK (side IN ('debit', 'credit')),
  accrual_key TEXT,
  schedule_id TEXT REFERENCES billingschedule_schedule (id),
  plan_id TEXT REFERENCES billingschedule_plan (id),
  installment_id TEXT REFERENCES billingschedule_installment (id),
  recurring_id TEXT REFERENCES billingschedule_recurring (id),
  source_type TEXT,
  source_id TEXT,
  period TEXT,
  period_start TEXT,
  period_end TEXT,
  used_days INTEGER CHECK (used_days IS NULL OR used_days >= 0),
  period_days INTEGER CHECK (period_days IS NULL OR period_days >= 1),
  date TEXT NOT NULL ${DATE_CHECK("date")},
  due_date TEXT NOT NULL ${DATE_CHECK("due_date")},
  amount INTEGER NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL ${CURRENCY_CHECK},
  rate INTEGER NOT NULL CHECK (rate > 0),
  rate_date TEXT,
  amount_base INTEGER NOT NULL,
  party_movement_id TEXT NOT NULL REFERENCES party_movement (id),
  reference TEXT NOT NULL DEFAULT '',
  description TEXT,
  reversal_of TEXT REFERENCES billingschedule_accrual (id),
  reversed_by TEXT REFERENCES billingschedule_accrual (id),
  created_by TEXT,
  CHECK ((source_type IS NULL) = (source_id IS NULL))
);
CREATE UNIQUE INDEX billingschedule_accrual_key_idx ON billingschedule_accrual (accrual_key)
  WHERE accrual_key IS NOT NULL AND reversal_of IS NULL AND reversed_by IS NULL
    AND deleted_at IS NULL;
CREATE INDEX billingschedule_accrual_account_idx ON billingschedule_accrual (account_id, date);
CREATE INDEX billingschedule_accrual_due_idx ON billingschedule_accrual (due_date)
  WHERE reversal_of IS NULL AND reversed_by IS NULL;
CREATE INDEX billingschedule_accrual_plan_idx ON billingschedule_accrual (plan_id)
  WHERE plan_id IS NOT NULL;
CREATE INDEX billingschedule_accrual_schedule_idx ON billingschedule_accrual (schedule_id)
  WHERE schedule_id IS NOT NULL;
CREATE INDEX billingschedule_accrual_recurring_idx ON billingschedule_accrual (recurring_id)
  WHERE recurring_id IS NOT NULL;
CREATE INDEX billingschedule_accrual_source_idx
  ON billingschedule_accrual (source_type, source_id) WHERE source_type IS NOT NULL;
CREATE INDEX billingschedule_accrual_period_idx ON billingschedule_accrual (period)
  WHERE period IS NOT NULL;
`;

/**
 * Version 2: revenue items, late rules and the charges made by them, postponed due dates, plan
 * changes, recurring tasks and their runs.
 *
 * - Version 1's tables only gain columns that may be empty, so a program's file keeps its rows as
 *   they are: what a line is for (`revenue_item_id`), what it is besides a charge (`purpose`),
 *   what was paid of a plan line when its plan changed (`settled_amount`), the first day a
 *   recurring charge resumes on (`resume_on`).
 * - An account has at most one active late rule, the company one general rule, a record one
 *   postponement in force, an occurrence of a task one run.
 */
const BILLING_SCHEDULE_SCHEMA_V2_SQL = `
CREATE TABLE billingschedule_late_rule (
  ${COMMON_COLUMNS_SQL},
  name TEXT NOT NULL,
  name_sort TEXT NOT NULL,
  account_id TEXT REFERENCES party_account (id),
  is_general INTEGER NOT NULL DEFAULT 0 CHECK (is_general IN (0, 1)),
  basis TEXT NOT NULL CHECK (basis IN ('monthly30', 'annual365', 'annual360')),
  rate_pct INTEGER NOT NULL CHECK (rate_pct BETWEEN 0 AND 100000),
  rates TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(rates)),
  grace_days INTEGER NOT NULL DEFAULT 0 CHECK (grace_days BETWEEN 0 AND 3650),
  starts_on TEXT NOT NULL ${DATE_CHECK("starts_on")},
  early_pct INTEGER NOT NULL DEFAULT 0 CHECK (early_pct BETWEEN 0 AND 9900),
  early_min_days INTEGER NOT NULL DEFAULT 0 CHECK (early_min_days BETWEEN 0 AND 3650),
  revenue_item_id TEXT REFERENCES billingschedule_revenue_item (id),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  note TEXT,
  CHECK (is_general = 0 OR account_id IS NULL)
);
CREATE UNIQUE INDEX billingschedule_late_rule_account_idx ON billingschedule_late_rule (account_id)
  WHERE account_id IS NOT NULL AND is_active = 1 AND deleted_at IS NULL;
CREATE UNIQUE INDEX billingschedule_late_rule_general_idx ON billingschedule_late_rule (is_general)
  WHERE is_general = 1 AND is_active = 1 AND deleted_at IS NULL;

CREATE TABLE billingschedule_revenue_item (
  ${COMMON_COLUMNS_SQL},
  code TEXT,
  code_key TEXT,
  name TEXT NOT NULL,
  name_sort TEXT NOT NULL,
  kind TEXT,
  vat_pct INTEGER CHECK (vat_pct IS NULL OR vat_pct BETWEEN 0 AND 10000),
  late_rule_id TEXT REFERENCES billingschedule_late_rule (id),
  is_active INTEGER NOT NULL DEFAULT 1 CHECK (is_active IN (0, 1)),
  note TEXT,
  ${SEARCH_COLUMN_SQL}
);
CREATE UNIQUE INDEX billingschedule_revenue_item_code_idx ON billingschedule_revenue_item (code_key)
  WHERE code_key IS NOT NULL AND deleted_at IS NULL;

ALTER TABLE billingschedule_schedule
  ADD COLUMN revenue_item_id TEXT REFERENCES billingschedule_revenue_item (id);
ALTER TABLE billingschedule_plan
  ADD COLUMN revenue_item_id TEXT REFERENCES billingschedule_revenue_item (id);
ALTER TABLE billingschedule_installment
  ADD COLUMN settled_amount INTEGER NOT NULL DEFAULT 0 CHECK (settled_amount >= 0);
ALTER TABLE billingschedule_recurring
  ADD COLUMN resume_on TEXT;
ALTER TABLE billingschedule_accrual
  ADD COLUMN revenue_item_id TEXT REFERENCES billingschedule_revenue_item (id);
ALTER TABLE billingschedule_accrual
  ADD COLUMN purpose TEXT CHECK (purpose IS NULL OR purpose IN
    ('late_charge', 'early_discount', 'attendance_refund', 'attendance_charge'));
CREATE INDEX billingschedule_accrual_item_idx ON billingschedule_accrual (revenue_item_id)
  WHERE revenue_item_id IS NOT NULL;

CREATE TABLE billingschedule_charge (
  ${COMMON_COLUMNS_SQL},
  account_id TEXT NOT NULL REFERENCES party_account (id),
  kind TEXT NOT NULL CHECK (kind IN ('late', 'discount')),
  base_type TEXT NOT NULL,
  base_id TEXT NOT NULL,
  rule_id TEXT NOT NULL REFERENCES billingschedule_late_rule (id),
  as_of TEXT NOT NULL ${DATE_CHECK("as_of")},
  amount INTEGER NOT NULL CHECK (amount > 0),
  currency TEXT NOT NULL ${CURRENCY_CHECK},
  accrual_id TEXT REFERENCES billingschedule_accrual (id),
  document_type TEXT,
  document_id TEXT,
  payment_id TEXT REFERENCES party_movement (id),
  status TEXT NOT NULL CHECK (status IN ('active', 'waived', 'reversed')),
  CHECK ((document_type IS NULL) = (document_id IS NULL)),
  CHECK ((accrual_id IS NULL) <> (document_id IS NULL)),
  CHECK ((kind = 'discount') = (payment_id IS NOT NULL))
);
CREATE INDEX billingschedule_charge_base_idx
  ON billingschedule_charge (base_type, base_id, account_id);
CREATE INDEX billingschedule_charge_account_idx ON billingschedule_charge (account_id);
CREATE INDEX billingschedule_charge_accrual_idx ON billingschedule_charge (accrual_id)
  WHERE accrual_id IS NOT NULL;
CREATE INDEX billingschedule_charge_document_idx
  ON billingschedule_charge (document_type, document_id) WHERE document_id IS NOT NULL;
CREATE UNIQUE INDEX billingschedule_charge_payment_idx
  ON billingschedule_charge (payment_id, base_type, base_id)
  WHERE payment_id IS NOT NULL AND status <> 'reversed' AND deleted_at IS NULL;

CREATE TABLE billingschedule_due_override (
  ${COMMON_COLUMNS_SQL},
  source_type TEXT NOT NULL,
  source_id TEXT NOT NULL,
  source_key TEXT NOT NULL,
  original_date TEXT NOT NULL ${DATE_CHECK("original_date")},
  previous_date TEXT NOT NULL ${DATE_CHECK("previous_date")},
  effective_date TEXT NOT NULL ${DATE_CHECK("effective_date")},
  reason TEXT NOT NULL CHECK (length(trim(reason)) >= 3),
  previous_id TEXT REFERENCES billingschedule_due_override (id)
);
CREATE UNIQUE INDEX billingschedule_due_override_source_idx
  ON billingschedule_due_override (source_key) WHERE deleted_at IS NULL;
CREATE INDEX billingschedule_due_override_date_idx
  ON billingschedule_due_override (effective_date) WHERE deleted_at IS NULL;

CREATE TABLE billingschedule_plan_change (
  ${COMMON_COLUMNS_SQL},
  plan_id TEXT NOT NULL REFERENCES billingschedule_plan (id),
  change_no INTEGER NOT NULL CHECK (change_no >= 1),
  date TEXT NOT NULL ${DATE_CHECK("date")},
  reason TEXT NOT NULL CHECK (length(trim(reason)) >= 3),
  carried INTEGER NOT NULL CHECK (carried > 0),
  difference INTEGER NOT NULL DEFAULT 0,
  before TEXT NOT NULL CHECK (json_valid(before)),
  after TEXT NOT NULL CHECK (json_valid(after)),
  status TEXT NOT NULL CHECK (status IN ('active', 'undone')),
  CHECK (carried + difference >= 0)
);
CREATE UNIQUE INDEX billingschedule_plan_change_no_idx
  ON billingschedule_plan_change (plan_id, change_no) WHERE deleted_at IS NULL;

CREATE TABLE billingschedule_recurring_task (
  ${COMMON_COLUMNS_SQL},
  kind TEXT NOT NULL,
  name TEXT NOT NULL,
  name_sort TEXT NOT NULL,
  rule TEXT NOT NULL CHECK (json_valid(rule)),
  account_id TEXT REFERENCES party_account (id),
  amount INTEGER CHECK (amount IS NULL OR amount > 0),
  currency TEXT NOT NULL ${CURRENCY_CHECK},
  template TEXT NOT NULL DEFAULT 'null' CHECK (json_valid(template)),
  status TEXT NOT NULL ${RUN_STATUS},
  note TEXT,
  resume_on TEXT,
  ${SEARCH_COLUMN_SQL}
);
CREATE INDEX billingschedule_recurring_task_account_idx
  ON billingschedule_recurring_task (account_id) WHERE account_id IS NOT NULL;

CREATE TABLE billingschedule_recurring_run (
  ${COMMON_COLUMNS_SQL},
  task_id TEXT NOT NULL REFERENCES billingschedule_recurring_task (id),
  occurrence_key TEXT NOT NULL,
  planned TEXT NOT NULL ${DATE_CHECK("planned")},
  date TEXT NOT NULL ${DATE_CHECK("date")},
  amount INTEGER CHECK (amount IS NULL OR amount > 0),
  result_type TEXT,
  result_id TEXT,
  CHECK ((result_type IS NULL) = (result_id IS NULL))
);
CREATE UNIQUE INDEX billingschedule_recurring_run_key_idx
  ON billingschedule_recurring_run (task_id, occurrence_key) WHERE deleted_at IS NULL;
CREATE INDEX billingschedule_recurring_run_result_idx
  ON billingschedule_recurring_run (result_type, result_id) WHERE result_id IS NOT NULL;
`;

/** The steps, in order: step `n` takes the tables from version `n - 1` to `n`. */
const BILLING_SCHEDULE_SCHEMA_STEPS: readonly ModuleStep[] = Object.freeze([
  BILLING_SCHEDULE_SCHEMA_SQL,
  BILLING_SCHEDULE_SCHEMA_V2_SQL,
]);

/** The version this package's service expects. */
const BILLING_SCHEDULE_SCHEMA_VERSION = BILLING_SCHEDULE_SCHEMA_STEPS.length;

/** Options of `migrateBillingScheduleSchema`. */
type MigrateBillingScheduleOptions = {
  /** The host's transaction helper; default savepoints, which nest in the host's transaction. */
  transaction?: Transaction;
};

/**
 * Brings the module's tables to `BILLING_SCHEDULE_SCHEMA_VERSION` with `@handijitcom/data`'s
 * module migration (`migrateModule`, version in `billingschedule_schema`), inside one
 * transaction. Idempotent. Call it after `migrateDataTables` and `@handijitcom/domain-party`'s
 * `migratePartySchema` (whose accounts and movements it references). A database newer than this
 * package throws data's `SchemaTooNewError` instead of being changed.
 */
const migrateBillingScheduleSchema = (
  db: SqlConnection,
  { transaction }: MigrateBillingScheduleOptions = {}
): { from: number; to: number } =>
  migrateModule(db, {
    name: "billingschedule",
    steps: BILLING_SCHEDULE_SCHEMA_STEPS,
    ...(transaction === undefined ? {} : { transaction }),
  });

/**
 * The module as an engine's migration chain takes it (`@handijitcom/engine-kit`'s
 * `defineEngineModule`): its name, layer, tables and steps, after `party` (the accounts and
 * movements it references). `billingschedule_schema`, the version table, is among the tables.
 */
const BILLING_SCHEDULE_MODULE = Object.freeze({
  name: "billingschedule",
  layer: "domain",
  tables: Object.freeze(Object.values(BILLING_SCHEDULE_TABLES)),
  steps: BILLING_SCHEDULE_SCHEMA_STEPS,
  after: Object.freeze(["party"]),
} as const);

/** The version of the module's tables in `db` (0: none). Reads only. */
const billingScheduleSchemaVersion = (db: SqlConnection): number =>
  moduleSchemaVersion(db, "billingschedule");

export {
  BILLING_SCHEDULE_MODULE,
  BILLING_SCHEDULE_SCHEMA_SQL,
  BILLING_SCHEDULE_SCHEMA_STEPS,
  BILLING_SCHEDULE_SCHEMA_VERSION,
  billingScheduleSchemaVersion,
  migrateBillingScheduleSchema,
};
export type { MigrateBillingScheduleOptions };
