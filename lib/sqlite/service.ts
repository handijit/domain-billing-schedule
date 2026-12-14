import type { DataContext } from "@handijitcom/data/sqlite";
import type { BillingScheduleApi } from "@handijitcom/domain-billing-schedule";

import { createAccruals } from "./accruals";
import { createContext } from "./context";
import type { BillingScheduleServiceOptions } from "./context";
import { createPlans } from "./plans";
import { createRecurring } from "./recurring";
import { createSchedules } from "./schedules";

/**
 * The billing schedule business layer over the host's data context, where the database is (the
 * data process): periodic charges, payment plans, recurring charges and lines by hand, each
 * posted to the party ledger once, their reversal and a period's cancellation. Every write runs
 * in the context's transaction.
 */
type BillingScheduleService = BillingScheduleApi;

/** Makes the service (see `BillingScheduleServiceOptions` for the ledger the host binds). */
const createBillingScheduleService = (
  data: DataContext,
  options: BillingScheduleServiceOptions
): BillingScheduleService => {
  const ctx = createContext(data, options);
  return {
    ...createSchedules(ctx),
    ...createPlans(ctx),
    ...createRecurring(ctx),
    ...createAccruals(ctx),
  };
};

export { createBillingScheduleService };
export type { BillingScheduleService };
