import { newId } from "@handijitcom/data";
import type { Row } from "@handijitcom/data";
import { createStore, readCompany } from "@handijitcom/data/sqlite";
import type {
  DataContext,
  SqlStatement,
  SqlValue,
  Store,
} from "@handijitcom/data/sqlite";
import { instantToZonedTime } from "@handijitcom/date";
import { asKurus, BASE_CURRENCY, BASE_RATE } from "@handijitcom/decimal";
import type { Kurus, Rate6 } from "@handijitcom/decimal";
import {
  ACCRUAL_SOURCE_TYPE,
  billingScheduleError,
  fillText,
  hasErrors,
  inHolidayCalendar,
  mergeBillingScheduleTexts,
  rollDue,
} from "@handijitcom/domain-billing-schedule";
import type {
  Accrual,
  AccrualId,
  AccrualKind,
  AccrualSide,
  BillingScheduleEvent,
  BillingScheduleRefusal,
  BillingScheduleTextOverrides,
  BillingScheduleTexts,
  BusinessDayRule,
  FieldErrors,
  InstallmentId,
  PlanId,
  RateOptions,
  RecurringId,
  ScheduleId,
} from "@handijitcom/domain-billing-schedule";
import type {
  Account,
  AccountId,
  LedgerService,
  MovementId,
} from "@handijitcom/domain-party";

import { toAccrual } from "./rows";
import { BILLING_SCHEDULE_TABLES } from "./tables";

/** Options of `createBillingScheduleService`. */
type BillingScheduleServiceOptions = {
  /**
   * The party ledger's service face (`@handijitcom/domain-party`'s `LedgerService`, data contract
   * §7.2), or a function that gives it (required). Every accrual line is posted through it in the
   * same transaction, and what a line leaves open is read from it. The party store must know
   * `BILLING_SCHEDULE_MOVEMENT_KINDS` (`createPartyStore({ kinds })`).
   */
  ledger: LedgerService | (() => LedgerService);
  /**
   * The company's IANA time zone, where "today" is taken (`listOverdue`); default the file's
   * company record (`data_company.time_zone`), else `Europe/Istanbul`.
   */
  timeZone?: string;
  /** The program's words over `BILLING_SCHEDULE_TEXTS`. */
  texts?: BillingScheduleTextOverrides;
  /**
   * Told of every write (`BillingScheduleEvent`) in its transaction, after it; a throw undoes
   * the write. The host's hook for its own records (an invoice draft, a notice).
   */
  onEvent?: (event: BillingScheduleEvent) => void;
};

/** An accrual line to write and post. */
type NewAccrual = {
  accountId: AccountId;
  kind: AccrualKind;
  side: AccrualSide;
  /** The party ledger movement kind. */
  movementKind: string;
  key?: string | null;
  scheduleId?: ScheduleId | null;
  planId?: PlanId | null;
  installmentId?: InstallmentId | null;
  recurringId?: RecurringId | null;
  sourceType?: string | null;
  sourceId?: string | null;
  period?: string | null;
  periodStart?: string | null;
  periodEnd?: string | null;
  usedDays?: number | null;
  periodDays?: number | null;
  date: string;
  dueDate: string;
  amount: Kurus;
  /** Shown on the party statement (a period, a plan's name). */
  reference: string;
  description?: string | null;
};

/** What a line is posted with: a run's rates by currency, or one rate given. */
type PostRates = RateOptions & { rate?: Rate6 | undefined };

/** The record stores of the module's tables (`@handijitcom/data`'s `createStore`). */
type BillingScheduleStores = Readonly<
  Record<Exclude<keyof typeof BILLING_SCHEDULE_TABLES, "schema">, Store>
>;

