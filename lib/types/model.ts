import type { JsonValue } from "@handijitcom/data";
import type { Kurus, Pct2, Rate6 } from "@handijitcom/decimal";
import type { AccountId, MovementId } from "@handijitcom/domain-party";
import type { CalendarRule } from "@handijitcom/recurrence";

import type {
  AccrualId,
  ChargeId,
  InstallmentId,
  LateRuleId,
  PlanChangeId,
  PlanId,
  PostponementId,
  RecurringId,
  RecurringRunId,
  RecurringTaskId,
  RevenueItemId,
  ScheduleId,
} from "./ids";

/** Who owes: the account (a receivable, posted as a debit) or the company (a payable, a credit). */
type Direction = "receivable" | "payable";

/** The side of the party ledger a line is posted on. */
type AccrualSide = "debit" | "credit";

/** What a due date on a weekend day or a public holiday does: stays, or moves to a business day. */
type BusinessDayRule = "none" | "forward" | "backward";

/** How a period the service covers in part is charged: whole, or by its days. */
type Proration = "none" | "daily";

/** What a payment plan is for. */
type PlanKind = "installment" | "contract" | "other";

/** How a plan's lines are worked out: equal parts, or the lines as given. */
type PlanMethod = "equal" | "manual";

/** When a plan's lines are posted: all when it is made, each on its due date, or never. */
type AccrueMode = "on_create" | "on_due" | "none";

/** Where a plan stands. */
type PlanStatus = "active" | "cancelled";

/** A plan line: the down payment or an instalment. */
type InstallmentKind = "down_payment" | "installment";

/** Where a plan line stands. */
type InstallmentStatus = "planned" | "accrued" | "cancelled";

/** Where a schedule or a recurring charge stands. */
type RunStatus = "active" | "paused" | "ended";

/**
 * What wrote an accrual line: a schedule's period, a plan line, a charge by hand, a recurring
 * charge's occurrence, or the reversal of one of them.
 */
type AccrualKind =
  "periodic" | "installment" | "manual" | "recurring" | "reversal";

/** What an accrual line is besides an ordinary charge, or null: see `Accrual.purpose`. */
type AccrualPurpose =
  "late_charge" | "early_discount" | "attendance_refund" | "attendance_charge";

/** How late interest is counted: a month's rate over 30 days, a year's over 365 or 360. */
type LateBasis = "monthly30" | "annual365" | "annual360";

/** Late interest charged, or an early payment discount given. */
type ChargeKind = "late" | "discount";

/**
 * Where a charge stands: it counts (`active`), it was forgiven and its days are not charged
 * again (`waived`), or it was taken back as if never made (`reversed`).
 */
type ChargeStatus = "active" | "waived" | "reversed";

/** Whether a plan change stands or was taken back. */
type PlanChangeStatus = "active" | "undone";

/** Where a plan line stands towards its payments on a day. */
type InstallmentState = "paid" | "partial" | "waiting" | "overdue";

/** A credit for days not attended, or a charge for days attended. */
type AttendanceKind = "refund" | "charge";

/** The version and times every main record carries (ORTAK §3). */
type RecordMeta = {
  version: number;
  createdAt: string;
  updatedAt: string;
};

/**
 * A periodic charge (dönemsel borçlandırma) of a party account: an amount every period of a
 * calendar rule, from a start to an end, each period charged once.
 */
type Schedule = RecordMeta & {
  id: ScheduleId;
  accountId: AccountId;
  /** The record it charges for (`contract.contract`, `safekeeping.item`), or null. */
  sourceType: string | null;
  sourceId: string | null;
  /** What it charges for, or null. */
  revenueItemId: RevenueItemId | null;
  /** A full period's amount, in the account's currency. */
  amount: Kurus;
  currency: string;
  /** The periods: a calendar rule without a time, exceptions or holiday handling. */
  rule: CalendarRule;
  /** The first day the service is given. */
  startsOn: string;
  /** The last day it is given, or null while it runs on. */
  endsOn: string | null;
  proration: Proration;
  /** Days from the start of a period (or of the service, when later) to its due date. */
  dueOffsetDays: number;
  businessDay: BusinessDayRule;
  status: RunStatus;
  description: string | null;
};

