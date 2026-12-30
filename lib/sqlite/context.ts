import { isCalendarDate, newId } from "@handijitcom/data";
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
  BILLING_SCHEDULE_RECORD_TYPES,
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
  AccrualPurpose,
  AccrualSide,
  BillingScheduleEvent,
  BillingScheduleRefusal,
  BillingScheduleTextOverrides,
  BillingScheduleTexts,
  BusinessDayRule,
  DatedPayment,
  FieldErrors,
  InstallmentId,
  Plan,
  PlanId,
  RateOptions,
  RecurringId,
  RecurringTask,
  RevenueItem,
  RevenueItemId,
  ScheduleId,
} from "@handijitcom/domain-billing-schedule";
import type {
  Account,
  AccountId,
  Allocation,
  LedgerService,
  Movement,
  MovementId,
  MovementQuery,
} from "@handijitcom/domain-party";

import { toAccrual, toRevenueItem } from "./rows";
import { BILLING_SCHEDULE_TABLES } from "./tables";

/**
 * The party ledger as this module uses it: the service face every module calls, and three of the
 * party store's own reads and writes for what needs them. `createPartyStore`'s `ledger` has all.
 */
type BillingLedger = LedgerService & {
  /** What a debt was matched with: late interest, plan changes and discounts need it. */
  allocations?: (movementId: MovementId) => readonly Allocation[];
  /** An account's movements: late interest and discounts of its whole ledger need it. */
  movements?: (query: MovementQuery) => {
    rows: readonly Movement[];
    total: number;
  };
  /** The payment day of an open debt: a postponement sets it too when it is there. */
  setDue?: (input: { movementId: MovementId; dueOn: string | null }) => unknown;
};

/** A debt's payment day as the party ledger keeps it. */
type AgreedDue = {
  dueOn: string;
  /** What is due on which day, the earliest first; null for a debt due on one day. */
  parts: readonly { dueOn: string; amount: number }[] | null;
};

/** What a recurring task's handler is given. */
type RecurringTaskCall = {
  task: RecurringTask;
  occurrence: {
    /** The occurrence's stable key: its planned day. */
    key: string;
    planned: string;
    /** The day it falls on (moved off a holiday by the rule). */
    date: string;
  };
};

/**
 * The host's work for one kind of recurring task, inside the run's transaction: makes the record
 * and answers its type and id (or null when there is none to name). A throw undoes the run.
 */
type RecurringTaskHandler = (
  call: RecurringTaskCall
) => { type: string; id: string } | null;

/** Options of `createBillingScheduleService`. */
type BillingScheduleServiceOptions = {
  /**
   * The party ledger's service face (`@handijitcom/domain-party`'s `LedgerService`, data contract
   * §7.2), or a function that gives it (required). Every accrual line is posted through it in the
   * same transaction, and what a line leaves open is read from it. The party store must know
   * `BILLING_SCHEDULE_MOVEMENT_KINDS` (`createPartyStore({ kinds })`). Late interest, discounts
   * and plan changes also need the store's `allocations` and `movements`: pass its `ledger`.
   */
  ledger: BillingLedger | (() => BillingLedger);
  /**
   * The company's IANA time zone, where "today" is taken (`listOverdue`); default the file's
   * company record (`data_company.time_zone`), else `Europe/Istanbul`.
   */
  timeZone?: string;
  /**
   * The ledger movements of the whole debt a plan that posts nothing (`accrue: "none"`) lays out:
   * its sale's or invoice's (the down payment in it), and a later financing charge's. What is paid of its lines is worked
   * out from what these leave open. A plan's standing or change without it is a `TypeError`;
   * late interest leaves such plans out.
   */
  planDebts?: (plan: Plan) => readonly MovementId[];
  /** What the host does on a recurring task's occurrence, by the task's kind. */
  recurringHandlers?: Readonly<Record<string, RecurringTaskHandler>>;
  /** The program's words over `BILLING_SCHEDULE_TEXTS`. */
  texts?: BillingScheduleTextOverrides;
  /**
   * Told of every write (`BillingScheduleEvent`) in its transaction, after it; a throw undoes
   * the write. The host's hook for its own records (an invoice draft, a notice).
   */
  onEvent?: (event: BillingScheduleEvent) => void;
};

