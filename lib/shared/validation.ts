import { isCalendarDate, isId } from "@handijitcom/data";
import { getDaysInMonth } from "@handijitcom/date";
import type { Kurus } from "@handijitcom/decimal";
import { checkRule } from "@handijitcom/recurrence";
import type { CalendarRule } from "@handijitcom/recurrence";
import { formatLira } from "@handijitcom/tr";

import type {
  AccrualInput,
  AttendanceLineInput,
  CancelPeriodInput,
  LateRuleInput,
  PlanChangeInput,
  PlanInput,
  PlanSourceInput,
  PostponeInput,
  PostponePlanInput,
  RecurringInput,
  RecurringTaskInput,
  RevenueItemInput,
  ScheduleInput,
} from "../types/api";
import {
  ACCRUE_MODES,
  ATTENDANCE_KINDS,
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
} from "./constants";
import { hasErrors } from "./errors";
import type { FieldErrors } from "./errors";
import { isPeriodRule } from "./rules";
import { fillText } from "./texts";
import type { BillingScheduleTexts } from "./texts";

// Input checks the forms run before they send and the service runs again before it writes:
// each returns the field errors (field name → Turkish sentence), empty when the input is valid.

const PERIOD = /^\d{4}(-(0[1-9]|1[0-2]))?$/;
const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const NAME = /^[a-z][a-z0-9_]{0,39}$/;
const CURRENCY = /^[A-Z][A-Z0-9]{2,7}$/;
const SOURCE_TYPE = /^[a-z][a-z0-9_]*\.[a-z][a-z0-9_]*$/;

/** A checker bound to the texts: each test writes the field's first error. */
const checker = (texts: BillingScheduleTexts) => {
  const errors: FieldErrors = {};
  const set = (field: string, message: string): void => {
    errors[field] ??= message;
  };
  const isAmount = (value: unknown): value is number =>
    Number.isSafeInteger(value) && (value as number) > 0;
  return {
    errors,
    set,
    text: (field: string, value: unknown, max: number, required = false) => {
      if (value === undefined || value === null || value === "") {
        if (required) set(field, texts.fields.required);
      } else if (typeof value !== "string" || value.trim() === "") {
        set(field, texts.fields.required);
      } else if (value.length > max) {
        set(field, fillText(texts.fields.tooLong, { max }));
      }
    },
    date: (field: string, value: unknown, required = true) => {
      if (value === undefined || value === null) {
        if (required) set(field, texts.fields.required);
      } else if (!isCalendarDate(value)) set(field, texts.fields.invalidDate);
    },
    id: (field: string, value: unknown, required = false) => {
      if (value === undefined || value === null) {
        if (required) set(field, texts.fields.required);
      } else if (!isId(value)) set(field, texts.fields.invalidId);
    },
    choice: (field: string, value: unknown, options: readonly string[]) => {
      if (value !== undefined && !options.includes(value as string))
        set(field, texts.fields.invalidChoice);
    },
    amount: (field: string, value: unknown) => {
      if (!isAmount(value)) set(field, texts.fields.positiveAmount);
    },
    days: (field: string, value: unknown) => {
      if (
        value !== undefined &&
        !(
          Number.isSafeInteger(value) &&
          (value as number) >= 0 &&
          (value as number) <= MAX_DAYS
        )
      )
        set(field, fillText(texts.fields.invalidDays, { max: MAX_DAYS }));
    },
    /** A rate from 0 to `max` (`Pct2`). */
    pct: (field: string, value: unknown, max: number, required = false) => {
      if (value === undefined || value === null) {
        if (required) set(field, texts.fields.required);
      } else if (
        !Number.isSafeInteger(value) ||
        (value as number) < 0 ||
        (value as number) > max
      )
        set(
          field,
          fillText(texts.fields.invalidPercent, { max: Math.floor(max / 100) })
        );
    },
    /** A host's own word (a kind). */
    name: (field: string, value: unknown, required = false) => {
      if (value === undefined || value === null) {
        if (required) set(field, texts.fields.required);
      } else if (typeof value !== "string" || !NAME.test(value))
        set(field, texts.fields.invalidName);
    },
    /** Why a user did it, in at least 3 characters. */
    reason: (value: unknown) => {
      if (typeof value !== "string" || value.trim().length < 3)
        set("reason", texts.fields.reasonTooShort);
      else if (value.length > 500)
        set("reason", fillText(texts.fields.tooLong, { max: 500 }));
    },
    rate: (field: string, value: unknown) => {
      if (value !== undefined && !isAmount(value))
        set(field, texts.fields.invalidRate);
    },
    /** A change names the version it was read at (the optimistic lock, ORTAK §3). */
    version: (id: unknown, value: unknown) => {
      if (
        id !== undefined &&
        !(Number.isSafeInteger(value) && (value as number) >= 1)
      )
        set("version", texts.fields.required);
    },
    rule: (field: string, value: unknown): value is CalendarRule => {
      const first = checkRule(value)[0];
      if (first !== undefined) {
        set(
          field,
          fillText(texts.fields.ruleInvalid, { reason: first.message })
        );
        return false;
      }
      if (!("frequency" in (value as object))) {
        set(
          field,
          fillText(texts.fields.ruleInvalid, {
            reason: texts.fields.invalidChoice,
          })
        );
        return false;
      }
      return true;
    },
    source: (type: unknown, id: unknown) => {
      if (
        (type === undefined || type === null) !==
        (id === undefined || id === null)
      ) {
        set(
          type === undefined || type === null ? "sourceType" : "sourceId",
          texts.fields.required
        );
      } else if (type !== undefined && type !== null) {
        if (typeof type !== "string" || !SOURCE_TYPE.test(type))
          set("sourceType", texts.fields.invalidName);
        if (typeof id !== "string" || id.trim() === "" || id.length > 64)
          set("sourceId", texts.fields.invalidId);
      }
    },
  };
};

