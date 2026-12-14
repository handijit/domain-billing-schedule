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

export type { AccrualId, InstallmentId, PlanId, RecurringId, ScheduleId };
