import type { Row } from "@handijitcom/data";
import { BASE_CURRENCY } from "@handijitcom/decimal";
import {
  LAST_DAY,
  validateRecurringTaskInput,
} from "@handijitcom/domain-billing-schedule";
import type {
  BillingScheduleApi,
  RecurringRun,
  RecurringRunId,
  RecurringRunQuery,
  RecurringTask,
  RecurringTaskId,
  RecurringTaskInput,
  RecurringTaskQuery,
  RecurringTaskResult,
  RunRecurringTasksInput,
} from "@handijitcom/domain-billing-schedule";
import { occurrencesBetween, ruleToJson } from "@handijitcom/recurrence";
import type { Occurrence } from "@handijitcom/recurrence";
import { sortKeyTr } from "@handijitcom/tr";

import { filtersOf } from "./context";
import type { Context } from "./context";
import { resumeOnOf } from "./resume";
import { toRecurringRun, toRecurringTask } from "./rows";

// Recurring tasks: what the host does on each occurrence of a rule (an invoice draft, a planned
// payment, an expense). Each occurrence is carried out once: its run is kept under its planned
// day, so a run repeated, or made after months, does only what is missing. The host's handler
// for the task's kind does the work, in the run's transaction.

type RecurringTasksPart = Pick<
  BillingScheduleApi,
  | "getRecurringTask"
  | "listRecurringTasks"
  | "listRecurringRuns"
  | "saveRecurringTask"
  | "removeRecurringTask"
  | "runRecurringTasks"
  | "undoRecurringRun"
>;

/** The most occurrences of one task a run carries out; the next run does the rest. */
const RUN_LIMIT = 10_000;

const createRecurringTasks = (ctx: Context): RecurringTasksPart => {
  const { stores, texts } = ctx;

  /** The task's occurrences up to a day not carried out yet, at most `limit`. */
  const pendingOf = (
    task: RecurringTask,
    to: string,
    limit: number
  ): Occurrence[] => {
    const done = new Set(
      stores.recurringRun
        .list({ where: "task_id = ?", params: [task.id] })
        .map((run) => run.occurrence_key as string)
    );
    const { rule, resumeOn } = task;
    const from =
      resumeOn !== null && resumeOn > rule.start ? resumeOn : rule.start;
    if (from > to) return [];
    try {
      return occurrencesBetween(rule, from, to, { limit: done.size + limit })
        .filter((occurrence) => !done.has(occurrence.key))
        .slice(0, limit);
    } catch (error) {
      return ctx.fail("invalid", {}, { rule: (error as Error).message });
    }
  };

  /** A task with its next occurrence not carried out yet (none unless it is active). */
  const withNextOn = (row: Row): RecurringTask => {
    const task = toRecurringTask(row, null);
    if (task.status !== "active") return task;
    const [next] = pendingOf(task, LAST_DAY, 1);
    return { ...task, nextOn: next?.date ?? null };
  };

  const rowOf = (id: RecurringTaskId): Row =>
    ctx.found(stores.recurringTask.get(id), "recurringTask");

  const listRecurringTasks = (
    query: RecurringTaskQuery = {}
  ): RecurringTask[] => {
    const { where, params } = filtersOf([
      ["kind", query.kind],
      ["account_id", query.accountId],
      ["status", query.status],
    ]);
    return stores.recurringTask
      .list({
        ...(where.length === 0 ? {} : { where: where.join(" AND "), params }),
        orderBy: "name_sort, id",
      })
      .map(withNextOn);
  };

  const saveRecurringTask = (input: RecurringTaskInput): RecurringTask =>
    ctx.tx(() => {
      ctx.invalid(validateRecurringTaskInput(input, texts));
      const current =
        input.id === undefined ? null : toRecurringTask(rowOf(input.id), null);
      const account =
        input.accountId === undefined || input.accountId === null
          ? null
          : ctx.account(input.accountId);
      const currency = input.currency ?? account?.currency ?? BASE_CURRENCY;
      if (account !== null && account.currency !== currency)
        ctx.fail("invalid", {}, { currency: texts.fields.accountOrCurrency });
      const last =
        current === null
          ? null
          : (
              ctx.get<{ day: string | null }>(
                `SELECT max(planned) AS day FROM billingschedule_recurring_run
                  WHERE task_id = ? AND deleted_at IS NULL`,
                current.id
              ) as { day: string | null }
            ).day;
      const name = input.name.trim();
      const values = {
        kind: input.kind,
        name,
        name_sort: sortKeyTr(name),
        rule: ruleToJson(input.rule),
        account_id: account?.id ?? null,
        amount: input.amount ?? null,
        currency,
        template: JSON.stringify(input.template ?? null),
        status: input.status ?? "active",
        note: input.note ?? null,
        resume_on: resumeOnOf(input, current, last),
      };
      return withNextOn(
        current === null
          ? stores.recurringTask.insert(values)
          : stores.recurringTask.update(
              current.id,
              input.version as number,
              values
            )
      );
    });

  const runRecurringTasks = (
    input: RunRecurringTasksInput
  ): RecurringTaskResult =>
    ctx.tx(() => {
      ctx.checkDays({ asOf: input.asOf });
      const only =
        input.taskIds === undefined ? null : new Set<string>(input.taskIds);
      const result: RecurringTaskResult = { runs: [], waiting: [] };
      const tasks = stores.recurringTask
        .list({ where: "status = 'active'", orderBy: "created_at, id" })
        .filter((row) => only === null || only.has(row.id as string))
        .map((row) => toRecurringTask(row, null));
      for (const task of tasks) {
        const handler = ctx.options.recurringHandlers?.[task.kind];
        for (const { key, planned, date } of pendingOf(
          task,
          input.asOf,
          RUN_LIMIT
        )) {
          if (handler === undefined) {
            result.waiting.push({ taskId: task.id, occurrenceKey: key });
            continue;
          }
          const made = handler({ task, occurrence: { key, planned, date } });
          const run = toRecurringRun(
            stores.recurringRun.insert({
              task_id: task.id,
              occurrence_key: key,
              planned,
              date,
              amount: task.amount,
              result_type: made?.type ?? null,
              result_id: made?.id ?? null,
            })
          );
          ctx.emit({ type: "recurring.ran", run, task });
          result.runs.push(run);
        }
      }
      return result;
    });

  const listRecurringRuns = (query: RecurringRunQuery = {}): RecurringRun[] => {
    const { where, params } = filtersOf([
      ["task_id", query.taskId],
      ["result_type", query.resultType],
      ["result_id", query.resultId],
      ["planned >= ?", query.from],
      ["planned <= ?", query.to],
    ]);
    return stores.recurringRun
      .list({
        ...(where.length === 0 ? {} : { where: where.join(" AND "), params }),
        orderBy: "planned, created_at, id",
      })
      .map(toRecurringRun);
  };

  return {
    getRecurringTask: (id) => withNextOn(rowOf(id)),
    listRecurringTasks,
    listRecurringRuns,
    saveRecurringTask,
    removeRecurringTask: (id, version) => {
      ctx.tx(() => {
        rowOf(id);
        stores.recurringTask.remove(id, version);
      });
    },
    runRecurringTasks,
    undoRecurringRun: (id: RecurringRunId, version: number) => {
      ctx.tx(() => {
        ctx.found(stores.recurringRun.get(id), "recurringRun");
        stores.recurringRun.remove(id, version);
      });
    },
  };
};

export { createRecurringTasks };
