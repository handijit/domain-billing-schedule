import type { DataContext } from "@handijitcom/data/sqlite";
import type { BillingScheduleApi } from "@handijitcom/domain-billing-schedule";

import { createAccountMerge } from "./account-merge";
import type { MovePartyAccount } from "./account-merge";
import { createAccruals } from "./accruals";
import { createAttendance } from "./attendance";
import { createCatalog } from "./catalog";
import { createCharges } from "./charges";
import { createContext } from "./context";
import type { BillingScheduleServiceOptions } from "./context";
import { createPlanChanges } from "./plan-changes";
import { createPlanParts } from "./plan-lines";
import { createPlans } from "./plans";
import { createPostponements } from "./postponements";
import { createRecurring } from "./recurring";
import { createRecurringTasks } from "./recurring-tasks";
import { createSchedules } from "./schedules";
import { createStandings } from "./standing";

/**
 * The billing schedule business layer over the host's data context, where the database is (the
 * data process): periodic charges, payment plans with their changes and postponements, recurring
 * charges and tasks, late interest and early payment discounts, attendance lines and lines by
 * hand, each posted to the party ledger once, and their reversal. Every write runs in the
 * context's transaction.
 */
type BillingScheduleService = BillingScheduleApi & {
  /**
   * Moves this module's records of a merged party account to the one that stays: hand it to
   * `createPartyStore`'s `onAccountMerge`. Answers the rows moved per `table.column`. Only for
   * the data process; a screen does not reach it.
   */
  movePartyAccount: MovePartyAccount;
};

/** Makes the service (see `BillingScheduleServiceOptions` for the ledger the host binds). */
const createBillingScheduleService = (
  data: DataContext,
  options: BillingScheduleServiceOptions
): BillingScheduleService => {
  const ctx = createContext(data, options);
  const parts = createPlanParts(ctx);
  const standings = createStandings(ctx, parts);
  const catalog = createCatalog(ctx);
  const { isPaid, takeBack, takeBackOf, settleLine, ...charges } =
    createCharges(ctx, catalog, parts, standings);
  const chargeBook = { isPaid, takeBack, takeBackOf, settleLine };
  const { getPlanStanding, listDueInstallments } = standings;
  return {
    ...createSchedules(ctx),
    ...createPlans(ctx, parts, chargeBook),
    ...createPlanChanges(ctx, parts, standings, chargeBook),
    ...createPostponements(ctx, parts, standings),
    ...createRecurring(ctx),
    ...createRecurringTasks(ctx),
    ...createAccruals(ctx, chargeBook),
    ...createAttendance(ctx, chargeBook),
    ...catalog,
    ...charges,
    getPlanStanding,
    listDueInstallments,
    movePartyAccount: createAccountMerge(ctx),
  };
};

export { createBillingScheduleService };
export type { BillingScheduleService };
