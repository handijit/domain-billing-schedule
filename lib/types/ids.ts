import type { Id } from "@handijitcom/data";

// The module's record ids: UUIDv7 text (ORTAK §3), branded by record type so one kind of id is
// never passed where another is expected. A party account and a ledger movement are
// `@handijitcom/domain-party`'s `AccountId` and `MovementId`.

/** A periodic charge (dönemsel borçlandırma, `billingschedule_schedule`). */
type ScheduleId = Id<"billingschedule.schedule">;
/** A payment plan (ödeme planı, `billingschedule_plan`). */
type PlanId = Id<"billingschedule.plan">;
/** A line of a payment plan (taksit, `billingschedule_installment`). */
type InstallmentId = Id<"billingschedule.installment">;
/** An accrual line posted to the party ledger (tahakkuk, `billingschedule_accrual`). */
type AccrualId = Id<"billingschedule.accrual">;
/** A recurring charge (tekrarlayan tahakkuk, `billingschedule_recurring`). */
type RecurringId = Id<"billingschedule.recurring">;

/** What a charge is for (gelir kalemi, `billingschedule_revenue_item`). */
type RevenueItemId = Id<"billingschedule.revenue_item">;
/** A late payment and early payment rule (`billingschedule_late_rule`). */
type LateRuleId = Id<"billingschedule.late_rule">;
/** Late interest charged, or an early payment discount given (`billingschedule_charge`). */
type ChargeId = Id<"billingschedule.charge">;
/** A postponed due date (erteleme, `billingschedule_due_override`). */
type PostponementId = Id<"billingschedule.due_override">;
/** A change of a payment plan (`billingschedule_plan_change`). */
type PlanChangeId = Id<"billingschedule.plan_change">;
/** A recurring task the host carries out (`billingschedule_recurring_task`). */
type RecurringTaskId = Id<"billingschedule.recurring_task">;
/** An occurrence of a recurring task carried out (`billingschedule_recurring_run`). */
type RecurringRunId = Id<"billingschedule.recurring_run">;

export type {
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
};