/** A payment plan (ödeme planı) of a party account: a down payment and instalments. */
type Plan = RecordMeta & {
  id: PlanId;
  accountId: AccountId;
  kind: PlanKind;
  direction: Direction;
  /** The record it pays for (a sale, a contract), or null. */
  sourceType: string | null;
  sourceId: string | null;
  /** What its lines are for, or null. */
  revenueItemId: RevenueItemId | null;
  name: string;
  /** The plan's day (the sale, the contract). */
  date: string;
  currency: string;
  /** The whole amount, the down payment included. */
  total: Kurus;
  downPayment: Kurus;
  /** How many lines after the down payment. */
  count: number;
  method: PlanMethod;
  accrue: AccrueMode;
  businessDay: BusinessDayRule;
  status: PlanStatus;
  note: string | null;
};

/** A line of a payment plan. */
type Installment = RecordMeta & {
  id: InstallmentId;
  planId: PlanId;
  /** 0 for the down payment, then 1, 2 … in due order. */
  seq: number;
  kind: InstallmentKind;
  dueDate: string;
  /** The day it is expected on: its postponement's, else `dueDate`. */
  effectiveDueDate: string;
  amount: Kurus;
  status: InstallmentStatus;
  /** The accrual line that posted it, or null. */
  accrualId: AccrualId | null;
};

/** A plan with its lines, in `seq` order. */
type PlanDetail = Plan & {
  installments: Installment[];
};

/** An accrual line (tahakkuk): a charge (or a credit) posted to the party ledger once. */
type Accrual = {
  id: AccrualId;
  createdAt: string;
  accountId: AccountId;
  kind: AccrualKind;
  side: AccrualSide;
  /** The unique key that makes generating it again write nothing, or null. */
  key: string | null;
  scheduleId: ScheduleId | null;
  planId: PlanId | null;
  installmentId: InstallmentId | null;
  recurringId: RecurringId | null;
  sourceType: string | null;
  sourceId: string | null;
  /** What it charges for, or null. */
  revenueItemId: RevenueItemId | null;
  /** Late interest, an early payment discount, an attendance line; null for any other charge. */
  purpose: AccrualPurpose | null;
  /** The period (`YYYY-MM` of its first day, or `YYYY`), or null. */
  period: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  /** For a prorated period: the days charged and the period's days; null otherwise. */
  usedDays: number | null;
  periodDays: number | null;
  date: string;
  dueDate: string;
  /** The day it is expected on: its postponement's, else `dueDate`. */
  effectiveDueDate: string;
  amount: Kurus;
  currency: string;
  rate: Rate6;
  rateDate: string | null;
  amountBase: Kurus;
  /** The party ledger's movement that posts it. */
  partyMovementId: MovementId;
  reference: string;
  description: string | null;
  /** The line this one reverses, or null. */
  reversalOf: AccrualId | null;
  /** The line that reversed this one, or null. */
  reversedBy: AccrualId | null;
  /** What the party ledger still has open of it (null for a reversed line or a reversal). */
  openAmount: Kurus | null;
};

/** An accrual line past its due date with something still open on the ledger. */
type OverdueAccrual = Accrual & {
  openAmount: Kurus;
  /** Days past the day it was expected on (`effectiveDueDate`), on the day asked for. */
  daysOverdue: number;
};

/**
 * A recurring charge (tekrarlayan tahakkuk) of a party account: its amount on every occurrence
 * of a calendar rule, each occurrence charged once.
 */
