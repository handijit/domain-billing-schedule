import type { ServiceClient } from "@handijitcom/data";
import type { Kurus, Rate6 } from "@handijitcom/decimal";
import type { AccountId } from "@handijitcom/domain-party";
import type { CalendarRule } from "@handijitcom/recurrence";

import type { AccrualId, PlanId, RecurringId, ScheduleId } from "./ids";
import type {
  Accrual,
  AccrualKind,
  AccrualSide,
  AccrueMode,
  BusinessDayRule,
  Direction,
  OverdueAccrual,
  PlanDetail,
  PlanKind,
  PlanMethod,
  PlanStatus,
  Proration,
  Recurring,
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
   * `source:<type>:<id>:<period>` (one charge per record and period).
   */
  key?: string | null;
  sourceType?: string | null;
  sourceId?: string | null;
  /** Default `debit`: the account owes. */
  side?: AccrualSide;
  rate?: Rate6;
  rateDate?: string | null;
  reference?: string;
  description?: string | null;
};

/** What `runSchedules` and `previewSchedules` take. */
type RunSchedulesInput = RateOptions & {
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
};

/** What `cancelPeriod` did. */
type CancelPeriodResult = {
  /** The reversals written. */
  reversed: Accrual[];
  /** Lines something was paid of: left as they are. */
  skipped: AccrualId[];
};

/** What `runPlans` takes: post the lines of `on_due` plans that fell due. */
type RunPlansInput = RateOptions & {
  upTo: string;
  planIds?: readonly PlanId[];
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

/**
 * What the service tells the host (`onEvent`), in the transaction of the write, after it: a
 * throw undoes the write. An accrual line posted or reversed (every run and plan posts through
 * these), a plan made, cancelled or whose lines were posted when due.
 */
type BillingScheduleEvent =
  | { type: "accrual.posted"; accrual: Accrual }
  | { type: "accrual.reversed"; accrual: AccrualId; reversal: Accrual }
  | { type: "plan.created"; plan: PlanDetail }
  | { type: "plan.cancelled"; plan: PlanDetail }
  | { type: "plan.updated"; planId: PlanId };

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
  saveSchedule: (input: ScheduleInput) => Schedule;
  removeSchedule: (id: ScheduleId, version: number) => void;
  saveRecurring: (input: RecurringInput) => Recurring;
  removeRecurring: (id: RecurringId, version: number) => void;
  createPlan: (input: PlanInput) => PlanDetail;
  /**
   * Cancels a plan nothing was paid of: its posted lines are reversed, its waiting lines
   * cancelled. A plan with a paid line is refused (`planPaid`); its lines are reversed one by one.
   */
  cancelPlan: (
    id: PlanId,
    version: number,
    reason?: string | null
  ) => CancelPlanResult;
  accrue: (input: AccrualInput) => Accrual;
  reverseAccrual: (id: AccrualId, reason?: string | null) => Accrual;
  runSchedules: (input: RunSchedulesInput) => RunResult;
  runPlans: (input: RunPlansInput) => RunResult;
  runRecurring: (input: RunRecurringInput) => RunResult;
  /** Takes back a billing period's lines nothing was paid of (dönem iptali). */
  cancelPeriod: (input: CancelPeriodInput) => CancelPeriodResult;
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
  BillingScheduleApi,
  BillingScheduleClient,
  BillingScheduleEvent,
  BillingScheduleMethod,
  CancelPeriodInput,
  CancelPeriodResult,
  CancelPlanResult,
  OverdueQuery,
  Page,
  PlanInput,
  PlanLine,
  PlanLineInput,
  PlanQuery,
  RateOptions,
  RecurringInput,
  RecurringQuery,
  RunPlansInput,
  RunRecurringInput,
  RunResult,
  RunSchedulesInput,
  ScheduleInput,
  ScheduleQuery,
  ScheduleRunLine,
};
