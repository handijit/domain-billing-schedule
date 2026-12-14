import type { Row } from "@handijitcom/data";
import { asKurus, asRate6 } from "@handijitcom/decimal";
import type { Kurus } from "@handijitcom/decimal";
import type {
  Accrual,
  AccrualId,
  AccrualKind,
  AccrualSide,
  AccrueMode,
  BusinessDayRule,
  Direction,
  Installment,
  InstallmentId,
  InstallmentKind,
  InstallmentStatus,
  Plan,
  PlanId,
  PlanKind,
  PlanMethod,
  PlanStatus,
  Proration,
  Recurring,
  RecurringId,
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

const toInstallment = (row: Row): Installment => ({
  id: text(row, "id") as InstallmentId,
  ...meta(row),
  planId: text(row, "plan_id") as PlanId,
  seq: int(row, "seq"),
  kind: text(row, "kind") as InstallmentKind,
  dueDate: text(row, "due_date"),
  amount: asKurus(int(row, "amount")),
  status: text(row, "status") as InstallmentStatus,
  accrualId: maybe(row, "accrual_id") as AccrualId | null,
});

const toAccrual = (row: Row, openAmount: Kurus | null): Accrual => ({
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
  period: maybe(row, "period"),
  periodStart: maybe(row, "period_start"),
  periodEnd: maybe(row, "period_end"),
  usedDays: maybeInt(row, "used_days"),
  periodDays: maybeInt(row, "period_days"),
  date: text(row, "date"),
  dueDate: text(row, "due_date"),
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
  nextOn,
});

export { toAccrual, toInstallment, toPlan, toRecurring, toSchedule };