type Recurring = RecordMeta & {
  id: RecurringId;
  name: string;
  rule: CalendarRule;
  accountId: AccountId;
  amount: Kurus;
  /** The account's currency. */
  currency: string;
  status: RunStatus;
  note: string | null;
  /** Occurrences planned before this day are never charged, or null. */
  resumeOn: string | null;
  /** The next occurrence's day not charged yet, or null (ended rule, or not active). */
  nextOn: string | null;
};

/** What a charge is for (gelir kalemi): dues, tuition, meals, late interest. */
type RevenueItem = RecordMeta & {
  id: RevenueItemId;
  /** A short code, unique among live items whatever its case, or null. */
  code: string | null;
  name: string;
  /** The host's own grouping (lower-case letters, digits, `_`), or null. */
  kind: string | null;
  /** The VAT rate the host's document uses for it, or null. */
  vatPct: Pct2 | null;
  /** The late rule of the lines charged under it, or null. */
  lateRuleId: LateRuleId | null;
  isActive: boolean;
  note: string | null;
};

/** A late rule's rate from a day on. */
type LateRate = {
  /** The first day the rate applies to (`YYYY-MM-DD`). */
  from: string;
  /** A month's rate for `monthly30`, a year's otherwise. */
  ratePct: Pct2;
};

/**
 * A late payment and early payment rule. An account's own rule goes before the rule of the
 * revenue item a line is charged under, and that before the company's general one.
 */
type LateRule = RecordMeta & {
  id: LateRuleId;
  name: string;
  /** The account it is agreed with, or null. */
  accountId: AccountId | null;
  /** The company's rule for every debt without one of its own. */
  isGeneral: boolean;
  basis: LateBasis;
  /** The rate of the days before the first dated rate; 0 charges nothing. */
  ratePct: Pct2;
  /** Dated rates, earliest first: a new rate never re-prices the days before it. */
  rates: LateRate[];
  graceDays: number;
  /** The first day interest is counted for: a rule never reaches back past it. */
  startsOn: string;
  /** The discount of a debt paid early; 0 gives none. */
  earlyPct: Pct2;
  /** How many days before the due date a payment is early at the latest. */
  earlyMinDays: number;
  /** The item late interest is charged under, or null. */
  revenueItemId: RevenueItemId | null;
  isActive: boolean;
  note: string | null;
};

/** Late interest charged on a debt up to a day, or an early payment discount given on it. */
type Charge = RecordMeta & {
  id: ChargeId;
  accountId: AccountId;
  kind: ChargeKind;
  /**
   * The debt it is about: a plan line (`billingschedule.installment`), an accrual line
   * (`billingschedule.accrual`), or the source of any other ledger movement (an invoice), a
   * movement without a source by its own id (`party.movement`).
   */
  baseType: string;
  baseId: string;
  ruleId: LateRuleId;
  /** The day late interest is charged up to; a discount's payment day. */
  asOf: string;
  amount: Kurus;
  currency: string;
  /** The accrual line that posted it, or null when the host's document did. */
  accrualId: AccrualId | null;
  /** The host's document that posted it (a late interest invoice), or null. */
  documentType: string | null;
  documentId: string | null;
  /** The payment that earned a discount, or null. */
  paymentId: MovementId | null;
  status: ChargeStatus;
};

/** A due date moved to a later day (erteleme), the record it belongs to left as it is. */
type Postponement = RecordMeta & {
  id: PostponementId;
  sourceType: string;
  sourceId: string;
  /** The record's own due date. */
  originalDate: string;
  /** The day it was expected on before this postponement. */
  previousDate: string;
  /** The day it is expected on now. */
  effectiveDate: string;
  reason: string;
  /** The postponement this one replaced, or null. */
  previousId: PostponementId | null;
  /** Whether it is the one in force (a replaced or taken back one is kept). */
  isCurrent: boolean;
};

