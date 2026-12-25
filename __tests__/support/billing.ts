import { DatabaseSync } from "node:sqlite";

import { createDataContext, migrateDataTables } from "@handijitcom/data/sqlite";
import type { DataContext } from "@handijitcom/data/sqlite";
import { asKurus, asRate6 } from "@handijitcom/decimal";
import type { Kurus, Rate6 } from "@handijitcom/decimal";
import { openItemsOnSql } from "@handijitcom/domain-party";
import type { AccountId } from "@handijitcom/domain-party";
import {
  createPartyStore,
  migratePartySchema,
} from "@handijitcom/domain-party/sqlite";
import { expect } from "vitest";

import { BILLING_SCHEDULE_MOVEMENT_KINDS } from "../../lib/index";
import type { BillingScheduleRefusal } from "../../lib/index";
import type {
  BillingScheduleService,
  BillingScheduleServiceOptions,
} from "../../lib/sqlite";
import {
  createBillingScheduleService,
  migrateBillingScheduleSchema,
} from "../../lib/sqlite";

/** 12 November 2026, 10:00 in Istanbul. */
const NOW = Date.parse("2026-11-12T07:00:00.000Z");

/** A fresh in-memory database with data's tables, the party module's and this module's. */
const openDb = (): DatabaseSync => {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  migrateDataTables(db);
  migratePartySchema(db);
  migrateBillingScheduleSchema(db);
  return db;
};

/**
 * The service over a fresh database, wired to `@handijitcom/domain-party`'s real store (it posts
 * through its ledger, with this module's movement kinds registered), a clock at `NOW` (each
 * write 1 ms later), signed in as `ayse`. Two TRY party accounts are there, `ali` (a customer)
 * and `supplier`, and `usd`, Ali's USD account.
 */
const setup = (
  options: Partial<BillingScheduleServiceOptions> = {},
  { start = NOW } = {}
) => {
  const db = openDb();
  let now = start;
  const data: DataContext = createDataContext(db, {
    now: () => (now += 1),
    actor: () => "ayse",
  });
  const moves: Record<string, number>[] = [];
  const party = createPartyStore(data, {
    kinds: BILLING_SCHEDULE_MOVEMENT_KINDS,
    onAccountMerge: (from, to) => {
      moves.push(service.movePartyAccount(from, to));
    },
  });
  const service: BillingScheduleService = createBillingScheduleService(data, {
    ledger: () => party.ledger,
    timeZone: "Europe/Istanbul",
    ...options,
  });
  const aliContact = party.contacts.save({
    kind: "customer",
    name: "Ali Veli",
  });
  const ali = party.accounts.ensure(aliContact.id).id;
  const supplierContact = party.contacts.save({
    kind: "supplier",
    name: "Tedarikçi AŞ",
  });
  const supplier = party.accounts.ensure(supplierContact.id).id;
  const usd = party.accounts.ensure(aliContact.id, "USD").id;
  /** A party account's balance in its own currency: above zero, it owes us. */
  const balanceOf = (id: AccountId): number => party.ledger.balance(id).balance;
  /** A collection of `amount` on `date`, matched to the oldest due debit first. */
  const collect = (id: AccountId, amount: Kurus, date: string) => {
    const movement = party.ledger.post({
      accountId: id,
      date,
      kind: "collection",
      side: "credit",
      amount,
    });
    party.ledger.autoAllocate(id, { movementId: movement.id });
    return movement;
  };
  return {
    db,
    data,
    service,
    party,
    aliContact,
    ali,
    supplier,
    usd,
    balanceOf,
    collect,
    /** What `movePartyAccount` answered for each account merge. */
    moves,
  };
};

/** What was open at the end of a day, as `@handijitcom/domain-party` reads a past day. */
const openOn = ({ db }: { db: DatabaseSync }, day: string) =>
  db
    .prepare(
      `SELECT account_id, side, open_amount FROM ${openItemsOnSql("?")} ORDER BY date, movement_id`
    )
    .all(day)
    .map((row) => ({ ...row }));

/** Lira as kuruş: 1.234,56 → 123456. */
const tl = (lira: number): Kurus => asKurus(Math.round(lira * 100));

/** A rate as six-decimal units: 40 → 40 000 000. */
const rate = (value: number): Rate6 => asRate6(Math.round(value * 1_000_000));

/** A UUIDv7 that names no record (fixed, readable in failures). */
const MISSING = "0193a3c4-7e21-7a3b-9c4d-000000000000";

/** A monthly rule from a day. */
const monthly = (start: string) =>
  ({ schema: 1, frequency: "monthly", start }) as const;

/** Runs `work` and expects a refusal with this reason (and code, when given). */
const refused = (
  work: () => unknown,
  reason: BillingScheduleRefusal,
  code?: string
): Record<string, unknown> => {
  let caught: unknown;
  try {
    work();
  } catch (error) {
    caught = error;
  }
  const error = caught as {
    name: string;
    code: string;
    details: { reason: string };
    fields: { field: string; message: string }[];
  };
  expect(error?.name).toBe("BillingScheduleError");
  expect(error.details.reason).toBe(reason);
  if (code !== undefined) expect(error.code).toBe(code);
  return Object.fromEntries(
    error.fields.map(({ field, message }) => [field, message])
  );
};

export { MISSING, monthly, NOW, openDb, openOn, rate, refused, setup, tl };
