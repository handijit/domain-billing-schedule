import { describe, expect, test } from "vitest";

import * as pure from "../lib/index";
import * as sqlite from "../lib/sqlite";

const names = (module: object): string[] => Object.keys(module).sort();

// The sentinel of the public contract: a name that appears or disappears here is a release
// decision (minor or major), never an accident.
describe("the public API", () => {
  test("sentinel: the pure entry exports exactly its documented names", () => {
    expect(names(pure)).toEqual(
      [
        "ACCRUAL_SOURCE_TYPE",
        "ACCRUE_MODES",
        "ATTENDANCE_KINDS",
        "BILLING_SCHEDULE_API_METHODS",
        "BILLING_SCHEDULE_ERROR_REVIVERS",
        "BILLING_SCHEDULE_MOVEMENT_KINDS",
        "BILLING_SCHEDULE_RECORD_TYPES",
        "BILLING_SCHEDULE_REFUSAL_CODES",
        "BILLING_SCHEDULE_TEXTS",
        "BILLING_SCHEDULE_WRITE_METHODS",
        "BUSINESS_DAY_RULES",
        "BillingScheduleError",
        "DIRECTIONS",
        "LAST_DAY",
        "LATE_BASES",
        "MAX_DAYS",
        "MAX_INSTALLMENTS",
        "MAX_RATE_PCT",
        "PLAN_KINDS",
        "PLAN_METHODS",
        "PRORATIONS",
        "RUN_STATUSES",
        "asBillingScheduleClient",
        "billingScheduleError",
        "coveredDays",
        "createBillingScheduleClient",
        "createBillingScheduleDispatcher",
        "daysIn",
        "earlyDiscount",
        "fieldErrorsOf",
        "fillText",
        "hasErrors",
        "inHolidayCalendar",
        "isBillingScheduleError",
        "isPeriodRule",
        "lastEarlyDay",
        "lateCharge",
        "lineDates",
        "mergeBillingScheduleTexts",
        "monthlyRule",
        "paidEarlyDiscount",
        "periodsBetween",
        "planLines",
        "prorate",
        "resumeDay",
        "reviveBillingScheduleError",
        "rollDue",
        "sameOccurrences",
        "spreadPayments",
        "toFieldIssues",
        "validateAccrualInput",
        "validateAttendanceLineInput",
        "validateCancelPeriodInput",
        "validateLateRuleInput",
        "validatePlanChangeInput",
        "validatePlanInput",
        "validatePlanSource",
        "validatePostponeInput",
        "validatePostponePlanInput",
        "validateRecurringInput",
        "validateRecurringTaskInput",
        "validateRevenueItemInput",
        "validateScheduleInput",
      ].sort()
    );
  });

  test("sentinel: the sqlite entry exports exactly its documented names", () => {
    expect(names(sqlite)).toEqual(
      [
        "BILLING_SCHEDULE_MODULE",
        "BILLING_SCHEDULE_SCHEMA_SQL",
        "BILLING_SCHEDULE_SCHEMA_STEPS",
        "BILLING_SCHEDULE_SCHEMA_VERSION",
        "BILLING_SCHEDULE_TABLES",
        "billingScheduleSchemaVersion",
        "createBillingScheduleService",
        "migrateBillingScheduleSchema",
      ].sort()
    );
  });

  test("the fixed lists", () => {
    expect(pure.PLAN_KINDS).toEqual(["installment", "contract", "other"]);
    expect(pure.PLAN_METHODS).toEqual(["equal", "manual"]);
    expect(pure.BILLING_SCHEDULE_MOVEMENT_KINDS).toEqual([
      "accrual",
      "installment",
    ]);
    expect(pure.ACCRUAL_SOURCE_TYPE).toBe("billingschedule.accrual");
    expect(pure.BILLING_SCHEDULE_RECORD_TYPES.accrual).toBe(
      pure.ACCRUAL_SOURCE_TYPE
    );
    for (const list of [
      pure.ACCRUE_MODES,
      pure.ATTENDANCE_KINDS,
      pure.LATE_BASES,
      pure.BUSINESS_DAY_RULES,
      pure.DIRECTIONS,
      pure.PRORATIONS,
      pure.RUN_STATUSES,
      pure.BILLING_SCHEDULE_RECORD_TYPES,
      pure.BILLING_SCHEDULE_API_METHODS,
    ])
      expect(Object.isFrozen(list)).toBe(true);
    expect([pure.MAX_DAYS, pure.MAX_INSTALLMENTS, pure.MAX_RATE_PCT]).toEqual([
      3650, 600, 100_000,
    ]);
  });
});