/** The checks of a periodic charge. */
const validateScheduleInput = (
  input: ScheduleInput,
  texts: BillingScheduleTexts
): FieldErrors => {
  const check = checker(texts);
  check.id("id", input.id);
  check.version(input.id, input.version);
  check.id("accountId", input.accountId, true);
  check.source(input.sourceType, input.sourceId);
  check.id("revenueItemId", input.revenueItemId);
  check.amount("amount", input.amount);
  if (check.rule("rule", input.rule) && !isPeriodRule(input.rule))
    check.set("rule", texts.fields.rulePeriodsOnly);
  check.date("startsOn", input.startsOn);
  check.date("endsOn", input.endsOn, false);
  if (
    check.errors.startsOn === undefined &&
    check.errors.endsOn === undefined &&
    typeof input.endsOn === "string" &&
    input.endsOn < input.startsOn
  )
    check.set("endsOn", texts.fields.endBeforeStart);
  check.choice("proration", input.proration, PRORATIONS);
  check.days("dueOffsetDays", input.dueOffsetDays);
  check.choice("businessDay", input.businessDay, BUSINESS_DAY_RULES);
  check.choice("status", input.status, RUN_STATUSES);
  check.text("description", input.description, 500);
  return check.errors;
};

/** The checks of a plan's lines: the method, the down payment and the dates or the lines. */
const checkPlanShape = (
  input: Pick<
    PlanInput,
    | "method"
    | "total"
    | "date"
    | "downPayment"
    | "downPaymentDate"
    | "count"
    | "firstDue"
    | "rule"
    | "dates"
    | "lines"
  >,
  texts: BillingScheduleTexts,
  check: ReturnType<typeof checker>
): void => {
  check.choice("method", input.method, PLAN_METHODS);
  const down = input.downPayment ?? 0;
  if (!Number.isSafeInteger(down) || down < 0)
    check.set("downPayment", texts.fields.nonNegativeAmount);
  else if (down >= input.total)
    check.set("downPayment", texts.fields.downPaymentTooLarge);
  check.date("downPaymentDate", input.downPaymentDate, false);
  if (input.method === "manual") {
    const lines = input.lines ?? [];
    if (lines.length === 0) check.set("lines", texts.fields.linesRequired);
    let sum = down;
    lines.forEach((line, index) => {
      check.amount(`lines[${String(index)}].amount`, line.amount);
      sum += Number.isSafeInteger(line.amount) ? line.amount : 0;
      check.date(`lines[${String(index)}].dueDate`, line.dueDate);
    });
    if (lines.length > 0 && sum !== input.total)
      check.set(
        "lines",
        fillText(texts.fields.linesTotal, {
          total: formatLira(input.total, { symbol: false }),
        })
      );
    return;
  }
  const count = input.count;
  if (
    !Number.isSafeInteger(count) ||
    (count as number) < 1 ||
    (count as number) > MAX_INSTALLMENTS
  ) {
    check.set(
      "count",
      fillText(texts.fields.invalidCount, { max: MAX_INSTALLMENTS })
    );
    return;
  }
  if (input.dates !== undefined) {
    const dates = input.dates;
    if (dates.length !== count)
      check.set(
        "dates",
        fillText(texts.fields.datesCount, { count: count as number })
      );
    else if (!dates.every((date) => isCalendarDate(date)))
      check.set("dates", texts.fields.invalidDate);
    else if (
      dates.some(
        (date, index) =>
          date < (index === 0 ? input.date : (dates[index - 1] as string))
      )
    )
      check.set("dates", texts.fields.datesOrder);
  } else if (input.rule !== undefined) {
    check.rule("rule", input.rule);
  } else if (input.firstDue === undefined) {
    check.set("firstDue", texts.fields.firstDueRequired);
  } else check.date("firstDue", input.firstDue);
};

