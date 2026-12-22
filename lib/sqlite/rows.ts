import type { JsonValue, Row } from "@handijitcom/data";
import { asKurus, asPct2, asRate6 } from "@handijitcom/decimal";
import type { Kurus } from "@handijitcom/decimal";
import type {
  Accrual,
  AccrualId,
  AccrualKind,
  AccrualPurpose,
  AccrualSide,
  AccrueMode,
  BusinessDayRule,
  Charge,
  ChargeId,
  ChargeKind,
  ChargeStatus,
  Direction,
  Installment,
  InstallmentId,
  InstallmentKind,
  InstallmentStatus,
  LateBasis,
  LateRate,
  LateRule,
  LateRuleId,
  Plan,
  PlanChange,
  PlanChangeId,
  PlanChangeStatus,
  PlanId,
  PlanKind,
  PlanMethod,
  PlanSnapshot,
  PlanStatus,
  Postponement,
  PostponementId,
  Proration,
  Recurring,
  RecurringId,
  RecurringRun,
  RecurringRunId,
  RecurringTask,
  RecurringTaskId,
  RevenueItem,
  RevenueItemId,
  RunStatus,
  Schedule,
  ScheduleId,
} from "@handijitcom/domain-billing-schedule";
import type { AccountId, MovementId } from "@handijitcom/domain-party";
import { ruleFromJson } from "@handijitcom/recurrence";
import type { CalendarRule } from "@handijitcom/recurrence";

// Rows as SQLite gives them, turned into the module's records (camelCase, branded ids, scaled
// numbers, parsed rules). Nothing here reads the database.

const text = (row: Row, column: string): string => row[column] as string;
const maybe = (row: Row, column: string): string | null =>
  (row[column] as string | null) ?? null;
const int = (row: Row, column: string): number => row[column] as number;
const maybeInt = (row: Row, column: string): number | null =>
  (row[column] as number | null) ?? null;

const flag = (row: Row, column: string): boolean => row[column] === 1;
const maybeKurus = (row: Row, column: string): Kurus | null => {
  const amount = maybeInt(row, column);
  return amount === null ? null : asKurus(amount);
};
const revenueItemId = (row: Row): RevenueItemId | null =>
  maybe(row, "revenue_item_id") as RevenueItemId | null;

const meta = (row: Row) => ({
  version: int(row, "version"),
  createdAt: text(row, "created_at"),
  updatedAt: text(row, "updated_at"),
});

const rule = (row: Row): CalendarRule =>
  ruleFromJson(text(row, "rule")) as CalendarRule;

const toSchedule = (row: Row): Schedule => ({
  id: text(row, "id") as ScheduleId,
  ...meta(row),
  accountId: text(row, "account_id") as AccountId,
  sourceType: maybe(row, "source_type"),
  sourceId: maybe(row, "source_id"),
  revenueItemId: revenueItemId(row),
  amount: asKurus(int(row, "amount")),
  currency: text(row, "currency"),
  rule: rule(row),
  startsOn: text(row, "starts_on"),
  endsOn: maybe(row, "ends_on"),
  proration: text(row, "proration") as Proration,
  dueOffsetDays: int(row, "due_offset_days"),
  businessDay: text(row, "business_day") as BusinessDayRule,
  status: text(row, "status") as RunStatus,
  description: maybe(row, "description"),
});

const toPlan = (row: Row): Plan => ({
  id: text(row, "id") as PlanId,
  ...meta(row),
  accountId: text(row, "account_id") as AccountId,
  kind: text(row, "kind") as PlanKind,
  direction: text(row, "direction") as Direction,
  sourceType: maybe(row, "source_type"),
  sourceId: maybe(row, "source_id"),
  revenueItemId: revenueItemId(row),
  name: text(row, "name"),
  date: text(row, "date"),
  currency: text(row, "currency"),
  total: asKurus(int(row, "total")),
  downPayment: asKurus(int(row, "down_payment")),
  count: int(row, "count"),
  method: text(row, "method") as PlanMethod,
  accrue: text(row, "accrue") as AccrueMode,
  businessDay: text(row, "business_day") as BusinessDayRule,
  status: text(row, "status") as PlanStatus,
  note: maybe(row, "note"),
});