/** What the parts of the service share. */
type Context = {
  data: DataContext;
  get: <T>(sql: string, ...params: SqlValue[]) => T | undefined;
  all: <T>(sql: string, ...params: SqlValue[]) => T[];
  stores: BillingScheduleStores;
  texts: BillingScheduleTexts;
  /** Tells the host (`onEvent`). */
  emit: (event: BillingScheduleEvent) => void;
  tx: <T>(work: () => T) => T;
  /** The company's today (`YYYY-MM-DD`). */
  today: () => string;
  fail: (
    reason: BillingScheduleRefusal,
    values?: Readonly<Record<string, string | number>>,
    fields?: FieldErrors
  ) => never;
  /** Refuses with `INVALID` when a check found anything. */
  invalid: (fields: FieldErrors) => void;
  /** A live row, or `notFound` naming `record` (one of `BILLING_SCHEDULE_TEXTS.records`). */
  found: <T>(
    row: T | undefined,
    record: keyof BillingScheduleTexts["records"]
  ) => T;
  ledger: () => LedgerService;
  /** A party account, or `accountNotFound`. */
  account: (id: AccountId) => Account;
  /** The rate to post an account's line with: 1 for TRY, else the one given or `rateRequired`. */
  rateOf: (currency: string, rates: PostRates) => Rate6;
  /** A due date moved off a holiday, or `outsideHolidayCalendar`. */
  roll: (date: string, rule: BusinessDayRule) => string;
  insertAccrual: (line: NewAccrual, rates: PostRates) => Accrual;
  accrual: (row: Row) => Accrual;
  accrualRow: (id: AccrualId) => Row;
  /** A live line posted under `key` (neither reversed nor a reversal), or undefined. */
  byKey: (key: string) => Row | undefined;
  /** Reverses a line: a reversal row and the party ledger's reversal, in this transaction. */
  reverse: (row: Row, reason: string) => Accrual;
  /** A line's reversal reason: the one given, else "İptal: <reference>". */
  reasonFor: (row: Row, reason: string | null | undefined) => string;
};

const ACCRUAL_SELECT = "SELECT * FROM billingschedule_accrual";

/** The columns a reversal does not copy from the line it reverses. */
const OWN_COLUMNS: ReadonlySet<string> = new Set([
  "id",
  "version",
  "created_at",
  "updated_at",
  "deleted_at",
]);

/**
 * The shared part of the service over the host's data context: the record stores, the texts,
 * the party ledger, the rate and due date rules and the writer that posts an accrual line.
 */
