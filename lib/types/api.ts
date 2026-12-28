import type { JsonValue, ServiceClient } from "@handijitcom/data";
import type { Kurus, Pct2, Rate6 } from "@handijitcom/decimal";
import type { AccountId, MovementId } from "@handijitcom/domain-party";
import type { CalendarRule } from "@handijitcom/recurrence";

import type {
  AccrualId,
  ChargeId,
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
import type {
  Accrual,
  AccrualKind,
  AccrualSide,
  AccrueMode,
  AttendanceKind,
  BusinessDayRule,
  Charge,
  ChargeKind,
  ChargeStatus,
  Direction,
  Installment,
  InstallmentStanding,
  LateBasis,
  LateRate,
  LateRule,
  OverdueAccrual,
  PlanChange,
  PlanDetail,
  PlanKind,
  PlanMethod,
  PlanStanding,
  PlanStatus,
  Postponement,
  Proration,
  Recurring,
  RecurringRun,
  RecurringTask,
  RevenueItem,
  RunStatus,
  Schedule,
} from "./model";

/** The lira rates of the foreign currencies a run posts in (`Rate6`), and their day. */
type RateOptions = {
  /** Currency code → its lira rate now; required for an account in another currency than TRY. */
  rates?: Readonly<Record<string, Rate6>>;
  /** The day of the rates (`YYYY-MM-DD`), or null. */
  rateDate?: string | null;
};

/** What `saveSchedule` takes: a new schedule, or a change with `id` and `version`. */
type ScheduleInput = {
  id?: ScheduleId;
  version?: number;
  /** Cannot change once the schedule is saved. */
  accountId: AccountId;
  sourceType?: string | null;
  sourceId?: string | null;
  /** What it charges for. */
  revenueItemId?: RevenueItemId | null;
  amount: Kurus;
  rule: CalendarRule;
  startsOn: string;
  endsOn?: string | null;
  /** Default `daily`. */
  proration?: Proration;
  /** Default 0. */
  dueOffsetDays?: number;
  /** Default `none`. */
  businessDay?: BusinessDayRule;
  /** Default `active`. */
  status?: RunStatus;
  description?: string | null;
};

/** A line of a `manual` plan. */
type PlanLineInput = {
  dueDate: string;
  amount: Kurus;
};

/** What `createPlan` and `previewPlan` take. */
type PlanInput = {
  accountId: AccountId;
  /** Default `installment`. */
  kind?: PlanKind;
  /** Default `receivable`. */
  direction?: Direction;
  sourceType?: string | null;
  sourceId?: string | null;
  /** What it charges for. */
  revenueItemId?: RevenueItemId | null;
  name: string;
  /** The plan's day: a sale's, a contract's. */
  date: string;
  /** The whole amount, the down payment included. */
  total: Kurus;
  /** Default `equal`. */
  method?: PlanMethod;
  /** The down payment, due on `downPaymentDate`. Default 0. */
  downPayment?: Kurus;
  /** Default the plan's date. */
  downPaymentDate?: string;
  /** The number of lines after the down payment (`equal`). */
  count?: number;
  /** The first line's due date: one line a month from it. */
  firstDue?: string;
  /** The lines' dates by a rule of `@handijitcom/recurrence` instead (its count is `count`). */
  rule?: CalendarRule;
  /** Hand-set dates instead, `count` of them, in order. */
  dates?: readonly string[];
  /** The lines of `manual`: with the down payment, their amounts add up to the total. */
  lines?: readonly PlanLineInput[];
  /** Default `on_create`. */
  accrue?: AccrueMode;
  /** Default `none`. */
  businessDay?: BusinessDayRule;
  /** The account's lira rate, for an account in another currency than TRY. */
  rate?: Rate6;
  rateDate?: string | null;
  note?: string | null;
};

/** A line a plan would have (`previewPlan`), before it is written. */
type PlanLine = {
  kind: "down_payment" | "installment";
  dueDate: string;
  amount: Kurus;
};

/** What `accrue` takes: one charge (or credit) by hand. */
type AccrualInput = {
  accountId: AccountId;
  amount: Kurus;
  date: string;
  /** Default `date`. */
  dueDate?: string;
  /** The period it charges for (`YYYY-MM` or `YYYY`), or null. */
  period?: string | null;
  /**
   * The unique key; default, when `sourceType`, `sourceId` and `period` are given,
   * `source:<type>:<id>:<period>` (one charge per record and period), with the revenue item's
   * id after it when one is given (one per record, period and item).
   */
  key?: string | null;
  sourceType?: string | null;
  sourceId?: string | null;
  /** What it charges for. */
  revenueItemId?: RevenueItemId | null;
  /** Default `debit`: the account owes. */
  side?: AccrualSide;
  rate?: Rate6;
  rateDate?: string | null;
  reference?: string;
  description?: string | null;
};

/** The day a run writes again what was taken back. */
type PostedAgain = {
  /**
   * The day a line written before under the same key and taken back since is written on again, so
   * that the days before keep what was owed on them; its period, its due date and the debt's age
   * stay. A day before the line's own counts as the line's. A line written for the first time
   * stays on its own day. Default: each on its own day.
   */
  postedOn?: string;
};

/** What `runSchedules` and `previewSchedules` take. */
type RunSchedulesInput = RateOptions &
  PostedAgain & {
    /** Periods that start on this day or before are charged. */
    upTo: string;
    /** Only these schedules; default every active one. */
    scheduleIds?: readonly ScheduleId[];
    /** Leave these out (the run's exceptions). */
    exclude?: readonly ScheduleId[];
  };

/** A period a run charges (or charged already: `exists`). */
type ScheduleRunLine = {
  scheduleId: ScheduleId;
  accountId: AccountId;
  key: string;
  period: string;
  periodStart: string;
  periodEnd: string;
  date: string;
  /** The line's own day, when it is written again on a later one (`postedOn`). */
  countsFrom?: string;
  dueDate: string;
  amount: Kurus;
  currency: string;
  usedDays: number | null;
  periodDays: number | null;
  /** Written by an earlier run: a run leaves it as it is. */
  exists: boolean;
};

/** What a run wrote. */
type RunResult = {
  created: Accrual[];
  /** Lines an earlier run had written already. */
  skipped: number;
};

/** Which lines `cancelPeriod` takes back: a billing run's lines of one period. */
type CancelPeriodInput = {
  /** `YYYY-MM` (or `YYYY`): the lines' period. */
  period: string;
  accountId?: AccountId;
  scheduleIds?: readonly ScheduleId[];
  /** Default `periodic`; plan lines are never taken (`cancelPlan` does that). */
  kinds?: readonly ("periodic" | "manual" | "recurring")[];
  reason?: string | null;
  /** The day the lines are taken back on, never before a line's own. Default today. */
  date?: string;
};

/** What `cancelPeriod` did. */
type CancelPeriodResult = {
  /** The reversals written. */
  reversed: Accrual[];
  /** Lines something was paid of: left as they are. */
  skipped: AccrualId[];
};

/** What `runPlans` takes: post the lines of `on_due` plans that fell due. */
type RunPlansInput = RateOptions &
  PostedAgain & {
    upTo: string;
    planIds?: readonly PlanId[];
  };

/** The document a plan is moved to (`movePlanSource`). */
type PlanSourceInput = {
  sourceType: string;
  sourceId: string;
  /** The plan's new name; default it keeps its own. */
  name?: string;
};

/** What `cancelPlan` did. */
type CancelPlanResult = {
  plan: PlanDetail;
  /** The reversals of the lines it had posted. */
  reversed: Accrual[];
};

/** What `saveRecurring` takes. */
type RecurringInput = {
  id?: RecurringId;
  version?: number;
  name: string;
  rule: CalendarRule;
  /** The account the occurrences are charged to; a change charges the later ones there. */
  accountId: AccountId;
  /** In the account's currency. */
  amount: Kurus;
  /** Default `active`. */
  status?: RunStatus;
  note?: string | null;
  /** Occurrences planned before this day are never charged; left out keeps what is set. */
  resumeOn?: string | null;
};

/** What `runRecurring` takes. */
type RunRecurringInput = RateOptions & {
  /** Occurrences on this day or before are charged. */
  asOf: string;
  recurringIds?: readonly RecurringId[];
};

/** A page of a list. */
type Page<T> = {
  rows: T[];
  total: number;
};

/** What `listAccruals` takes. */
type AccrualQuery = {
  accountId?: AccountId;
  planId?: PlanId;
  scheduleId?: ScheduleId;
  recurringId?: RecurringId;
  revenueItemId?: RevenueItemId;
  sourceType?: string;
  sourceId?: string;
  kind?: AccrualKind;
  /** By date, both included. */
  from?: string;
  to?: string;
  /** Include reversed lines and reversals. Default false. */
  includeReversed?: boolean;
  /** Default 1 000. */
  limit?: number;
  offset?: number;
};

/** What `listOverdue` takes. */
type OverdueQuery = {
  /** The day the lines are late on: a line due before it with something open. Default today. */
  asOf?: string;
  accountId?: AccountId;
  scheduleId?: ScheduleId;
  planId?: PlanId;
  sourceType?: string;
  sourceId?: string;
};

/** What `listPlans` takes. */
type PlanQuery = {
  accountId?: AccountId;
  sourceType?: string;
  sourceId?: string;
  status?: PlanStatus;
};

/** What `listSchedules` takes. */
type ScheduleQuery = {
  accountId?: AccountId;
  sourceType?: string;
  sourceId?: string;
  status?: RunStatus;
};

/** What `listRecurring` takes. */
type RecurringQuery = {
  accountId?: AccountId;
  status?: RunStatus;
};

/** What `saveRevenueItem` takes: a new item, or a change with `id` and `version`. */
type RevenueItemInput = {
  id?: RevenueItemId;
  version?: number;
  code?: string | null;
  name: string;
  kind?: string | null;
  vatPct?: Pct2 | null;
  lateRuleId?: LateRuleId | null;
  /** Default true. */
  isActive?: boolean;
  note?: string | null;
};

/** What `saveLateRule` takes: a new rule, or a change with `id` and `version`. */
type LateRuleInput = {
  id?: LateRuleId;
  version?: number;
  name: string;
  /** The account it is agreed with; not with `isGeneral`. */
  accountId?: AccountId | null;
  /** Default false. */
  isGeneral?: boolean;
  /** Default `monthly30`. */
  basis?: LateBasis;
  /** The late rate (`Pct2`), as the user gives it; 0 charges nothing. */
  ratePct: Pct2;
  /** Dated rates, their days increasing. Default none. */
  rates?: readonly LateRate[];
  /** Default 0. */
  graceDays?: number;
  /** The first day interest is counted for. Default the day the rule is first saved. */
  startsOn?: string;
  /** The early payment discount (`Pct2`). Default 0: none. */
  earlyPct?: Pct2;
  /** Default 0: up to the due date. */
  earlyMinDays?: number;
  revenueItemId?: RevenueItemId | null;
  /** Default true. */
  isActive?: boolean;
  note?: string | null;
};

/** Which debts late interest or a discount is worked out on. */
type ChargeScope = {
  accountId?: AccountId;
  /**
   * `accruals` (default): this module's own lines and, with the `planDebts` option, the lines of
   * the plans that post nothing. `account`: every debt of `accountId` (its invoices too).
   */
  scope?: "accruals" | "account";
};

/** What `previewLateCharges` takes. */
type LateChargesQuery = ChargeScope & {
  /** The day late interest is counted to. */
  asOf: string;
};

/** The late interest of one debt up to a day. */
type LateChargeLine = {
  accountId: AccountId;
  baseType: string;
  baseId: string;
  /** The debt's movement, or null for a line of a plan that posts nothing. */
  movementId: MovementId | null;
  reference: string;
  dueDate: string;
  daysLate: number;
  /** What is still open of the debt on the day. */
  open: Kurus;
  ruleId: LateRuleId;
  /** All the interest since it was last late under another rule or due date. */
  total: Kurus;
  /** What was charged (or waived) of it already. */
  charged: Kurus;
  /** What is left to charge. */
  amount: Kurus;
  currency: string;
};

/** The host's document that posts a charge itself (a late interest invoice). */
type DocumentRef = {
  type: string;
  id: string;
};

/** What `applyLateCharges` takes. */
type ApplyLateChargesInput = LateChargesQuery &
  RateOptions & {
    /** Only these debts of the preview (`baseId`). */
    baseIds?: readonly string[];
    /** The due date of the lines it posts. Default `asOf`. */
    dueDate?: string;
    /** Recorded only: this document of the host posts the debt. */
    document?: DocumentRef;
  };

/** What `previewEarlyDiscounts` takes. */
type EarlyDiscountsQuery = ChargeScope & {
  accountId: AccountId;
  /** The day of the payment. Default today. */
  paidOn?: string;
};

/** What paying one debt early would save. */
type EarlyDiscountLine = {
  baseType: string;
  baseId: string;
  movementId: MovementId;
  reference: string;
  dueDate: string;
  /** The last day the discount is given for. */
  lastDay: string;
  open: Kurus;
  discount: Kurus;
  /** What closes the debt with the discount: `open − discount`. */
  payable: Kurus;
  currency: string;
  ruleId: LateRuleId;
};

/** What `applyEarlyDiscount` takes: a payment already matched to the debt. */
type EarlyDiscountInput = {
  /** The debt's movement. */
  movementId: MovementId;
  /** The payment's movement. */
  paymentId: MovementId;
  /** Recorded only: this document of the host posts the credit. */
  document?: DocumentRef;
};

/** What `listCharges` takes. */
type ChargeQuery = {
  accountId?: AccountId;
  kind?: ChargeKind;
  status?: ChargeStatus;
  baseType?: string;
  baseId?: string;
  paymentId?: MovementId;
  document?: DocumentRef;
};

/** Which charges `reverseCharges` takes back: at least one of the first three is given. */
type ReverseChargesInput = {
  chargeIds?: readonly ChargeId[];
  /** The discounts a payment earned (the payment was taken back). */
  paymentId?: MovementId;
  /** The charges a document posted (the document was cancelled). */
  document?: DocumentRef;
  /** Late interest forgiven: its days are not charged again. Default false: they may be. */
  waive?: boolean;
  reason?: string | null;
  /**
   * The day the reversals are written on; a day before a line's own counts as the line's. Default
   * today.
   */
  date?: string;
};

/** What `postpone` takes. */
type PostponeInput = {
  /** A plan line, an accrual line, or a record of another package (an invoice, a cheque). */
  sourceType: string;
  sourceId: string;
  /** The day it is expected on from now on. */
  dueDate: string;
  /** Required for another package's record: its own due date. */
  currentDueDate?: string;
  /** At least 3 characters. */
  reason: string;
};

/** What `postponePlan` takes: `days` or `months`, not both. */
type PostponePlanInput = {
  planId: PlanId;
  days?: number;
  /** The same day of a later month, the last day of a shorter one. */
  months?: number;
  /** Only the lines expected on this day or later. Default every unpaid line. */
  from?: string;
  reason: string;
};

/** What `listPostponements` takes. */
type PostponementQuery = {
  sourceType?: string;
  sourceId?: string;
  /** By the day expected on now, both included. */
  from?: string;
  to?: string;
  /** With the ones replaced or taken back. Default false. */
  includePast?: boolean;
};

/**
 * What `changePlan` and `previewPlanChange` take: the unpaid part laid out anew. The lines asked for
 * add up to all that is unpaid (and `difference`); one with the day an open line is expected on and
 * its open amount is that line, left as it is.
 */
type PlanChangeInput = Pick<
  PlanInput,
  "count" | "firstDue" | "rule" | "dates" | "lines" | "method"
> & {
  planId: PlanId;
  date: string;
  /**
   * Added to what is unpaid (a financing charge) or, below zero, taken off it (interest dropped
   * for an early payment; all of it closes the plan with no new line). Default 0.
   */
  difference?: number;
};

/** What `previewPlanChange` answers. */
type PlanChangePreview = {
  /** What is unpaid of the plan. */
  carried: Kurus;
  /** What is open of the plan after the change: `carried + difference`. */
  total: Kurus;
  /** The lines that stay: one left as it is whole, any other by what was paid of it. */
  kept: Installment[];
  /** The lines written. */
  lines: PlanLine[];
};

/** What `listDueInstallments` takes. */
type DueInstallmentsQuery = {
  /** Lines expected on this day or before; left out: every open one. */
  to?: string;
  /** The day overdue is judged on. Default today. */
  asOf?: string;
  accountId?: AccountId;
  overdueOnly?: boolean;
};

/** An open plan line with its plan. */
type DueInstallment = InstallmentStanding & {
  accountId: AccountId;
  planName: string;
  currency: string;
  direction: Direction;
  sourceType: string | null;
  sourceId: string | null;
};

/** What `saveRecurringTask` takes: a new task, or a change with `id` and `version`. */
type RecurringTaskInput = {
  id?: RecurringTaskId;
  version?: number;
  kind: string;
  name: string;
  rule: CalendarRule;
  accountId?: AccountId | null;
  amount?: Kurus | null;
  /** Default the account's, else TRY. */
  currency?: string;
  /** Default null. */
  template?: JsonValue;
  /** Default `active`. */
  status?: RunStatus;
  note?: string | null;
  /** Occurrences planned before this day are never carried out; left out keeps what is set. */
  resumeOn?: string | null;
};

/** What `listRecurringTasks` takes. */
type RecurringTaskQuery = {
  kind?: string;
  accountId?: AccountId;
  status?: RunStatus;
};

/** What `runRecurringTasks` takes. */
type RunRecurringTasksInput = {
  /** Occurrences on this day or before are carried out. */
  asOf: string;
  taskIds?: readonly RecurringTaskId[];
};

/** What `runRecurringTasks` did. */
type RecurringTaskResult = {
  runs: RecurringRun[];
  /** Occurrences whose kind has no handler: they wait for one. */
  waiting: { taskId: RecurringTaskId; occurrenceKey: string }[];
};

/** What `listRecurringRuns` takes. */
type RecurringRunQuery = {
  taskId?: RecurringTaskId;
  resultType?: string;
  resultId?: string;
  /** By planned day, both included. */
  from?: string;
  to?: string;
};

/** What `setAttendanceLine` takes: `units × unitAmount` for one record and month. */
type AttendanceLineInput = {
  accountId: AccountId;
  /** `refund`: a credit (meals not eaten); `charge`: a debt (half days). */
  kind: AttendanceKind;
  sourceType: string;
  sourceId: string;
  /** `YYYY-MM`. */
  period: string;
  /** Days, at most the month's; 0 takes the line back. */
  units: number;
  /** A day's amount, in the account's currency. */
  unitAmount: Kurus;
  date: string;
  /** Default `date`. */
  dueDate?: string;
  /**
   * The day the line it replaces is taken back on; default (and never before) that line's own.
   * The new line is written on `date`.
   */
  reversedOn?: string;
  revenueItemId?: RevenueItemId | null;
  rate?: Rate6;
  rateDate?: string | null;
  description?: string | null;
};

/**
 * What the service tells the host (`onEvent`), in the transaction of the write, after it: a
 * throw undoes the write. An accrual line posted or reversed (every run and plan posts through
 * these), a plan made, changed, cancelled or whose lines were posted when due, late interest or
 * a discount applied or taken back, a due date postponed or restored, a recurring task carried
 * out.
 */
type BillingScheduleEvent =
  | { type: "accrual.posted"; accrual: Accrual }
  | { type: "accrual.reversed"; accrual: AccrualId; reversal: Accrual }
  | { type: "plan.created"; plan: PlanDetail }
  | { type: "plan.cancelled"; plan: PlanDetail }
  | { type: "plan.updated"; planId: PlanId }
  | { type: "plan.changed"; change: PlanChange; plan: PlanDetail }
  | { type: "charge.applied"; charge: Charge }
  | { type: "charge.reversed"; charge: Charge }
  | { type: "due.postponed"; postponement: Postponement }
  | { type: "due.restored"; postponement: Postponement }
  | { type: "recurring.ran"; run: RecurringRun; task: RecurringTask };

/** The service the screens and the engines call (`createBillingScheduleService`). */
type BillingScheduleApi = {
  getSchedule: (id: ScheduleId) => Schedule;
  listSchedules: (query?: ScheduleQuery) => Schedule[];
  getPlan: (id: PlanId) => PlanDetail;
  listPlans: (query?: PlanQuery) => PlanDetail[];
  getAccrual: (id: AccrualId) => Accrual;
  listAccruals: (query?: AccrualQuery) => Page<Accrual>;
  /** The live lines due before `asOf` that the ledger still has open, earliest due first. */
  listOverdue: (query?: OverdueQuery) => OverdueAccrual[];
  getRecurring: (id: RecurringId) => Recurring;
  listRecurring: (query?: RecurringQuery) => Recurring[];
  /** The lines a plan would have, without writing anything. */
  previewPlan: (input: PlanInput) => PlanLine[];
  previewSchedules: (input: RunSchedulesInput) => ScheduleRunLine[];
  getRevenueItem: (id: RevenueItemId) => RevenueItem;
  /** The items in Turkish order; the passive ones only when asked for. */
  listRevenueItems: (query?: { includeInactive?: boolean }) => RevenueItem[];
  getLateRule: (id: LateRuleId) => LateRule;
  listLateRules: () => LateRule[];
  /** The rule a debt follows: its account's, else its revenue item's, else the general one. */
  lateRuleFor: (query: {
    accountId: AccountId;
    revenueItemId?: RevenueItemId | null;
  }) => LateRule | null;
  /** The late interest not charged yet, debt by debt, without writing anything. */
  previewLateCharges: (query: LateChargesQuery) => LateChargeLine[];
  /** What each open debt of the account would save when paid on a day. */
  previewEarlyDiscounts: (query: EarlyDiscountsQuery) => EarlyDiscountLine[];
  listCharges: (query?: ChargeQuery) => Charge[];
  /** What was paid of a plan, line by line (the `planDebts` option for one that posts nothing). */
  getPlanStanding: (id: PlanId, options?: { asOf?: string }) => PlanStanding;
  /** The open lines of the active plans, earliest first, whether they are posted or not. */
  listDueInstallments: (query?: DueInstallmentsQuery) => DueInstallment[];
  /** A plan's changes, the first one first. */
  listPlanChanges: (planId: PlanId) => PlanChange[];
  previewPlanChange: (input: PlanChangeInput) => PlanChangePreview;
  /** The postponements in force, or a record's whole history (`includePast`). */
  listPostponements: (query?: PostponementQuery) => Postponement[];
  getRecurringTask: (id: RecurringTaskId) => RecurringTask;
  listRecurringTasks: (query?: RecurringTaskQuery) => RecurringTask[];
  listRecurringRuns: (query?: RecurringRunQuery) => RecurringRun[];
  saveSchedule: (input: ScheduleInput) => Schedule;
  removeSchedule: (id: ScheduleId, version: number) => void;
  saveRecurring: (input: RecurringInput) => Recurring;
  removeRecurring: (id: RecurringId, version: number) => void;
  createPlan: (input: PlanInput) => PlanDetail;
  /**
   * Cancels a plan nothing was paid of: its posted lines are reversed, its waiting lines
   * cancelled. A plan with a paid line is refused (`planPaid`); its lines are reversed one by one.
   * `date` is the day the lines are taken back on, never before a line's own; default today.
   */
  cancelPlan: (
    id: PlanId,
    version: number,
    reason?: string | null,
    date?: string
  ) => CancelPlanResult;
  /**
   * Moves a plan to another document (a sale's invoice was cancelled and issued anew): the plan and
   * every accrual line of it, the reversed ones, those a plan change wrote and its lines' late
   * interest and discounts included, name the new source, and the plan takes `name` when it is
   * given. The ledger's movements, the due dates, what is paid, the postponements and the plan's
   * changes stay as they are. A plan that is there already is answered as it is; a cancelled one is
   * refused (`planNotActive`), one that names no document too (`planWithoutSource`).
   */
  movePlanSource: (
    id: PlanId,
    version: number,
    input: PlanSourceInput
  ) => PlanDetail;
  accrue: (input: AccrualInput) => Accrual;
  /**
   * Posts the opposite of a line and of the interest and discounts on it. `date` is the day they
   * are taken back on, never before a line's own; default today.
   */
  reverseAccrual: (
    id: AccrualId,
    reason?: string | null,
    date?: string
  ) => Accrual;
  runSchedules: (input: RunSchedulesInput) => RunResult;
  runPlans: (input: RunPlansInput) => RunResult;
  runRecurring: (input: RunRecurringInput) => RunResult;
  /** Takes back a billing period's lines nothing was paid of (dönem iptali). */
  cancelPeriod: (input: CancelPeriodInput) => CancelPeriodResult;
  saveRevenueItem: (input: RevenueItemInput) => RevenueItem;
  removeRevenueItem: (id: RevenueItemId, version: number) => void;
  saveLateRule: (input: LateRuleInput) => LateRule;
  removeLateRule: (id: LateRuleId, version: number) => void;
  /** Charges what `previewLateCharges` shows; the same day again charges nothing more. */
  applyLateCharges: (input: ApplyLateChargesInput) => Charge[];
  /** Gives the discount a payment earned on a debt it is matched to, once per payment. */
  applyEarlyDiscount: (input: EarlyDiscountInput) => Charge;
  reverseCharges: (input: ReverseChargesInput) => Charge[];
  /** Moves an unpaid due date to a later day; the record itself is not changed. */
  postpone: (input: PostponeInput) => Postponement;
  /** Postpones a plan's unpaid lines together. */
  postponePlan: (input: PostponePlanInput) => Postponement[];
  /** Takes the postponement in force back: the day before it is expected again. */
  undoPostponement: (id: PostponementId, version: number) => void;
  /**
   * Lays the unpaid part of a plan out anew: a paid line stays as it is, a part-paid one stays
   * by what was paid, the rest goes to the new lines. An open line asked for as it is, by its day
   * and its open amount, is not written at all. Everything else is written on the change's day:
   * what the account owed on the days before stays as it was.
   */
  changePlan: (
    input: PlanChangeInput & RateOptions & { version: number; reason: string }
  ) => PlanChange;
  /** Takes the plan's latest change back while nothing of its new lines is paid. */
  undoPlanChange: (id: PlanChangeId, reason?: string | null) => PlanChange;
  saveRecurringTask: (input: RecurringTaskInput) => RecurringTask;
  removeRecurringTask: (id: RecurringTaskId, version: number) => void;
  /** Carries out every occurrence not carried out yet, also the ones a closed program missed. */
  runRecurringTasks: (input: RunRecurringTasksInput) => RecurringTaskResult;
  /** Forgets an occurrence carried out: the next run carries it out again. */
  undoRecurringRun: (id: RecurringRunId, version: number) => void;
  /** Sets a record's attendance line of one month; the same days again change nothing. */
  setAttendanceLine: (input: AttendanceLineInput) => Accrual | null;
};

/** The service's method names. */
type BillingScheduleMethod = keyof BillingScheduleApi;

/** The service as a screen reaches it across a process: every method answers a promise. */
type BillingScheduleClient = ServiceClient<
  BillingScheduleApi,
  BillingScheduleMethod
>;

export type {
  AccrualInput,
  AccrualQuery,
  ApplyLateChargesInput,
  AttendanceLineInput,
  BillingScheduleApi,
  BillingScheduleClient,
  BillingScheduleEvent,
  BillingScheduleMethod,
  CancelPeriodInput,
  CancelPeriodResult,
  CancelPlanResult,
  PlanSourceInput,
  ChargeQuery,
  ChargeScope,
  DocumentRef,
  DueInstallment,
  DueInstallmentsQuery,
  EarlyDiscountInput,
  EarlyDiscountLine,
  EarlyDiscountsQuery,
  LateChargeLine,
  LateChargesQuery,
  LateRuleInput,
  OverdueQuery,
  Page,
  PlanChangeInput,
  PlanChangePreview,
  PlanInput,
  PlanLine,
  PlanLineInput,
  PlanQuery,
  PostponeInput,
  PostponePlanInput,
  PostponementQuery,
  RateOptions,
  RecurringInput,
  RecurringQuery,
  RecurringRunQuery,
  RecurringTaskInput,
  RecurringTaskQuery,
  RecurringTaskResult,
  RevenueItemInput,
  ReverseChargesInput,
  RunPlansInput,
  RunRecurringInput,
  RunRecurringTasksInput,
  RunResult,
  RunSchedulesInput,
  ScheduleInput,
  ScheduleQuery,
  ScheduleRunLine,
};