/** The base of a movement known by itself. */
const MOVEMENT_TYPE = "party.movement";

/** What a debt is known by: a record's type and id. */
type DebtBase = { type: string; id: string };

/** The part of a movement its base is read from. */
type BaseMovement = Pick<
  Movement,
  "id" | "accountId" | "sourceType" | "sourceId"
>;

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
  revenueItemId?: RevenueItemId | null;
  purpose?: AccrualPurpose | null;
  sourceType?: string | null;
  sourceId?: string | null;
  period?: string | null;
  periodStart?: string | null;
  periodEnd?: string | null;
  usedDays?: number | null;
  periodDays?: number | null;
  date: string;
  /** The day the debt counts from, when it is written again on a later one. Default `date`. */
  countsFrom?: string;
  dueDate: string;
  /** The day the ledger expects it on, when it was postponed. Default `dueDate`. */
  effectiveDueDate?: string;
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
  options: BillingScheduleServiceOptions;
  get: <T>(sql: string, ...params: SqlValue[]) => T | undefined;
  all: <T>(sql: string, ...params: SqlValue[]) => T[];
  run: (sql: string, ...params: SqlValue[]) => void;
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
  /** Refuses the days given (`undefined` is not) that are no date, field by field. */
  checkDays: (days: Readonly<Record<string, string | undefined>>) => void;
  /** A live row, or `notFound` naming `record` (one of `BILLING_SCHEDULE_TEXTS.records`). */
  found: <T>(
    row: T | undefined,
    record: keyof BillingScheduleTexts["records"]
  ) => T;
  ledger: () => BillingLedger;
  /** A movement's live allocations, each with its day. */
  allocations: (id: MovementId) => readonly Allocation[];
  /** The same as payments of the debt. */
  payments: (id: MovementId) => DatedPayment[];
  /** A live revenue item, or `notFound`; null stays null. */
  revenueItem: (id: RevenueItemId | null | undefined) => RevenueItem | null;
  /** The postponement in force of a record, or undefined. */
  postponementOf: (type: string, id: string) => Row | undefined;
  /** The day a record is expected on by its postponement, or null. */
  postponedTo: (type: string, id: string) => string | null;
  /** What the party ledger says a debt is to be paid by (`setDue`), or null when nothing is said. */
  agreedDue: (id: MovementId) => AgreedDue | null;
  /**
   * What a debt posted by a movement is known by in the postponements and the charges: its source,
   * or the movement itself when it has none or stands beside another of its source (`isPart`).
   */
  baseOf: (movement: BaseMovement) => DebtBase;
  /**
   * The movements of the account a merge brought beside one of the same source and that were taken
   * back since: what was charged on them counts for the debt that took their place.
   */
  replacedParts: (movement: BaseMovement) => string[];
  /** A party account, or `accountNotFound`. */
  account: (id: AccountId) => Account;
  /** The rate to post an account's line with: 1 for TRY, else the one given or `rateRequired`. */
  rateOf: (currency: string, rates: PostRates) => Rate6;
  /** A due date moved off a holiday, or `outsideHolidayCalendar`. */
  roll: (date: string, rule: BusinessDayRule) => string;
  insertAccrual: (line: NewAccrual, rates: PostRates) => Accrual;
  /**
   * The day a line under a key is written on: its own, or `postedOn` when it was written before
   * and taken back (it then counts from its own day). `owner` is the line's schedule or plan.
   */
  dayOf: (
    key: string,
    owner: { schedule_id: string } | { plan_id: string },
    date: string,
    postedOn: string | undefined
  ) => { date: string; countsFrom?: string };
  accrual: (row: Row) => Accrual;
  accrualRow: (id: AccrualId) => Row;
  /** A live line posted under `key` (neither reversed nor a reversal), or undefined. */
  byKey: (key: string) => Row | undefined;
  /**
   * Reverses a line: a reversal row and the party ledger's reversal, in this transaction. `date`:
   * the day it is taken back on, never before the line's own; default today, so that a statement
   * up to a day already past reads the same afterwards. What had paid
   * it goes on to the account's next debt; `isPostedAgain` leaves it for the caller to match.
   */
  reverse: (
    row: Row,
    reason: string,
    date?: string,
    options?: { isPostedAgain?: boolean }
  ) => Accrual;
  /** A line's reversal reason: the one given, else "İptal: <reference>". */
  reasonFor: (row: Row, reason: string | null | undefined) => string;
};

