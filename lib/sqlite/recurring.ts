import type { Row } from "@handijitcom/data";
import { addDays } from "@handijitcom/date";
import {
  LAST_DAY,
  validateRecurringInput,
} from "@handijitcom/domain-billing-schedule";
import type {
  Accrual,
  BillingScheduleApi,
  Recurring,
  RecurringId,
  RecurringInput,
  RecurringQuery,
  RunRecurringInput,
  RunResult,
} from "@handijitcom/domain-billing-schedule";
import { occurrencesBetween, ruleToJson } from "@handijitcom/recurrence";
import type { Occurrence } from "@handijitcom/recurrence";
import { sortKeyTr } from "@handijitcom/tr";

import type { Context } from "./context";
import { toRecurring } from "./rows";

// Recurring charges: each occurrence of the rule from the day after the latest one charged up
// to the run's day is charged once, under the key `recurring:<id>:<occurrence key>`. An
// occurrence charged and later reversed stays charged: a run never charges it again.

type RecurringPart = Pick<
  BillingScheduleApi,
  | "getRecurring"
  | "listRecurring"
  | "saveRecurring"
  | "removeRecurring"
  | "runRecurring"
>;

const createRecurring = (ctx: Context): RecurringPart => {
  const { stores, texts } = ctx;

  /**
   * The first day a run looks from: the day after the latest occurrence charged (its key ends
   * with the occurrence's planned day), else the rule's start.
   */
  const cursorOf = (row: Row): string => {
    const last = ctx.get<{ key: string | null }>(
      `SELECT max(accrual_key) AS key FROM billingschedule_accrual
        WHERE recurring_id = ? AND reversal_of IS NULL`,
      row.id as string
    )?.key;
    const recurring = toRecurring(row, null);
    return last === null || last === undefined
      ? recurring.rule.start
      : addDays(last.slice(last.lastIndexOf(":") + 1), 1);
  };

  /** A rule's occurrences, a rule that cannot give them refused as the form's error. */
  const occurrencesOf = (
    recurring: Recurring,
    from: string,
    to: string,
    limit: number
  ): Occurrence[] => {
    try {
      return occurrencesBetween(recurring.rule, from, to, { limit });
    } catch (error) {
      return ctx.fail("invalid", {}, { rule: (error as Error).message });
    }
  };

  /** A charge with its next occurrence not charged yet (none unless it is active). */
  const withNextOn = (row: Row): Recurring => {
    const recurring = toRecurring(row, null);
    if (recurring.status !== "active") return recurring;
    const [next] = occurrencesOf(recurring, cursorOf(row), LAST_DAY, 1);
    return toRecurring(row, next?.date ?? null);
  };

  const getRecurring = (id: RecurringId): Recurring =>
    withNextOn(ctx.found(stores.recurring.get(id), "recurring"));

  const listRecurring = (query: RecurringQuery = {}): Recurring[] => {
    const where: string[] = [];
    const params: string[] = [];
    for (const [column, value] of [
      ["account_id", query.accountId],
      ["status", query.status],
    ] as const) {
      if (value === undefined) continue;
      where.push(`${column} = ?`);
      params.push(value);
    }
    return stores.recurring
      .list({
        ...(where.length === 0 ? {} : { where: where.join(" AND "), params }),
        orderBy: "name_sort, id",
      })
      .map(withNextOn);
  };

  const saveRecurring = (input: RecurringInput): Recurring =>
    ctx.tx(() => {
      ctx.invalid(validateRecurringInput(input, texts));
      if (input.id !== undefined)
        ctx.found(stores.recurring.get(input.id), "recurring");
      const account = ctx.account(input.accountId);
      const name = input.name.trim();
      const values = {
        name,
        name_sort: sortKeyTr(name),
        rule: ruleToJson(input.rule),
        account_id: account.id,
        amount: input.amount,
        currency: account.currency,
        status: input.status ?? "active",
        note: input.note ?? null,
      };
      const row =
        input.id === undefined
          ? stores.recurring.insert(values)
          : stores.recurring.update(input.id, input.version as number, values);
      return withNextOn(row);
    });

  const removeRecurring = (id: RecurringId, version: number): void => {
    ctx.tx(() => {
      ctx.found(stores.recurring.get(id), "recurring");
      stores.recurring.remove(id, version);
    });
  };

  const runRecurring = (input: RunRecurringInput): RunResult =>
    ctx.tx(() => {
      const only =
        input.recurringIds === undefined
          ? null
          : new Set<string>(input.recurringIds);
      const created: Accrual[] = [];
      const rows = stores.recurring
        .list({ where: "status = 'active'", orderBy: "created_at, id" })
        .filter((row) => only === null || only.has(row.id as string));
      for (const row of rows) {
        const recurring = toRecurring(row, null);
        const from = cursorOf(row);
        if (from > input.asOf) continue;
        for (const occurrence of occurrencesOf(
          recurring,
          from,
          input.asOf,
          10_000
        ))
          created.push(
            ctx.insertAccrual(
              {
                accountId: recurring.accountId,
                kind: "recurring",
                side: "debit",
                movementKind: "accrual",
                key: `recurring:${recurring.id}:${occurrence.key}`,
                recurringId: recurring.id,
                period: occurrence.planned.slice(0, 7),
                date: occurrence.date,
                dueDate: occurrence.date,
                amount: recurring.amount,
                reference: occurrence.planned.slice(0, 7),
                description: recurring.name,
              },
              input
            )
          );
      }
      return { created, skipped: 0 };
    });

  return {
    getRecurring,
    listRecurring,
    saveRecurring,
    removeRecurring,
    runRecurring,
  };
};

export { createRecurring };