/** The checks of a new plan. */
const validatePlanInput = (
  input: PlanInput,
  texts: BillingScheduleTexts
): FieldErrors => {
  const check = checker(texts);
  check.id("accountId", input.accountId, true);
  check.choice("kind", input.kind, PLAN_KINDS);
  check.choice("direction", input.direction, DIRECTIONS);
  check.source(input.sourceType, input.sourceId);
  check.id("revenueItemId", input.revenueItemId);
  check.text("name", input.name, 200, true);
  check.date("date", input.date);
  check.amount("total", input.total);
  check.choice("accrue", input.accrue, ACCRUE_MODES);
  check.choice("businessDay", input.businessDay, BUSINESS_DAY_RULES);
  check.rate("rate", input.rate);
  check.date("rateDate", input.rateDate, false);
  check.text("note", input.note, 2000);
  if (check.errors.total === undefined && check.errors.date === undefined)
    checkPlanShape(input, texts, check);
  return check.errors;
};

/** The checks of the document a plan is moved to. */
const validatePlanSource = (
  input: PlanSourceInput,
  texts: BillingScheduleTexts
): FieldErrors => {
  const check = checker(texts);
  // Without a document the check asks for both halves of it.
  check.source(input.sourceType ?? null, input.sourceId ?? "");
  if (input.name !== undefined) check.text("name", input.name, 200, true);
  return check.errors;
};

/** The checks of a charge by hand. */
const validateAccrualInput = (
  input: AccrualInput,
  texts: BillingScheduleTexts
): FieldErrors => {
  const check = checker(texts);
  check.id("accountId", input.accountId, true);
  check.amount("amount", input.amount);
  check.date("date", input.date);
  check.date("dueDate", input.dueDate, false);
  if (
    input.period !== undefined &&
    input.period !== null &&
    !PERIOD.test(input.period)
  )
    check.set("period", texts.fields.invalidPeriod);
  check.text("key", input.key, 200);
  check.source(input.sourceType, input.sourceId);
  check.id("revenueItemId", input.revenueItemId);
  check.choice("side", input.side, ["debit", "credit"]);
  check.rate("rate", input.rate);
  check.date("rateDate", input.rateDate, false);
  check.text("reference", input.reference, 100);
  check.text("description", input.description, 500);
  return check.errors;
};

