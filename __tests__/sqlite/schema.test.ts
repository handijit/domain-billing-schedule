import { DatabaseSync } from "node:sqlite";

import {
  createDataContext,
  initCompany,
  migrateDataTables,
  migrateModule,
} from "@handijitcom/data/sqlite";
import {
  createPartyStore,
  migratePartySchema,
} from "@handijitcom/domain-party/sqlite";
import { describe, expect, test } from "vitest";

import { BILLING_SCHEDULE_MOVEMENT_KINDS } from "../../lib/index";
import {
  BILLING_SCHEDULE_MODULE,
  BILLING_SCHEDULE_SCHEMA_SQL,
  BILLING_SCHEDULE_SCHEMA_STEPS,
  BILLING_SCHEDULE_SCHEMA_VERSION,
  BILLING_SCHEDULE_TABLES,
  billingScheduleSchemaVersion,
  createBillingScheduleService,
  migrateBillingScheduleSchema,
} from "../../lib/sqlite";
import { monthly, refused, setup, tl } from "../support/billing";

describe("the schema", () => {
  test("two steps, idempotent, in a transaction the host gives", () => {
    const db = new DatabaseSync(":memory:");
    migrateDataTables(db);
    migratePartySchema(db);
    expect(billingScheduleSchemaVersion(db)).toBe(0);
    let used = 0;
    const transaction = <T>(work: () => T): T => {
      used += 1;
      db.exec("BEGIN");
      try {
        const result = work();
        db.exec("COMMIT");
        return result;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    };
    expect(migrateBillingScheduleSchema(db, { transaction })).toEqual({
      from: 0,
      to: 2,
    });
    expect(used).toBe(1);
    expect(migrateBillingScheduleSchema(db)).toEqual({ from: 2, to: 2 });
    expect(billingScheduleSchemaVersion(db)).toBe(
      BILLING_SCHEDULE_SCHEMA_VERSION
    );
    expect(BILLING_SCHEDULE_SCHEMA_STEPS).toHaveLength(2);
    expect(BILLING_SCHEDULE_SCHEMA_STEPS[0]).toBe(BILLING_SCHEDULE_SCHEMA_SQL);
    const tables = (
      db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'billingschedule_%' ORDER BY name"
        )
        .all() as { name: string }[]
    ).map((row) => row.name);
    expect(tables).toEqual([
      "billingschedule_accrual",
      "billingschedule_charge",
      "billingschedule_due_override",
      "billingschedule_installment",
      "billingschedule_late_rule",
      "billingschedule_plan",
      "billingschedule_plan_change",
      "billingschedule_recurring",
      "billingschedule_recurring_run",
      "billingschedule_recurring_task",
      "billingschedule_revenue_item",
      "billingschedule_schedule",
      "billingschedule_schema",
    ]);
  });

  test("the module as an engine's chain takes it", () => {
    expect(BILLING_SCHEDULE_MODULE.name).toBe("billingschedule");
    expect(BILLING_SCHEDULE_MODULE.layer).toBe("domain");
    expect(BILLING_SCHEDULE_MODULE.after).toEqual(["party"]);
    expect(BILLING_SCHEDULE_MODULE.steps).toBe(BILLING_SCHEDULE_SCHEMA_STEPS);
    expect(
      BILLING_SCHEDULE_MODULE.tables.map((table) => table.name).sort()
    ).toEqual([
      "billingschedule_accrual",
      "billingschedule_charge",
      "billingschedule_due_override",
      "billingschedule_installment",
      "billingschedule_late_rule",
      "billingschedule_plan",
      "billingschedule_plan_change",
      "billingschedule_recurring",
      "billingschedule_recurring_run",
      "billingschedule_recurring_task",
      "billingschedule_revenue_item",
      "billingschedule_schedule",
      "billingschedule_schema",
    ]);
    expect(Object.isFrozen(BILLING_SCHEDULE_MODULE)).toBe(true);
    // The declarations agree with the SQL: every declared column exists.
    const db = new DatabaseSync(":memory:");
    migrateDataTables(db);
    migratePartySchema(db);
    migrateBillingScheduleSchema(db);
    for (const [key, table] of Object.entries(BILLING_SCHEDULE_TABLES)) {
      if (key === "schema") continue;
      const columns = new Set(
        (
          db.prepare(`PRAGMA table_info(${table.name})`).all() as {
            name: string;
          }[]
        ).map((c) => c.name)
      );
      for (const column of Object.keys(table.columns))
        expect(columns.has(column), `${table.name}.${column}`).toBe(true);
    }
  });
});

