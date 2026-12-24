import {
  createLocalClient,
  createServiceClient,
  createServiceDispatcher,
} from "@handijitcom/data";
import type { ServiceDispatcher, ServiceInvoke } from "@handijitcom/data";

import type {
  BillingScheduleApi,
  BillingScheduleClient,
  BillingScheduleMethod,
} from "../types/api";
import { reviveBillingScheduleError } from "./errors";

/**
 * Every method of `BillingScheduleApi`, for the data process's bridge (`@handijitcom/data`'s
 * service client and dispatcher). Reads first, then writes; `BILLING_SCHEDULE_WRITE_METHODS`
 * names the writes, which a read-only (expired) program refuses.
 */
const BILLING_SCHEDULE_API_METHODS: readonly BillingScheduleMethod[] =
  Object.freeze([
    "getSchedule",
    "listSchedules",
    "getPlan",
    "listPlans",
    "getAccrual",
    "listAccruals",
    "listOverdue",
    "getRecurring",
    "listRecurring",
    "previewPlan",
    "previewSchedules",
    "getRevenueItem",
    "listRevenueItems",
    "getLateRule",
    "listLateRules",
    "lateRuleFor",
    "previewLateCharges",
    "previewEarlyDiscounts",
    "listCharges",
    "getPlanStanding",
    "listDueInstallments",
    "listPlanChanges",
    "previewPlanChange",
    "listPostponements",
    "getRecurringTask",
    "listRecurringTasks",
    "listRecurringRuns",
    "saveSchedule",
    "removeSchedule",
    "saveRecurring",
    "removeRecurring",
    "createPlan",
    "cancelPlan",
    "movePlanSource",
    "accrue",
    "reverseAccrual",
    "runSchedules",
    "runPlans",
    "runRecurring",
    "cancelPeriod",
    "saveRevenueItem",
    "removeRevenueItem",
    "saveLateRule",
    "removeLateRule",
    "applyLateCharges",
    "applyEarlyDiscount",
    "reverseCharges",
    "postpone",
    "postponePlan",
    "undoPostponement",
    "changePlan",
    "undoPlanChange",
    "saveRecurringTask",
    "removeRecurringTask",
    "runRecurringTasks",
    "undoRecurringRun",
    "setAttendanceLine",
  ]);

/** The methods that write. */
const BILLING_SCHEDULE_WRITE_METHODS: readonly BillingScheduleMethod[] =
  Object.freeze(
    BILLING_SCHEDULE_API_METHODS.slice(
      BILLING_SCHEDULE_API_METHODS.indexOf("saveSchedule")
    )
  );

/** The error revivers of the module's client: a `BillingScheduleError` comes back as one. */
const BILLING_SCHEDULE_ERROR_REVIVERS = Object.freeze({
  BillingScheduleError: reviveBillingScheduleError,
});

/**
 * The renderer's half of the bridge: `BillingScheduleClient` over the program's `invoke` (one
 * IPC channel that carries the method's name and arguments). A refusal comes back as a
 * `BillingScheduleError` with its code, fields and details; a stale version as data's
 * `DataError` (`VERSION_CONFLICT`).
 */
const createBillingScheduleClient = (
  invoke: ServiceInvoke
): BillingScheduleClient =>
  createServiceClient<BillingScheduleApi, BillingScheduleMethod>({
    methods: BILLING_SCHEDULE_API_METHODS,
    invoke,
    errors: BILLING_SCHEDULE_ERROR_REVIVERS,
  });

/**
 * The data process's half: answers a `BillingScheduleClient`'s calls with the service, refuses
 * the writes while `readOnly()` is true (a license that is revoked,
 * expired or released), and sends every
 * refusal as plain data so its code and fields cross the process.
 */
const createBillingScheduleDispatcher = (
  service: BillingScheduleApi,
  { readOnly }: { readOnly?: () => boolean } = {}
): ServiceDispatcher =>
  createServiceDispatcher<BillingScheduleApi, BillingScheduleMethod, undefined>(
    {
      methods: BILLING_SCHEDULE_API_METHODS,
      service,
      writes: BILLING_SCHEDULE_WRITE_METHODS,
      ...(readOnly === undefined ? {} : { readOnly }),
    }
  );

/**
 * The service as a screen calls it, in one process (`@handijitcom/data`'s local client): every
 * call goes through the dispatcher and a structured clone, as an IPC round trip makes it. For
 * tests, stories and a single-process host; `readOnly` refuses the writes.
 */
const asBillingScheduleClient = (
  service: BillingScheduleApi,
  { readOnly }: { readOnly?: () => boolean } = {}
): BillingScheduleClient =>
  createLocalClient<BillingScheduleApi, BillingScheduleMethod>({
    methods: BILLING_SCHEDULE_API_METHODS,
    service,
    writes: BILLING_SCHEDULE_WRITE_METHODS,
    errors: BILLING_SCHEDULE_ERROR_REVIVERS,
    ...(readOnly === undefined ? {} : { readOnly }),
  });

export {
  asBillingScheduleClient,
  BILLING_SCHEDULE_API_METHODS,
  BILLING_SCHEDULE_ERROR_REVIVERS,
  BILLING_SCHEDULE_WRITE_METHODS,
  createBillingScheduleClient,
  createBillingScheduleDispatcher,
};