/** A plan line as a plan change found or left it. */
type PlanLineSnapshot = {
  id: InstallmentId;
  seq: number;
  kind: InstallmentKind;
  dueDate: string;
  amount: Kurus;
  status: InstallmentStatus;
  accrualId: AccrualId | null;
};

/** A plan as a change found or left it. */
type PlanSnapshot = {
  total: Kurus;
  downPayment: Kurus;
  count: number;
  method: PlanMethod;
  lines: PlanLineSnapshot[];
};

/** A change of a payment plan: what was unpaid laid out anew, the plan before it kept. */
type PlanChange = RecordMeta & {
  id: PlanChangeId;
  planId: PlanId;
  /** 1 for the plan's first change. */
  changeNo: number;
  date: string;
  reason: string;
  /** What was unpaid of the plan when it changed. */
  carried: Kurus;
  /** What the change added to it (a financing charge) or took off it (below zero). */
  difference: number;
  status: PlanChangeStatus;
  before: PlanSnapshot;
  after: PlanSnapshot;
};

/** A plan line with what was paid of it. */
type InstallmentStanding = Installment & {
  paid: Kurus;
  open: Kurus;
  state: InstallmentState;
  /** Days past `effectiveDueDate` while something is open; 0 otherwise. */
  daysOverdue: number;
};

/** What was paid of a plan, line by line, on a day. */
type PlanStanding = {
  planId: PlanId;
  asOf: string;
  total: Kurus;
  paid: Kurus;
  open: Kurus;
  /** What is open of the lines past their day. */
  overdue: Kurus;
  overdueCount: number;
  /** The earliest line with something open, or null. */
  next: InstallmentStanding | null;
  lines: InstallmentStanding[];
};

/**
 * A recurring task (tekrarlayan kayıt): a rule and what the host does on each occurrence (an
 * invoice draft, a planned payment, an expense). The package keeps the calendar and that each
 * occurrence is carried out once; the host's handler for `kind` does the work.
 */
type RecurringTask = RecordMeta & {
  id: RecurringTaskId;
  /** The host's handler that carries it out (lower-case letters, digits, `_`). */
  kind: string;
  name: string;
  rule: CalendarRule;
  accountId: AccountId | null;
  /** Null when the amount differs each time (an electricity bill). */
  amount: Kurus | null;
  /** The account's currency, or its own. */
  currency: string;
  /** What the handler needs besides (a category, a document's lines). */
  template: JsonValue;
  status: RunStatus;
  note: string | null;
  /** Occurrences planned before this day are never carried out, or null. */
  resumeOn: string | null;
  /** The next occurrence's day not carried out yet, or null (ended rule, or not active). */
  nextOn: string | null;
};

/** An occurrence of a recurring task, carried out once. */
type RecurringRun = RecordMeta & {
  id: RecurringRunId;
  taskId: RecurringTaskId;
  /** The occurrence's key: its planned day. */
  occurrenceKey: string;
  planned: string;
  /** The day it fell on (moved off a holiday by the rule). */
  date: string;
  amount: Kurus | null;
  /** The record the handler made, or null. */
  resultType: string | null;
  resultId: string | null;
};

export type {
  Accrual,
  AccrualKind,
  AccrualPurpose,
  AccrualSide,
  AccrueMode,
  AttendanceKind,
  BusinessDayRule,
  Charge,
  ChargeKind,
  ChargeStatus,
  Direction,
  Installment,
  InstallmentKind,
  InstallmentStanding,
  InstallmentState,
  InstallmentStatus,
  LateBasis,
  LateRate,
  LateRule,
  OverdueAccrual,
  Plan,
  PlanChange,
  PlanChangeStatus,
  PlanDetail,
  PlanKind,
  PlanLineSnapshot,
  PlanMethod,
  PlanSnapshot,
  PlanStanding,
  PlanStatus,
  Postponement,
  Proration,
  RecordMeta,
  Recurring,
  RecurringRun,
  RecurringTask,
  RevenueItem,
  RunStatus,
  Schedule,
};