describe("a file of version 1", () => {
  test("its rows stay as they are and take the new work", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    migrateDataTables(db);
    migratePartySchema(db);
    migrateModule(db, {
      name: "billingschedule",
      steps: [BILLING_SCHEDULE_SCHEMA_SQL],
    });
    const data = createDataContext(db, {
      now: () => Date.parse("2026-11-12T07:00:00.000Z"),
    });
    const party = createPartyStore(data, {
      kinds: BILLING_SCHEDULE_MOVEMENT_KINDS,
    });
    const ali = party.accounts.ensure(
      party.contacts.save({ kind: "customer", name: "Ali" }).id
    ).id;
    // A plan of one posted line and a recurring charge, as version 1 wrote them.
    const at = "2026-10-01T00:00:00.000Z";
    const id = (n: number): string =>
      `0193a3c4-7e21-7a3b-9c4d-0000000000${String(n)}`;
    const insert = (table: string, row: Record<string, string | number>) =>
      db
        .prepare(
          `INSERT INTO ${table} (${Object.keys(row).join(", ")}) VALUES (${Object.keys(
            row
          )
            .map(() => "?")
            .join(", ")})`
        )
        .run(...Object.values(row));
    const common = { version: 1, created_at: at, updated_at: at };
    insert("billingschedule_plan", {
      ...common,
      id: id(10),
      account_id: ali,
      kind: "installment",
      direction: "receivable",
      name: "Eski",
      date: "2026-10-01",
      currency: "TRY",
      total: 1000,
      count: 1,
      method: "equal",
      accrue: "on_create",
      business_day: "none",
      status: "active",
    });
    const movement = party.ledger.post({
      accountId: ali,
      date: "2026-10-01",
      dueDate: "2026-10-31",
      kind: "installment",
      side: "debit",
      amount: tl(10),
      sourceType: "billingschedule.accrual",
      sourceId: id(12),
    });
    db.exec("PRAGMA foreign_keys = OFF");
    insert("billingschedule_installment", {
      ...common,
      id: id(11),
      plan_id: id(10),
      seq: 1,
      kind: "installment",
      due_date: "2026-10-31",
      amount: 1000,
      status: "accrued",
      accrual_id: id(12),
    });
    insert("billingschedule_accrual", {
      ...common,
      id: id(12),
      account_id: ali,
      kind: "installment",
      side: "debit",
      accrual_key: `installment:${id(11)}`,
      plan_id: id(10),
      installment_id: id(11),
      date: "2026-10-01",
      due_date: "2026-10-31",
      amount: 1000,
      currency: "TRY",
      rate: 1_000_000,
      amount_base: 1000,
      party_movement_id: movement.id,
      reference: "Eski",
      description: "Eski 1. taksit",
    });
    insert("billingschedule_recurring", {
      ...common,
      id: id(13),
      name: "Kira",
      name_sort: "kira",
      rule: '{"schema":1,"frequency":"monthly","start":"2026-11-01"}',
      account_id: ali,
      amount: 500,
      currency: "TRY",
      status: "active",
    });
    db.exec("PRAGMA foreign_keys = ON");
    expect(migrateBillingScheduleSchema(db)).toEqual({ from: 1, to: 2 });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    const service = createBillingScheduleService(data, {
      ledger: party.ledger,
    });
    const plan = service.getPlan(id(10) as never);
    expect([
      plan.revenueItemId,
      plan.installments[0]?.effectiveDueDate,
    ]).toEqual([null, "2026-10-31"]);
    expect(service.listOverdue()[0]).toMatchObject({
      purpose: null,
      daysOverdue: 12,
    });
    expect(service.runRecurring({ asOf: "2026-11-12" }).created).toHaveLength(
      1
    );
    const change = service.changePlan({
      planId: plan.id,
      version: plan.version,
      date: "2026-11-12",
      reason: "Yeniden",
      count: 3,
      firstDue: "2026-12-31",
    });
    expect(change.after.lines.map((line) => line.amount)).toEqual([
      333, 333, 334,
    ]);
    expect(party.ledger.balance(ali).balance).toBe(1500);
  });
});

