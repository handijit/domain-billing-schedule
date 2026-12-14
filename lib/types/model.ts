import type { Kurus, Rate6 } from "@handijitcom/decimal";
import type { AccountId, MovementId } from "@handijitcom/domain-party";
import type { CalendarRule } from "@handijitcom/recurrence";

import type {
  AccrualId,
  InstallmentId,
  PlanId,
  RecurringId,
  ScheduleId,
} from "./ids";

/** Who owes: the account (a receivable, posted as a debit) or the company (a payable, a credit). */
type Direction = "receivable" | "payable";

/** The side of the party ledger a line is posted on. */
type AccrualSide = "debit" | "credit";

/** What a due date on a weekend day or a public holiday does: stays, or moves to a business day. */
type BusinessDayRule = "none" | "forward" | "backward";

/** How a period the service covers in part is charged: whole, or by its days. */
type Proration = "none" | "daily";

/** What a payment plan is for. */
type PlanKind = "installment" | "contract" | "other";

/** How a plan's lines are worked out: equal parts, or the lines as given. */
type PlanMethod = "equal" | "manual";

/** When a plan's lines are posted: all when it is made, each on its due date, or never. */
type AccrueMode = "on_create" | "on_due" | "none";

/** Where a plan stands. */
type PlanStatus = "active" | "cancelled";

/** A plan line: the down payment or an instalment. */
type InstallmentKind = "down_payment" | "installment";

/** Where a plan line stands. */
type InstallmentStatus = "planned" | "accrued" | "cancelled";

/** Where a schedule or a recurring charge stands. */
type RunStatus = "active" | "paused" | "ended";

/**
 * What wrote an accrual line: a schedule's period, a plan line, a charge by hand, a recurring
 * charge's occurrence, or the reversal of one of them.
 */
type AccrualKind =
  "periodic" | "installment" | "manual" | "recurring" | "reversal";

/** The version and times every main record carries (ORTAK §3). */
type RecordMeta = {
  version: number;
  createdAt: string;
  updatedAt: string;
};

/**
 * A periodic charge (dönemsel borçlandırma) of a party account: an amount every period of a
 * calendar rule, from a start to an end, each period charged once.
 */
type Schedule = RecordMeta & {
  id: ScheduleId;
  accountId: AccountId;
  /** The record it charges for (`contract.contract`, `safekeeping.item`), or null. */
  sourceType: string | null;
  sourceId: string | null;
  /** A full period's amount, in the account's currency. */
  amount: Kurus;
  currency: string;
  /** The periods: a calendar rule without a time, exceptions or holiday handling. */
  rule: CalendarRule;
  /** The first day the service is given. */
  startsOn: string;
  /** The last day it is given, or null while it runs on. */
  endsOn: string | null;
  proration: Proration;
  /** Days from the start of a period (or of the service, when later) to its due date. */
  dueOffsetDays: number;
  businessDay: BusinessDayRule;
  status: RunStatus;
  description: string | null;
};

/** A payment plan (ödeme planı) of a party account: a down payment and instalments. */
type Plan = RecordMeta & {
  id: PlanId;
  accountId: AccountId;
  kind: PlanKind;
  direction: Direction;
  /** The record it pays for (a sale, a contract), or null. */
  sourceType: string | null;
  sourceId: string | null;
  name: string;
  /** The plan's day (the sale, the contract). */
  date: string;
  currency: string;
  /** The whole amount, the down payment included. */
  total: Kurus;
  downPayment: Kurus;
  /** How many lines after the down payment. */
  count: number;
  method: PlanMethod;
  accrue: AccrueMode;
  businessDay: BusinessDayRule;
  status: PlanStatus;
  note: string | null;
};

/** A line of a payment plan. */
type Installment = RecordMeta & {
  id: InstallmentId;
  planId: PlanId;
  /** 0 for the down payment, then 1, 2 … in due order. */
  seq: number;
  kind: InstallmentKind;
  dueDate: string;
  amount: Kurus;
  status: InstallmentStatus;
  /** The accrual line that posted it, or null. */
  accrualId: AccrualId | null;
};

/** A plan with its lines, in `seq` order. */
type PlanDetail = Plan & {
  installments: Installment[];
};

/** An accrual line (tahakkuk): a charge (or a credit) posted to the party ledger once. */
type Accrual = {
  id: AccrualId;
  createdAt: string;
  accountId: AccountId;
  kind: AccrualKind;
  side: AccrualSide;
  /** The unique key that makes generating it again write nothing, or null. */
  key: string | null;
  scheduleId: ScheduleId | null;
  planId: PlanId | null;
  installmentId: InstallmentId | null;
  recurringId: RecurringId | null;
  sourceType: string | null;
  sourceId: string | null;
  /** The period (`YYYY-MM` of its first day, or `YYYY`), or null. */
  period: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  /** For a prorated period: the days charged and the period's days; null otherwise. */
  usedDays: number | null;
  periodDays: number | null;
  date: string;
  dueDate: string;
  amount: Kurus;
  currency: string;
  rate: Rate6;
  rateDate: string | null;
  amountBase: Kurus;
  /** The party ledger's movement that posts it. */
  partyMovementId: MovementId;
  reference: string;
  description: string | null;
  /** The line this one reverses, or null. */
  reversalOf: AccrualId | null;
  /** The line that reversed this one, or null. */
  reversedBy: AccrualId | null;
  /** What the party ledger still has open of it (null for a reversed line or a reversal). */
  openAmount: Kurus | null;
};

/** An accrual line past its due date with something still open on the ledger. */
type OverdueAccrual = Accrual & {
  openAmount: Kurus;
  /** Days past the due date on the day asked for. */
  daysOverdue: number;
};

/**
 * A recurring charge (tekrarlayan tahakkuk) of a party account: its amount on every occurrence
 * of a calendar rule, each occurrence charged once.
 */
type Recurring = RecordMeta & {
  id: RecurringId;
  name: string;
  rule: CalendarRule;
  accountId: AccountId;
  amount: Kurus;
  /** The account's currency. */
  currency: string;
  status: RunStatus;
  note: string | null;
  /** The next occurrence's day not charged yet, or null (ended rule, or not active). */
  nextOn: string | null;
};

export type {
  Accrual,
  AccrualKind,
  AccrualSide,
  AccrueMode,
  BusinessDayRule,
  Direction,
  Installment,
  InstallmentKind,
  InstallmentStatus,
  OverdueAccrual,
  Plan,
  PlanDetail,
  PlanKind,
  PlanMethod,
  PlanStatus,
  Proration,
  RecordMeta,
  Recurring,
  RunStatus,
  Schedule,
};
