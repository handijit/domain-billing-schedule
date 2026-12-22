import type {
  AccrueMode,
  AttendanceKind,
  BusinessDayRule,
  Direction,
  LateBasis,
  PlanKind,
  PlanMethod,
  Proration,
  RunStatus,
} from "../types/model";

/** What a payment plan is for. */
const PLAN_KINDS: readonly PlanKind[] = Object.freeze([
  "installment",
  "contract",
  "other",
]);

/** How a plan's lines are worked out. */
const PLAN_METHODS: readonly PlanMethod[] = Object.freeze(["equal", "manual"]);

/** When a plan's lines are posted. */
const ACCRUE_MODES: readonly AccrueMode[] = Object.freeze([
  "on_create",
  "on_due",
  "none",
]);

/** Who owes. */
const DIRECTIONS: readonly Direction[] = Object.freeze([
  "receivable",
  "payable",
]);

/** What a due date on a holiday does. */
const BUSINESS_DAY_RULES: readonly BusinessDayRule[] = Object.freeze([
  "none",
  "forward",
  "backward",
]);

/** How a partly covered period is charged. */
const PRORATIONS: readonly Proration[] = Object.freeze(["none", "daily"]);

/** Where a schedule or a recurring charge stands. */
const RUN_STATUSES: readonly RunStatus[] = Object.freeze([
  "active",
  "paused",
  "ended",
]);

/** How late interest is counted. */
const LATE_BASES: readonly LateBasis[] = Object.freeze([
  "monthly30",
  "annual365",
  "annual360",
]);

/** The attendance lines: a credit for days not attended, a charge for days attended. */
const ATTENDANCE_KINDS: readonly AttendanceKind[] = Object.freeze([
  "refund",
  "charge",
]);

/** The highest late rate, `Pct2`: 1 000 %. */
const MAX_RATE_PCT = 100_000;

/**
 * The party ledger movement kinds this module posts with, besides `@handijitcom/domain-party`'s
 * own: the host passes them to `createPartyStore({ kinds })`. A schedule's, a recurring charge's
 * and a hand-made line are `accrual`, a plan line `installment`.
 */
const BILLING_SCHEDULE_MOVEMENT_KINDS: readonly string[] = Object.freeze([
  "accrual",
  "installment",
]);

/** The `source_type` of every party ledger movement this module posts (data contract §7.2). */
const ACCRUAL_SOURCE_TYPE = "billingschedule.accrual";

/**
 * The record types of the module (`<short name>.<entity>`, ORTAK §2), for a polymorphic
 * reference from another package, and the source of a recurring charge's lines.
 */
const BILLING_SCHEDULE_RECORD_TYPES = Object.freeze({
  schedule: "billingschedule.schedule",
  plan: "billingschedule.plan",
  installment: "billingschedule.installment",
  accrual: ACCRUAL_SOURCE_TYPE,
  recurring: "billingschedule.recurring",
  revenueItem: "billingschedule.revenue_item",
  lateRule: "billingschedule.late_rule",
  charge: "billingschedule.charge",
  postponement: "billingschedule.due_override",
  planChange: "billingschedule.plan_change",
  recurringTask: "billingschedule.recurring_task",
  recurringRun: "billingschedule.recurring_run",
} as const);

/** The longest plan, in lines: fifty years of monthly instalments. */
const MAX_INSTALLMENTS = 600;

/** The longest due offset, in days. */
const MAX_DAYS = 3650;

export {
  ACCRUAL_SOURCE_TYPE,
  ACCRUE_MODES,
  ATTENDANCE_KINDS,
  BILLING_SCHEDULE_MOVEMENT_KINDS,
  BILLING_SCHEDULE_RECORD_TYPES,
  BUSINESS_DAY_RULES,
  DIRECTIONS,
  LATE_BASES,
  MAX_DAYS,
  MAX_INSTALLMENTS,
  MAX_RATE_PCT,
  PLAN_KINDS,
  PLAN_METHODS,
  PRORATIONS,
  RUN_STATUSES,
};