const createContext = (
  data: DataContext,
  options: BillingScheduleServiceOptions
): Context => {
  if (
    typeof options?.ledger !== "function" &&
    typeof options?.ledger?.post !== "function"
  )
    throw new TypeError(
      "createBillingScheduleService: the ledger option (domain-party's LedgerService) is required"
    );
  const texts = mergeBillingScheduleTexts(options.texts);
  const timeZone =
    options.timeZone ?? readCompany(data)?.time_zone ?? "Europe/Istanbul";
  // Prepared once per SQL text: the service's statements are a fixed set.
  const statements = new Map<string, SqlStatement>();
  const prepare = (sql: string): SqlStatement => {
    let statement = statements.get(sql);
    if (statement === undefined) {
      statement = data.db.prepare(sql);
      statements.set(sql, statement);
    }
    return statement;
  };
  const get = <T>(sql: string, ...params: SqlValue[]): T | undefined =>
    prepare(sql).get(...params) as T | undefined;
  const all = <T>(sql: string, ...params: SqlValue[]): T[] =>
    prepare(sql).all(...params) as T[];
  const stores = Object.fromEntries(
    Object.entries(BILLING_SCHEDULE_TABLES)
      .filter(([key]) => key !== "schema")
      .map(([key, table]) => [key, createStore<Row>(data, table)])
  ) as BillingScheduleStores;
  const emit = (event: BillingScheduleEvent): void => {
    options.onEvent?.(event);
  };
  const fail: Context["fail"] = (reason, values = {}, fields = {}) => {
    throw billingScheduleError(texts, reason, values, fields);
  };
  const ledger = (): LedgerService =>
    typeof options.ledger === "function" ? options.ledger() : options.ledger;
  const found: Context["found"] = (row, record) =>
    row ?? fail("notFound", { record: texts.records[record] });

  const accrual = (row: Row): Accrual => {
    const live = row.reversed_by === null && row.reversal_of === null;
    const movement = live
      ? ledger().get(row.party_movement_id as MovementId)
      : null;
    return toAccrual(
      row,
      movement === null ? null : asKurus(movement.openAmount)
    );
  };

  const context: Context = {
    data,
    get,
    all,
    stores,
    texts,
    emit,
    tx: (work) => data.transaction(work),
    today: () => instantToZonedTime(Date.parse(data.now()), { timeZone }).date,
    fail,
    invalid: (fields) => {
      if (hasErrors(fields)) fail("invalid", {}, fields);
    },
    found,
    ledger,
    account: (id) => ledger().account(id) ?? fail("accountNotFound"),
    rateOf: (currency, { rate, rates }) => {
      if (currency === BASE_CURRENCY) return BASE_RATE;
      return rate ?? rates?.[currency] ?? fail("rateRequired", { currency });
    },
    roll: (date, rule) =>
      rule !== "none" && !inHolidayCalendar(date)
        ? fail("outsideHolidayCalendar", { date })
        : rollDue(date, rule),
    insertAccrual: (line, rates) => {
      const account = context.account(line.accountId);
      const rate = context.rateOf(account.currency, rates);
      const foreign = account.currency !== BASE_CURRENCY;
      const id = newId() as AccrualId;
      const movement = ledger().post({
        accountId: line.accountId,
        date: line.date,
        dueDate: line.dueDate,
        kind: line.movementKind,
        side: line.side,
        amount: line.amount,
        ...(foreign ? { rate, rateDate: rates.rateDate ?? null } : {}),
        sourceType: ACCRUAL_SOURCE_TYPE,
        sourceId: id,
        reference: line.reference,
        description: line.description ?? "",
      });
      const row = stores.accrual.insert({
        id,
        account_id: line.accountId,
        kind: line.kind,
        side: line.side,
        accrual_key: line.key ?? null,
        schedule_id: line.scheduleId ?? null,
        plan_id: line.planId ?? null,
        installment_id: line.installmentId ?? null,
        recurring_id: line.recurringId ?? null,
        source_type: line.sourceType ?? null,
        source_id: line.sourceId ?? null,
        period: line.period ?? null,
        period_start: line.periodStart ?? null,
        period_end: line.periodEnd ?? null,
        used_days: line.usedDays ?? null,
        period_days: line.periodDays ?? null,
        date: line.date,
        due_date: line.dueDate,
        amount: line.amount,
        currency: account.currency,
        rate: movement.rate,
        rate_date: movement.rateDate,
        amount_base: movement.amountBase,
        party_movement_id: movement.id,
        reference: line.reference,
        description: line.description ?? null,
        reversal_of: null,
        reversed_by: null,
        created_by: data.actor(),
      });
      const posted = toAccrual(row, movement.openAmount);
      emit({ type: "accrual.posted", accrual: posted });
      return posted;
    },
    accrual,
    accrualRow: (id) =>
      found(get<Row>(`${ACCRUAL_SELECT} WHERE id = ?`, id), "accrual"),
    byKey: (key) =>
      get<Row>(
        `${ACCRUAL_SELECT} WHERE accrual_key = ? AND reversal_of IS NULL AND reversed_by IS NULL`,
        key
      ),
    reverse: (row, reason) => {
      const movement = ledger().reverse(row.party_movement_id as MovementId, {
        reason,
      });
      const id = newId() as AccrualId;
      const reversal = stores.accrual.insert({
        ...Object.fromEntries(
          Object.entries(row).filter(([column]) => !OWN_COLUMNS.has(column))
        ),
        id,
        kind: "reversal",
        side: row.side === "debit" ? "credit" : "debit",
        accrual_key: null,
        amount_base: movement.amountBase,
        party_movement_id: movement.id,
        description: reason,
        reversal_of: row.id,
        reversed_by: null,
        created_by: data.actor(),
      });
      stores.accrual.link(row.id as string, "reversed_by", id);
      const written = toAccrual(reversal, null);
      emit({
        type: "accrual.reversed",
        accrual: row.id as AccrualId,
        reversal: written,
      });
      return written;
    },
    reasonFor: (row, reason) =>
      reason ??
      fillText(texts.descriptions.reversal, {
        reference: row.reference as string,
      }),
  };
  return context;
};

export { createContext };
export type { BillingScheduleServiceOptions, Context, NewAccrual, PostRates };