describe("the service's options", () => {
  test("the ledger is required; an object or a function; today from the company's zone", () => {
    const db = new DatabaseSync(":memory:");
    migrateDataTables(db);
    migratePartySchema(db);
    migrateBillingScheduleSchema(db);
    // 23:30 UTC on 12 November is already the 13th in Istanbul, still the 12th in New York.
    const data = createDataContext(db, {
      now: () => Date.parse("2026-11-12T23:30:00.000Z"),
    });
    const party = createPartyStore(data, {
      kinds: BILLING_SCHEDULE_MOVEMENT_KINDS,
    });
    expect(() => createBillingScheduleService(data, {} as never)).toThrow(
      TypeError
    );
    expect(() =>
      createBillingScheduleService(data, undefined as never)
    ).toThrow(TypeError);
    const ali = party.accounts.ensure(
      party.contacts.save({ kind: "customer", name: "Ali" }).id
    ).id;
    const istanbul = createBillingScheduleService(data, {
      ledger: party.ledger,
    });
    istanbul.accrue({ accountId: ali, amount: tl(1), date: "2026-11-12" });
    expect(istanbul.listOverdue()).toHaveLength(1);
    initCompany(data, {
      id: "0193a3c4-7e21-7a3b-9c4d-00000000f001",
      name: "Acme",
      time_zone: "America/New_York",
    });
    const newYork = createBillingScheduleService(data, {
      ledger: party.ledger,
    });
    expect(newYork.listOverdue()).toEqual([]);
    const given = createBillingScheduleService(data, {
      ledger: party.ledger,
      timeZone: "Europe/Istanbul",
    });
    expect(given.listOverdue()).toHaveLength(1);
  });

  test("a program's words replace the module's", () => {
    const { service } = setup({
      texts: { errors: { notFound: "{record} yok." } },
    });
    let message = "";
    try {
      service.getPlan("0193a3c4-7e21-7a3b-9c4d-000000000000" as never);
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toBe("Ödeme planı yok.");
  });

  test("a change names its version; a stale one is data's VERSION_CONFLICT", () => {
    const { service, ali } = setup();
    const schedule = service.saveSchedule({
      accountId: ali,
      amount: tl(1),
      rule: monthly("2026-11-01"),
      startsOn: "2026-11-01",
    });
    const { id, version, ...rest } = schedule;
    expect(
      refused(() => service.saveSchedule({ ...rest, id }), "invalid")
    ).toEqual({ version: "Bu alan zorunlu." });
    service.saveSchedule({ ...rest, id, version, amount: tl(2) });
    expect(() => service.saveSchedule({ ...rest, id, version })).toThrow(
      expect.objectContaining({ code: "VERSION_CONFLICT" })
    );
    const charge = service.saveRecurring({
      name: "R",
      rule: monthly("2026-11-01"),
      accountId: ali,
      amount: tl(1),
    });
    expect(
      refused(
        () =>
          service.saveRecurring({
            id: charge.id,
            version: 0,
            name: "R",
            rule: charge.rule,
            accountId: ali,
            amount: tl(1),
          }),
        "invalid"
      )
    ).toEqual({ version: "Bu alan zorunlu." });
    refused(
      () =>
        service.saveRecurring({
          name: "R",
          rule: { schema: 1 } as never,
          accountId: ali,
          amount: tl(1),
        }),
      "invalid"
    );
  });

  test("an on_due line of nothing is cancelled when it falls due", () => {
    const { service, ali } = setup();
    const plan = service.createPlan({
      accountId: ali,
      name: "Küçük",
      date: "2026-11-01",
      total: 2 as never,
      count: 3,
      firstDue: "2026-11-01",
      accrue: "on_due",
    });
    const run = service.runPlans({ upTo: "2026-11-01" });
    expect(run.created).toEqual([]);
    expect(service.getPlan(plan.id).installments.map((l) => l.status)).toEqual([
      "cancelled",
      "planned",
      "planned",
    ]);
    expect(service.listAccruals({ includeReversed: true }).total).toBe(0);
    // Its line of nothing stays cancelled when the plan is.
    const cancelled = service.cancelPlan(plan.id, plan.version);
    expect(cancelled.plan.installments.map((l) => l.status)).toEqual([
      "cancelled",
      "cancelled",
      "cancelled",
    ]);
  });
});