/** The checks of a recurring charge. */
const validateRecurringInput = (
  input: RecurringInput,
  texts: BillingScheduleTexts
): FieldErrors => {
  const check = checker(texts);
  check.id("id", input.id);
  check.version(input.id, input.version);
  check.text("name", input.name, 200, true);
  check.rule("rule", input.rule);
  check.id("accountId", input.accountId, true);
  check.amount("amount", input.amount);
  check.choice("status", input.status, RUN_STATUSES);
  check.text("note", input.note, 2000);
  check.date("resumeOn", input.resumeOn, false);
  return check.errors;
};

/** The checks of a recurring task. */
const validateRecurringTaskInput = (
  input: RecurringTaskInput,
  texts: BillingScheduleTexts
): FieldErrors => {
  const check = checker(texts);
  check.id("id", input.id);
  check.version(input.id, input.version);
  check.name("kind", input.kind, true);
  check.text("name", input.name, 200, true);
  check.rule("rule", input.rule);
  check.id("accountId", input.accountId);
  if (input.amount !== undefined && input.amount !== null)
    check.amount("amount", input.amount);
  if (input.currency !== undefined && !CURRENCY.test(input.currency))
    check.set("currency", texts.fields.invalidChoice);
  check.choice("status", input.status, RUN_STATUSES);
  check.text("note", input.note, 2000);
  check.date("resumeOn", input.resumeOn, false);
  return check.errors;
};

/** The checks of a revenue item. */
const validateRevenueItemInput = (
  input: RevenueItemInput,
  texts: BillingScheduleTexts
): FieldErrors => {
  const check = checker(texts);
  check.id("id", input.id);
  check.version(input.id, input.version);
  check.text("code", input.code, 40);
  check.text("name", input.name, 200, true);
  check.name("kind", input.kind);
  check.pct("vatPct", input.vatPct, 10_000);
  check.id("lateRuleId", input.lateRuleId);
  check.text("note", input.note, 2000);
  return check.errors;
};

/** The checks of a late rule. */
const validateLateRuleInput = (
  input: LateRuleInput,
  texts: BillingScheduleTexts
): FieldErrors => {
  const check = checker(texts);
  check.id("id", input.id);
  check.version(input.id, input.version);
  check.text("name", input.name, 200, true);
  check.id("accountId", input.accountId);
  if (input.isGeneral === true && typeof input.accountId === "string")
    check.set("isGeneral", texts.fields.scopeConflict);
  check.choice("basis", input.basis, LATE_BASES);
  check.pct("ratePct", input.ratePct, MAX_RATE_PCT, true);
  let previous = "";
  (input.rates ?? []).forEach((rate, index) => {
    const field = `rates.${String(index)}`;
    check.date(`${field}.from`, rate.from);
    check.pct(`${field}.ratePct`, rate.ratePct, MAX_RATE_PCT, true);
    if (rate.from <= previous)
      check.set(`${field}.from`, texts.fields.ratesOrder);
    previous = rate.from;
  });
  check.days("graceDays", input.graceDays);
  check.date("startsOn", input.startsOn, false);
  // A discount of the whole debt would leave nothing to pay.
  check.pct("earlyPct", input.earlyPct, 9_900);
  check.days("earlyMinDays", input.earlyMinDays);
  check.id("revenueItemId", input.revenueItemId);
  check.text("note", input.note, 2000);
  return check.errors;
};

/** The checks of a postponement. */
const validatePostponeInput = (
  input: PostponeInput,
  texts: BillingScheduleTexts
): FieldErrors => {
  const check = checker(texts);
  if (typeof input.sourceType !== "string")
    check.set("sourceType", texts.fields.required);
  check.source(input.sourceType, input.sourceId);
  check.date("dueDate", input.dueDate);
  check.date("currentDueDate", input.currentDueDate, false);
  check.reason(input.reason);
  return check.errors;
};

