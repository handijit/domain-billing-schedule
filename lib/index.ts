// The pure entry: the module's lists, texts and errors, the checks of every input, the
// arithmetic (proration, a schedule's periods, a plan's lines) and the bridge a screen reaches
// the service with. It loads in every process and keeps no day rules of its own:
// `@handijitcom/date` counts the days, `@handijitcom/decimal` rounds and splits the kuruş,
// `@handijitcom/tr-codes` knows the holidays, `@handijitcom/recurrence` gives the periods and
// `@handijitcom/data` gives its error class and id checks.
export {
  asBillingScheduleClient,
  BILLING_SCHEDULE_API_METHODS,
  BILLING_SCHEDULE_ERROR_REVIVERS,
  BILLING_SCHEDULE_WRITE_METHODS,
  createBillingScheduleClient,
  createBillingScheduleDispatcher,
} from "./shared/api-methods";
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
} from "./shared/constants";
export {
  BILLING_SCHEDULE_REFUSAL_CODES,
  BillingScheduleError,
  billingScheduleError,
  fieldErrorsOf,
  hasErrors,
  isBillingScheduleError,
  reviveBillingScheduleError,
  toFieldIssues,
} from "./shared/errors";
export type {
  BillingScheduleErrorCode,
  BillingScheduleRefusal,
  FieldErrors,
} from "./shared/errors";
export {
  earlyDiscount,
  lastEarlyDay,
  lateCharge,
  paidEarlyDiscount,
} from "./shared/late";
export type { DatedPayment, LateCharge, LateChargeInput } from "./shared/late";
export {
  coveredDays,
  daysIn,
  inHolidayCalendar,
  isPeriodRule,
  LAST_DAY,
  lineDates,
  monthlyRule,
  periodsBetween,
  planLines,
  prorate,
  resumeDay,
  rollDue,
  sameOccurrences,
  spreadPayments,
} from "./shared/rules";
export type { PayableLine, Period, PlanLinesInput } from "./shared/rules";
export {
  BILLING_SCHEDULE_TEXTS,
  fillText,
  mergeBillingScheduleTexts,
} from "./shared/texts";
export type {
  BillingScheduleTextOverrides,
  BillingScheduleTexts,
} from "./shared/texts";
export {
  validateAccrualInput,
  validateAttendanceLineInput,
  validateCancelPeriodInput,
  validateLateRuleInput,
  validatePlanChangeInput,
  validatePlanInput,
  validatePlanSource,
  validatePostponeInput,
  validatePostponePlanInput,
  validateRecurringInput,
  validateRecurringTaskInput,
  validateRevenueItemInput,
  validateScheduleInput,
} from "./shared/validation";
export type * from "./types/api";
export type * from "./types/ids";
export type * from "./types/model";
