import { addDays } from "@handijitcom/date";
import type { Kurus } from "@handijitcom/decimal";
import {
  coveredDays,
  daysIn,
  periodsBetween,
  prorate,
  validateScheduleInput,
} from "@handijitcom/domain-billing-schedule";
import type {
  Accrual,
  BillingScheduleApi,
  RunResult,
  RunSchedulesInput,
  Schedule,
  ScheduleId,
  ScheduleInput,
  ScheduleQuery,
  ScheduleRunLine,
} from "@handijitcom/domain-billing-schedule";
import { ruleToJson } from "@handijitcom/recurrence";
import type { CalendarRule } from "@handijitcom/recurrence";

import { filtersOf } from "./context";
import type { Context } from "./context";
import { toSchedule } from "./rows";

// Periodic charges: each period of the schedule's rule that starts by the run's day and that
// the service covers is charged once, under the key `schedule:<id>:<occurrence key>`; a period
// the service covers in part is charged by its days (`daily`). A run that finds the key
// written writes nothing, so a run can be repeated, interrupted and repeated again. Once a
// period is posted the rule's periods cannot change (another rule would charge the same days
// under other keys); its end, the amount and the dates still can.

type SchedulesPart = Pick<
  BillingScheduleApi,
  | "getSchedule"
  | "listSchedules"
  | "saveSchedule"
  | "removeSchedule"
  | "previewSchedules"
  | "runSchedules"
>;