const toInstallment = (row: Row, effective: string | null): Installment => ({
  id: text(row, "id") as InstallmentId,
  ...meta(row),
  planId: text(row, "plan_id") as PlanId,
  seq: int(row, "seq"),
  kind: text(row, "kind") as InstallmentKind,
  dueDate: text(row, "due_date"),
  effectiveDueDate: effective ?? text(row, "due_date"),
  amount: asKurus(int(row, "amount")),
  status: text(row, "status") as InstallmentStatus,
  accrualId: maybe(row, "accrual_id") as AccrualId | null,
});

const toAccrual = (
  row: Row,
  openAmount: Kurus | null,
  effective: string | null
): Accrual => ({
  id: text(row, "id") as AccrualId,
  createdAt: text(row, "created_at"),
  accountId: text(row, "account_id") as AccountId,
  kind: text(row, "kind") as AccrualKind,
  side: text(row, "side") as AccrualSide,
  key: maybe(row, "accrual_key"),
  scheduleId: maybe(row, "schedule_id") as ScheduleId | null,
  planId: maybe(row, "plan_id") as PlanId | null,
  installmentId: maybe(row, "installment_id") as InstallmentId | null,
  recurringId: maybe(row, "recurring_id") as RecurringId | null,
  sourceType: maybe(row, "source_type"),
  sourceId: maybe(row, "source_id"),
  revenueItemId: revenueItemId(row),
  purpose: maybe(row, "purpose") as AccrualPurpose | null,
  period: maybe(row, "period"),
  periodStart: maybe(row, "period_start"),
  periodEnd: maybe(row, "period_end"),
  usedDays: maybeInt(row, "used_days"),
  periodDays: maybeInt(row, "period_days"),
  date: text(row, "date"),
  dueDate: text(row, "due_date"),
  effectiveDueDate: effective ?? text(row, "due_date"),
  amount: asKurus(int(row, "amount")),
  currency: text(row, "currency"),
  rate: asRate6(int(row, "rate")),
  rateDate: maybe(row, "rate_date"),
  amountBase: asKurus(int(row, "amount_base")),
  partyMovementId: text(row, "party_movement_id") as MovementId,
  reference: text(row, "reference"),
  description: maybe(row, "description"),
  reversalOf: maybe(row, "reversal_of") as AccrualId | null,
  reversedBy: maybe(row, "reversed_by") as AccrualId | null,
  openAmount,
});

const toRecurring = (row: Row, nextOn: string | null): Recurring => ({
  id: text(row, "id") as RecurringId,
  ...meta(row),
  name: text(row, "name"),
  rule: rule(row),
  accountId: text(row, "account_id") as AccountId,
  amount: asKurus(int(row, "amount")),
  currency: text(row, "currency"),
  status: text(row, "status") as RunStatus,
  note: maybe(row, "note"),
  resumeOn: maybe(row, "resume_on"),
  nextOn,
});

const toRevenueItem = (row: Row): RevenueItem => {
  const vat = maybeInt(row, "vat_pct");
  return {
    id: text(row, "id") as RevenueItemId,
    ...meta(row),
    code: maybe(row, "code"),
    name: text(row, "name"),
    kind: maybe(row, "kind"),
    vatPct: vat === null ? null : asPct2(vat),
    lateRuleId: maybe(row, "late_rule_id") as LateRuleId | null,
    isActive: flag(row, "is_active"),
    note: maybe(row, "note"),
  };
};