/** A day as a sentence shows it: `GG.AA.YYYY`. */
const dayTr = (date: string): string => date.split("-").toReversed().join(".");

/** The `WHERE` of a list by the columns given; one left out (`undefined`) is not filtered on. */
const filtersOf = (
  pairs: readonly (readonly [string, SqlValue | undefined])[]
): { where: string[]; params: SqlValue[] } => {
  const where: string[] = [];
  const params: SqlValue[] = [];
  for (const [column, value] of pairs) {
    if (value === undefined) continue;
    where.push(column.includes("?") ? column : `${column} = ?`);
    params.push(value);
  }
  return { where, params };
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
  const ledger = (): BillingLedger =>
    typeof options.ledger === "function" ? options.ledger() : options.ledger;
  const found: Context["found"] = (row, record) =>
    row ?? fail("notFound", { record: texts.records[record] });

  const postponementOf: Context["postponementOf"] = (type, id) =>
    get<Row>(
      "SELECT * FROM billingschedule_due_override WHERE source_key = ? AND deleted_at IS NULL",
      `${type}:${id}`
    );
  const postponedTo: Context["postponedTo"] = (type, id) =>
    (postponementOf(type, id)?.effective_date as string | undefined) ?? null;
  /** A file without the party ledger's payment days says nothing of them. */
  const hasAgreedDues = (): boolean =>
    get(
      "SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'party_item_due'"
    ) !== undefined;
  const agreedDue: Context["agreedDue"] = (id) => {
    if (!hasAgreedDues()) return null;
    // Every column: a party file older than its version 11 has no `parts`.
    const row = get<{ due_on: string; parts?: string | null }>(
      "SELECT * FROM party_item_due WHERE movement_id = ? AND deleted_at IS NULL",
      id
    );
    if (row === undefined) return null;
    const { due_on: dueOn, parts } = row;
    return {
      dueOn,
      parts:
        typeof parts === "string"
          ? (JSON.parse(parts) as { dueOn: string; amount: number }[])
          : null,
    };
  };
  const isPart = (id: string): boolean =>
    get(
      "SELECT 1 FROM party_movement WHERE id = ? AND part_id IS NOT NULL",
      id
    ) !== undefined;
  const baseOf: Context["baseOf"] = ({ id, sourceId, sourceType }) =>
    sourceType === null || sourceId === null || isPart(id)
      ? { type: MOVEMENT_TYPE, id }
      : { type: sourceType, id: sourceId };
  const replacedParts: Context["replacedParts"] = ({
    accountId,
    sourceId,
    sourceType,
  }) =>
    all<{ id: string }>(
      `SELECT id FROM party_movement WHERE account_id = ? AND source_type = ? AND source_id = ?
        AND part_id IS NOT NULL AND reversed_by IS NOT NULL`,
      accountId,
      sourceType,
      sourceId
    ).map(({ id }) => id);
  /** A plan line's accrual is postponed by its line, any other by itself. */
  const accrualPostponedTo = (row: Row): string | null =>
    row.installment_id === null
      ? postponedTo(ACCRUAL_SOURCE_TYPE, row.id as string)
      : postponedTo(
          BILLING_SCHEDULE_RECORD_TYPES.installment,
          row.installment_id as string
        );

  const accrual = (row: Row): Accrual => {
    const live = row.reversed_by === null && row.reversal_of === null;
    const movement = live
      ? ledger().get(row.party_movement_id as MovementId)
      : null;
    return toAccrual(
      row,
      movement === null ? null : asKurus(movement.openAmount),
      accrualPostponedTo(row)
    );
  };

  const allocations: Context["allocations"] = (id) => {
    const face = ledger();
    if (face.allocations === undefined)
      throw new TypeError(
        "createBillingScheduleService: pass createPartyStore's ledger; its allocations are needed here"
      );
    return face.allocations(id);
  };

  const context: Context = {
    data,
    options,
    get,
    all,
    run: (sql, ...params) => {
      prepare(sql).run(...params);
    },
    stores,
    texts,
    emit,
    tx: (work) => data.transaction(work),
    today: () => instantToZonedTime(Date.parse(data.now()), { timeZone }).date,
    fail,
    invalid: (fields) => {
      if (hasErrors(fields)) fail("invalid", {}, fields);
    },
    checkDays: (days) => {
      context.invalid(
        Object.fromEntries(
          Object.entries(days)
            .filter(([, day]) => day !== undefined && !isCalendarDate(day))
            .map(([field]) => [field, texts.fields.invalidDate])
        )
      );
    },
    found,
    ledger,
    allocations,
    payments: (id) =>
      allocations(id).map(({ date, amount }) => ({ date, amount })),
    revenueItem: (id) =>
      id === undefined || id === null
        ? null
        : toRevenueItem(found(stores.revenueItem.get(id), "revenueItem")),
    postponementOf,
    postponedTo,
    agreedDue,
    baseOf,
    replacedParts,
    account: (id) => ledger().account(id) ?? fail("accountNotFound"),
    rateOf: (currency, { rate, rates }) => {
      if (currency === BASE_CURRENCY) return BASE_RATE;
      return rate ?? rates?.[currency] ?? fail("rateRequired", { currency });
    },
    roll: (date, rule) =>
      rule !== "none" && !inHolidayCalendar(date)
        ? fail("outsideHolidayCalendar", { date: dayTr(date) })
        : rollDue(date, rule),
    dayOf: (key, owner, date, postedOn) => {
      if (postedOn === undefined || postedOn <= date) return { date };
      const [[column, id]] = Object.entries(owner) as [[string, string]];
      // By the owner's index: the key's own holds the live lines alone.
      const before = get(
        `SELECT 1 AS found FROM billingschedule_accrual
         WHERE ${column} = ? AND accrual_key = ? AND reversed_by IS NOT NULL LIMIT 1`,
        id,
        key
      );
      return before === undefined
        ? { date }
        : { date: postedOn, countsFrom: date };
    },
    insertAccrual: (line, rates) => {
      const account = context.account(line.accountId);
      const rate = context.rateOf(account.currency, rates);
      const foreign = account.currency !== BASE_CURRENCY;
      const id = newId() as AccrualId;
      const movement = ledger().post({
        accountId: line.accountId,
        date: line.date,
        ...(line.countsFrom === undefined
          ? {}
          : { countsFrom: line.countsFrom }),
        dueDate: line.effectiveDueDate ?? line.dueDate,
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
        revenue_item_id: line.revenueItemId ?? null,
        purpose: line.purpose ?? null,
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
      const posted = toAccrual(
        row,
        movement.openAmount,
        line.effectiveDueDate ?? null
      );
      emit({ type: "accrual.posted", accrual: posted });
      return posted;
    },
    accrual,
    accrualRow: (id) =>
      found(get<Row>(`${ACCRUAL_SELECT} WHERE id = ?`, id), "accrual"),
    byKey: (key) =>
      get<Row>(
        `${ACCRUAL_SELECT} WHERE accrual_key = ? AND reversal_of IS NULL AND reversed_by IS NULL
           AND deleted_at IS NULL`,
        key
      ),
    reverse: (row, reason, date, { isPostedAgain = false } = {}) => {
      const posted = row.date as string;
      const given = date ?? context.today();
      const day = given < posted ? posted : given;
      const movement = ledger().reverse(row.party_movement_id as MovementId, {
        reason,
        date: day,
        settle: !isPostedAgain,
      });
      const id = newId() as AccrualId;
      const reversal = stores.accrual.insert({
        ...Object.fromEntries(
          Object.entries(row).filter(([column]) => !OWN_COLUMNS.has(column))
        ),
        id,
        kind: "reversal",
        date: day,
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
      // A line that is gone has no day to be expected on.
      const postponement = postponementOf(
        ACCRUAL_SOURCE_TYPE,
        row.id as string
      );
      if (postponement !== undefined)
        stores.postponement.remove(
          postponement.id as string,
          postponement.version as number
        );
      const written = toAccrual(reversal, null, null);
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

export { createContext, dayTr, filtersOf, MOVEMENT_TYPE };
export type {
  BillingLedger,
  BillingScheduleServiceOptions,
  Context,
  NewAccrual,
  PostRates,
  RecurringTaskCall,
  RecurringTaskHandler,
};