/** The checks of a plan's postponement. */
const validatePostponePlanInput = (
  input: PostponePlanInput,
  texts: BillingScheduleTexts
): FieldErrors => {
  const check = checker(texts);
  check.id("planId", input.planId, true);
  const by = input.days ?? input.months;
  if (
    (input.days === undefined) === (input.months === undefined) ||
    !Number.isSafeInteger(by) ||
    (by as number) < 1 ||
    (by as number) > MAX_DAYS
  )
    check.set("days", texts.fields.postponeBy);
  check.date("from", input.from, false);
  check.reason(input.reason);
  return check.errors;
};

/** The checks of a plan change; `carried` is what is unpaid of the plan. */
const validatePlanChangeInput = (
  input: PlanChangeInput & { reason?: string },
  carried: Kurus,
  texts: BillingScheduleTexts
): FieldErrors => {
  const check = checker(texts);
  check.date("date", input.date);
  if ("reason" in input) check.reason(input.reason);
  const difference = input.difference ?? 0;
  if (!Number.isSafeInteger(difference) || carried + difference < 0)
    check.set(
      "difference",
      fillText(texts.fields.differenceTooLow, {
        max: formatLira(carried, { symbol: false }),
      })
    );
  if (hasErrors(check.errors)) return check.errors;
  const total = (carried + difference) as Kurus;
  // Nothing left to pay: the plan closes without a new line.
  if (total === 0) {
    if (
      input.count !== undefined ||
      (input.lines !== undefined && input.lines.length > 0)
    )
      check.set(
        "lines",
        fillText(texts.fields.linesTotal, {
          total: formatLira(total, { symbol: false }),
        })
      );
  } else checkPlanShape({ ...input, total }, texts, check);
  return check.errors;
};

/** The checks of an attendance line. */
const validateAttendanceLineInput = (
  input: AttendanceLineInput,
  texts: BillingScheduleTexts
): FieldErrors => {
  const check = checker(texts);
  check.id("accountId", input.accountId, true);
  check.choice("kind", input.kind ?? null, ATTENDANCE_KINDS);
  if (typeof input.sourceType !== "string")
    check.set("sourceType", texts.fields.required);
  check.source(input.sourceType, input.sourceId);
  check.id("revenueItemId", input.revenueItemId);
  if (typeof input.period !== "string" || !MONTH.test(input.period))
    check.set("period", texts.fields.invalidPeriod);
  else {
    const days = getDaysInMonth(
      Number(input.period.slice(0, 4)),
      Number(input.period.slice(5, 7))
    );
    if (!Number.isSafeInteger(input.units) || input.units < 0)
      check.set("units", fillText(texts.fields.invalidDays, { max: days }));
    else if (input.units > days)
      check.set("units", fillText(texts.fields.unitsTooMany, { max: days }));
  }
  check.amount("unitAmount", input.unitAmount);
  check.date("date", input.date);
  check.date("dueDate", input.dueDate, false);
  check.date("reversedOn", input.reversedOn, false);
  check.rate("rate", input.rate);
  check.date("rateDate", input.rateDate, false);
  check.text("description", input.description, 500);
  return check.errors;
};

/** The checks of a period's cancellation. */
const validateCancelPeriodInput = (
  input: CancelPeriodInput,
  texts: BillingScheduleTexts
): FieldErrors => {
  const check = checker(texts);
  if (typeof input.period !== "string" || !PERIOD.test(input.period))
    check.set("period", texts.fields.invalidPeriod);
  check.id("accountId", input.accountId);
  (input.scheduleIds ?? []).forEach((id, index) => {
    check.id(`scheduleIds.${String(index)}`, id);
  });
  (input.kinds ?? []).forEach((kind, index) => {
    check.choice(`kinds.${String(index)}`, kind, [
      "periodic",
      "manual",
      "recurring",
    ]);
  });
  check.text("reason", input.reason, 500);
  check.date("date", input.date, false);
  return check.errors;
};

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
};