const createSchedules = (ctx: Context): SchedulesPart => {
  const { stores, texts } = ctx;

  const getSchedule = (id: ScheduleId): Schedule =>
    toSchedule(ctx.found(stores.schedule.get(id), "schedule"));

  /** The periods a run up to `upTo` charges for one schedule. */
  const linesOf = (
    schedule: Schedule,
    { upTo, postedOn }: RunSchedulesInput
  ): ScheduleRunLine[] => {
    const last =
      schedule.endsOn === null || schedule.endsOn > upTo
        ? upTo
        : schedule.endsOn;
    if (last < schedule.rule.start) return [];
    return periodsBetween(schedule.rule, schedule.rule.start, last).flatMap(
      (period) => {
        const used = coveredDays(
          period.start,
          period.end,
          schedule.startsOn,
          schedule.endsOn
        );
        if (used === 0) return [];
        const days = daysIn(period.start, period.end);
        const partial = schedule.proration === "daily" && used < days;
        const amount: Kurus = partial
          ? prorate(schedule.amount, used, days)
          : schedule.amount;
        if (amount === 0) return [];
        const begins =
          period.start > schedule.startsOn ? period.start : schedule.startsOn;
        const key = `schedule:${schedule.id}:${period.key}`;
        return [
          {
            scheduleId: schedule.id,
            accountId: schedule.accountId,
            key,
            period: period.period,
            periodStart: period.start,
            periodEnd: period.end,
            ...ctx.dayOf(key, { schedule_id: schedule.id }, begins, postedOn),
            dueDate: ctx.roll(
              addDays(begins, schedule.dueOffsetDays),
              schedule.businessDay
            ),
            amount,
            currency: schedule.currency,
            usedDays: partial ? used : null,
            periodDays: partial ? days : null,
            exists: ctx.byKey(key) !== undefined,
          },
        ];
      }
    );
  };

  /** The lines of a run: each active schedule's periods, in the order the schedules were made. */
  const runLines = (input: RunSchedulesInput): ScheduleRunLine[] => {
    ctx.checkDays({ postedOn: input.postedOn });
    const only =
      input.scheduleIds === undefined ? null : new Set(input.scheduleIds);
    const exclude = new Set(input.exclude ?? []);
    return stores.schedule
      .list({ where: "status = 'active'", orderBy: "created_at, id" })
      .map(toSchedule)
      .filter(
        (schedule) =>
          (only === null || only.has(schedule.id)) && !exclude.has(schedule.id)
      )
      .flatMap((schedule) => linesOf(schedule, input));
  };

  const previewSchedules = (input: RunSchedulesInput): ScheduleRunLine[] =>
    runLines(input);

  const runSchedules = (input: RunSchedulesInput): RunResult =>
    ctx.tx(() => {
      const created: Accrual[] = [];
      let skipped = 0;
      for (const line of runLines(input)) {
        if (line.exists) {
          skipped += 1;
          continue;
        }
        const schedule = getSchedule(line.scheduleId);
        created.push(
          ctx.insertAccrual(
            {
              accountId: schedule.accountId,
              kind: "periodic",
              side: "debit",
              movementKind: "accrual",
              key: line.key,
              scheduleId: schedule.id,
              sourceType: schedule.sourceType,
              sourceId: schedule.sourceId,
              revenueItemId: schedule.revenueItemId,
              period: line.period,
              periodStart: line.periodStart,
              periodEnd: line.periodEnd,
              usedDays: line.usedDays,
              periodDays: line.periodDays,
              date: line.date,
              ...(line.countsFrom === undefined
                ? {}
                : { countsFrom: line.countsFrom }),
              dueDate: line.dueDate,
              amount: line.amount,
              reference: line.period,
              description: schedule.description,
            },
            input
          )
        );
      }
      return { created, skipped };
    });

  /** A rule's periods as JSON: the rule without its end, which moves no period's start. */
  const periodsOf = (rule: CalendarRule): string =>
    ruleToJson(
      Object.fromEntries(
        Object.entries(rule).filter(([field]) => field !== "end")
      ) as CalendarRule
    );

  /**
   * Refuses a new rule whose periods differ from the ones charged: a period's key is its
   * occurrence, so another rule would charge the days of the posted periods again.
   */
  const assertPeriodsKept = (current: Schedule, rule: CalendarRule): void => {
    if (periodsOf(rule) === periodsOf(current.rule)) return;
    const charged = ctx.get<{ id: string }>(
      `SELECT id FROM billingschedule_accrual WHERE schedule_id = ? AND kind = 'periodic'
         AND reversal_of IS NULL AND reversed_by IS NULL LIMIT 1`,
      current.id
    );
    if (charged !== undefined)
      ctx.fail("scheduleCharged", {}, { rule: texts.errors.scheduleCharged });
  };

  const saveSchedule = (input: ScheduleInput): Schedule =>
    ctx.tx(() => {
      ctx.invalid(validateScheduleInput(input, texts));
      const current = input.id === undefined ? null : getSchedule(input.id);
      if (current !== null && current.accountId !== input.accountId)
        ctx.fail("invalid", {}, { accountId: texts.fields.invalidChoice });
      if (current !== null) assertPeriodsKept(current, input.rule);
      const account = ctx.account(input.accountId);
      const revenueItem = ctx.revenueItem(input.revenueItemId);
      const values = {
        account_id: account.id,
        source_type: input.sourceType ?? null,
        source_id: input.sourceId ?? null,
        revenue_item_id: revenueItem?.id ?? null,
        amount: input.amount,
        currency: account.currency,
        rule: ruleToJson(input.rule),
        starts_on: input.startsOn,
        ends_on: input.endsOn ?? null,
        proration: input.proration ?? "daily",
        due_offset_days: input.dueOffsetDays ?? 0,
        business_day: input.businessDay ?? "none",
        status: input.status ?? "active",
        description: input.description ?? null,
      };
      const row =
        current === null
          ? stores.schedule.insert(values)
          : stores.schedule.update(current.id, input.version as number, values);
      return toSchedule(row);
    });

  const listSchedules = (query: ScheduleQuery = {}): Schedule[] => {
    const { where, params } = filtersOf([
      ["account_id", query.accountId],
      ["source_type", query.sourceType],
      ["source_id", query.sourceId],
      ["status", query.status],
    ]);
    return stores.schedule
      .list({
        ...(where.length === 0 ? {} : { where: where.join(" AND "), params }),
        orderBy: "starts_on, id",
      })
      .map(toSchedule);
  };

  const removeSchedule = (id: ScheduleId, version: number): void => {
    ctx.tx(() => {
      getSchedule(id);
      stores.schedule.remove(id, version);
    });
  };

  return {
    getSchedule,
    listSchedules,
    saveSchedule,
    removeSchedule,
    previewSchedules,
    runSchedules,
  };
};

export { createSchedules };