const toLateRule = (row: Row): LateRule => ({
  id: text(row, "id") as LateRuleId,
  ...meta(row),
  name: text(row, "name"),
  accountId: maybe(row, "account_id") as AccountId | null,
  isGeneral: flag(row, "is_general"),
  basis: text(row, "basis") as LateBasis,
  ratePct: asPct2(int(row, "rate_pct")),
  rates: JSON.parse(text(row, "rates")) as LateRate[],
  graceDays: int(row, "grace_days"),
  startsOn: text(row, "starts_on"),
  earlyPct: asPct2(int(row, "early_pct")),
  earlyMinDays: int(row, "early_min_days"),
  revenueItemId: revenueItemId(row),
  isActive: flag(row, "is_active"),
  note: maybe(row, "note"),
});

const toCharge = (row: Row): Charge => ({
  id: text(row, "id") as ChargeId,
  ...meta(row),
  accountId: text(row, "account_id") as AccountId,
  kind: text(row, "kind") as ChargeKind,
  baseType: text(row, "base_type"),
  baseId: text(row, "base_id"),
  ruleId: text(row, "rule_id") as LateRuleId,
  asOf: text(row, "as_of"),
  amount: asKurus(int(row, "amount")),
  currency: text(row, "currency"),
  accrualId: maybe(row, "accrual_id") as AccrualId | null,
  documentType: maybe(row, "document_type"),
  documentId: maybe(row, "document_id"),
  paymentId: maybe(row, "payment_id") as MovementId | null,
  status: text(row, "status") as ChargeStatus,
});

const toPostponement = (row: Row): Postponement => ({
  id: text(row, "id") as PostponementId,
  ...meta(row),
  sourceType: text(row, "source_type"),
  sourceId: text(row, "source_id"),
  originalDate: text(row, "original_date"),
  previousDate: text(row, "previous_date"),
  effectiveDate: text(row, "effective_date"),
  reason: text(row, "reason"),
  previousId: maybe(row, "previous_id") as PostponementId | null,
  isCurrent: row.deleted_at === null,
});

const toPlanChange = (row: Row): PlanChange => ({
  id: text(row, "id") as PlanChangeId,
  ...meta(row),
  planId: text(row, "plan_id") as PlanId,
  changeNo: int(row, "change_no"),
  date: text(row, "date"),
  reason: text(row, "reason"),
  carried: asKurus(int(row, "carried")),
  difference: int(row, "difference"),
  status: text(row, "status") as PlanChangeStatus,
  before: JSON.parse(text(row, "before")) as PlanSnapshot,
  after: JSON.parse(text(row, "after")) as PlanSnapshot,
});

const toRecurringTask = (row: Row, nextOn: string | null): RecurringTask => ({
  id: text(row, "id") as RecurringTaskId,
  ...meta(row),
  kind: text(row, "kind"),
  name: text(row, "name"),
  rule: rule(row),
  accountId: maybe(row, "account_id") as AccountId | null,
  amount: maybeKurus(row, "amount"),
  currency: text(row, "currency"),
  template: JSON.parse(text(row, "template")) as JsonValue,
  status: text(row, "status") as RunStatus,
  note: maybe(row, "note"),
  resumeOn: maybe(row, "resume_on"),
  nextOn,
});

const toRecurringRun = (row: Row): RecurringRun => ({
  id: text(row, "id") as RecurringRunId,
  ...meta(row),
  taskId: text(row, "task_id") as RecurringTaskId,
  occurrenceKey: text(row, "occurrence_key"),
  planned: text(row, "planned"),
  date: text(row, "date"),
  amount: maybeKurus(row, "amount"),
  resultType: maybe(row, "result_type"),
  resultId: maybe(row, "result_id"),
});

export {
  toAccrual,
  toCharge,
  toInstallment,
  toLateRule,
  toPlan,
  toPlanChange,
  toPostponement,
  toRecurring,
  toRecurringRun,
  toRecurringTask,
  toRevenueItem,
  toSchedule,
};
