import { isServiceError, ServiceError } from "@handijitcom/data";
import type {
  FieldIssue,
  ServiceErrorOptions,
  ServiceFailure,
} from "@handijitcom/data";

import { fillText } from "./texts";
import type { BillingScheduleTexts } from "./texts";

/**
 * Why an operation was refused, in the refusal codes every package shares (ORTAK §10):
 *
 * - `INVALID`: an input to correct (`fields` names each field and what to do), a missing rate of
 *   a foreign account, or a due date the holiday calendar does not reach.
 * - `NOT_FOUND`: the record (a schedule, a plan, an accrual line, a recurring charge, the party
 *   account) does not exist (any more).
 * - `CONFLICT`: the unique key holds a line of another account, amount or side; the account (or
 *   the company) has a late rule already.
 * - `WRONG_STATUS`: the record's state does not take the operation: a plan cancelled, a line
 *   reversed already, a reversal line, a plan change that is not the latest or is undone.
 * - `BLOCKED`: something stands in the way: a schedule whose periods are charged keeps its rule,
 *   a plan with a paid line is not cancelled whole, a paid debt is not postponed.
 *
 * `details.reason` names the refusal (`BillingScheduleRefusal`). A stale `version` is data's
 * `VERSION_CONFLICT`.
 */
type BillingScheduleErrorCode =
  "INVALID" | "NOT_FOUND" | "CONFLICT" | "WRONG_STATUS" | "BLOCKED";

/** The code of each refusal (`details.reason`). */
const BILLING_SCHEDULE_REFUSAL_CODES = Object.freeze({
  invalid: "INVALID",
  rateRequired: "INVALID",
  outsideHolidayCalendar: "INVALID",
  notFound: "NOT_FOUND",
  accountNotFound: "NOT_FOUND",
  keyConflict: "CONFLICT",
  planNotActive: "WRONG_STATUS",
  alreadyReversed: "WRONG_STATUS",
  notReversible: "WRONG_STATUS",
  scheduleCharged: "BLOCKED",
  planPaid: "BLOCKED",
  itemInUse: "BLOCKED",
  ruleInUse: "BLOCKED",
  ruleExists: "CONFLICT",
  ruleCharged: "BLOCKED",
  alreadyPaid: "BLOCKED",
  nothingToPostpone: "BLOCKED",
  nothingToChange: "BLOCKED",
  planWouldBeEmpty: "BLOCKED",
  notLatestChange: "WRONG_STATUS",
  changeUndone: "WRONG_STATUS",
  changePaid: "BLOCKED",
  planMoved: "WRONG_STATUS",
  planWithoutSource: "BLOCKED",
  chargePaid: "BLOCKED",
  noLateRule: "BLOCKED",
  notEarly: "BLOCKED",
  nothingToDiscount: "BLOCKED",
  refundAboveCharge: "BLOCKED",
} as const satisfies Record<
  keyof BillingScheduleTexts["errors"],
  BillingScheduleErrorCode
>);

/** The refusal behind an error, in its `details.reason`. */
type BillingScheduleRefusal = keyof typeof BILLING_SCHEDULE_REFUSAL_CODES;

/** The field errors of a form: field name to the sentence shown under it. */
type FieldErrors = Partial<Record<string, string>>;

/**
 * A refusal with a sentence for the user (`message`, Turkish by default, from the program's
 * texts), a `code` (ORTAK §10), the fields to correct and `details.reason`:
 * `@handijitcom/data`'s `ServiceError`, so the data process's bridge carries it to a screen with
 * its class, code, fields and details. A programmer's mistake (a wrong type) is a `TypeError`
 * or a `RangeError` instead.
 */
class BillingScheduleError extends ServiceError<BillingScheduleErrorCode> {
  constructor(
    message: string,
    code: BillingScheduleErrorCode,
    options: ServiceErrorOptions = {}
  ) {
    super(message, code, options);
    this.name = "BillingScheduleError";
  }
}

/** True for a `BillingScheduleError`, also one from another copy of this package or process. */
const isBillingScheduleError = (
  value: unknown
): value is BillingScheduleError =>
  isServiceError(value, "BillingScheduleError");

/** Whether a check found anything. */
const hasErrors = (errors: FieldErrors): boolean =>
  Object.values(errors).some((message) => message !== undefined);

/** A form's field errors as the issues a `ServiceError` carries, in the form's order. */
const toFieldIssues = (fields: FieldErrors): FieldIssue[] =>
  Object.entries(fields).flatMap(([field, message]) =>
    message === undefined ? [] : [{ field, message }]
  );

/** A refusal's issues as a form reads them: field name to its sentence (the first one wins). */
const fieldErrorsOf = (issues: readonly FieldIssue[]): FieldErrors => {
  const fields: FieldErrors = {};
  for (const { field, message } of issues) fields[field] ??= message;
  return fields;
};

/**
 * A `BillingScheduleError` for a refusal (`reason`, a sentence of `texts.errors`): its sentence
 * with the values filled in, the refusal's code, the fields to correct and `details.reason`.
 */
const billingScheduleError = (
  texts: BillingScheduleTexts,
  reason: BillingScheduleRefusal,
  values: Readonly<Record<string, string | number>> = {},
  fields: FieldErrors = {}
): BillingScheduleError =>
  new BillingScheduleError(
    fillText(texts.errors[reason], values),
    BILLING_SCHEDULE_REFUSAL_CODES[reason],
    { fields: toFieldIssues(fields), details: { reason } }
  );

/** A `BillingScheduleError` rebuilt from a failure that crossed a process (data's client). */
const reviveBillingScheduleError = (
  failure: ServiceFailure
): BillingScheduleError =>
  new BillingScheduleError(
    failure.message,
    failure.code as BillingScheduleErrorCode,
    { fields: failure.fields, details: failure.details }
  );

export {
  BILLING_SCHEDULE_REFUSAL_CODES,
  BillingScheduleError,
  billingScheduleError,
  fieldErrorsOf,
  hasErrors,
  isBillingScheduleError,
  reviveBillingScheduleError,
  toFieldIssues,
};
export type { BillingScheduleErrorCode, BillingScheduleRefusal, FieldErrors };
