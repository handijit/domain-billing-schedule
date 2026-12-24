// An invoice cancelled and issued anew: its plan goes to the new one with every line of it, and
// nothing the account owes, is paid or is waiting for changes.
import { asPct2 } from "@handijitcom/decimal";
import { createUndoStack } from "@handijitcom/data/sqlite";
import { describe, expect, test } from "vitest";

import type { BillingScheduleEvent, PlanInput } from "../../lib/index";
import { BILLING_SCHEDULE_TABLES } from "../../lib/sqlite";
import { MISSING, refused, setup, tl } from "../support/billing";

const OLD = "0193a3c4-7e21-7a3b-9c4d-00000000e001";
const NEW = "0193a3c4-7e21-7a3b-9c4d-00000000e002";
const INVOICE = "sales.invoice";
const TO = { sourceType: INVOICE, sourceId: NEW };

type Raw = Record<string, unknown>;

const world = (input: Partial<PlanInput> = {}) => {
  const events: BillingScheduleEvent[] = [];
  const base = setup({ onEvent: (event) => events.push(event) });
  const { ali, db, service } = base;
  const make = (more: Partial<PlanInput> = {}) =>
    service.createPlan({
      accountId: ali,
      name: "FTR-1",
      date: "2026-01-31",
      total: tl(1_200),
      count: 6,
      firstDue: "2026-02-28",
      sourceType: INVOICE,
      sourceId: OLD,
      ...input,
      ...more,
    });
  const plan = make();
  const rows = (table: string): Raw[] =>
    db.prepare(`SELECT * FROM ${table} ORDER BY id`).all() as Raw[];
  const now = () => service.getPlan(plan.id);
  return { ...base, events, make, plan, rows, now };
};

/** A plan that has lived: paid in part, changed, postponed, charged with interest. */
const lived = () => {
  const shop = world();
  const { ali, collect, now, plan, service } = shop;
  service.saveLateRule({
    name: "Genel",
    isGeneral: true,
    ratePct: asPct2(300),
    startsOn: "2026-01-01",
  });
  collect(ali, tl(250), "2026-03-01");
  service.changePlan({
    planId: plan.id,
    version: now().version,
    date: "2026-03-15",
    reason: "Ödeme güçlüğü",
    count: 3,
    firstDue: "2026-04-30",
  });
  const last = now().installments.at(-1);
  service.postpone({
    sourceType: "billingschedule.installment",
    sourceId: last?.id as string,
    dueDate: "2026-09-30",
    reason: "Söz verdi",
  });
  expect(service.applyLateCharges({ asOf: "2026-05-31" })).not.toEqual([]);
  return shop;
};

const MOVED = new Set(["source_type", "source_id", "version", "updated_at"]);
const withoutSource = (row: Raw): Raw =>
  Object.fromEntries(Object.entries(row).filter(([key]) => !MOVED.has(key)));

describe("a plan moved to another document", () => {
  test("takes every line of it along, and nothing else changes", () => {
    const { events, make, now, plan, rows, service } = lived();
    const other = make({ name: "FTR-9" });
    const kept = [
      "party_movement",
      "party_allocation",
      "billingschedule_installment",
      "billingschedule_due_override",
      "billingschedule_plan_change",
      "billingschedule_charge",
    ].filter((table) => rows(table).length > 0);
    expect(kept.length).toBeGreaterThan(4);
    const before = kept.map(rows);
    const lines = rows("billingschedule_accrual");
    const isOfOther = (row: Raw): boolean => row["plan_id"] === other.id;
    const standing = service.getPlanStanding(plan.id, { asOf: "2026-06-01" });
    events.length = 0;

    const moved = service.movePlanSource(plan.id, now().version, {
      ...TO,
      name: " FTR-2 ",
    });
    expect(moved).toMatchObject({ ...TO, name: "FTR-2", status: "active" });
    expect(moved).toEqual(now());
    expect(events).toEqual([{ type: "plan.updated", planId: plan.id }]);
    expect(kept.map(rows)).toEqual(before);
    expect(service.getPlanStanding(plan.id, { asOf: "2026-06-01" })).toEqual(
      standing
    );

    const after = rows("billingschedule_accrual");
    expect(after.map(withoutSource)).toEqual(lines.map(withoutSource));
    // The reversed lines, their reversals, the change's own and the interest are all there.
    const own = after.filter((row) => !isOfOther(row));
    expect(new Set(own.map((row) => row["kind"]))).toEqual(
      new Set(["installment", "reversal", "manual"])
    );
    expect(own.every((row) => row["source_id"] === NEW)).toBe(true);
    expect(
      after.filter(isOfOther).every((row) => row["source_id"] === OLD)
    ).toBe(true);
    expect(service.listPlans(TO).map(({ id }) => id)).toEqual([plan.id]);
  });

  test("goes on as the new document's: a later change and its undo", () => {
    const { now, plan, rows, service } = lived();
    service.movePlanSource(plan.id, now().version, TO);
    const change = service.changePlan({
      planId: plan.id,
      version: now().version,
      date: "2026-06-15",
      reason: "Yeniden",
      count: 2,
      firstDue: "2026-07-31",
    });
    service.undoPlanChange(change.id);
    expect(
      rows("billingschedule_accrual").every((row) => row["source_id"] === NEW)
    ).toBe(true);
  });

  test("is taken back whole by data's undo, and each row is in the journal", () => {
    const { data, now, plan, rows, service } = lived();
    const undo = createUndoStack(data, {
      tables: Object.values(BILLING_SCHEDULE_TABLES),
    });
    const plans = rows("billingschedule_plan").map(withoutSource);
    const from = data.journal.lastSeq();
    undo.track("Plan taşındı", () =>
      service.movePlanSource(plan.id, now().version, { ...TO, name: "FTR-2" })
    );
    const written = data.journal.read({ after: from, limit: 1_000 });
    expect(new Set(written.map(({ rowId }) => rowId)).size).toBe(
      rows("billingschedule_accrual").length + 1
    );
    undo.undo();
    expect(rows("billingschedule_plan").map(withoutSource)).toEqual(plans);
    expect(now()).toMatchObject({ sourceType: INVOICE, sourceId: OLD });
    expect(
      rows("billingschedule_accrual").every((row) => row["source_id"] === OLD)
    ).toBe(true);
  });

  test("moved where it is, writes nothing", () => {
    const { data, plan, service } = world();
    const from = data.journal.lastSeq();
    expect(
      service.movePlanSource(plan.id, plan.version, {
        sourceType: INVOICE,
        sourceId: OLD,
        name: "Başka",
      })
    ).toEqual(plan);
    expect(data.journal.lastSeq()).toBe(from);
  });

  test("is refused when it is old, cancelled, without a document or misnamed", () => {
    const { make, plan, rows, service } = world();
    const bare = make({ sourceType: null, sourceId: null });
    refused(
      () => service.movePlanSource(bare.id, bare.version, TO),
      "planWithoutSource",
      "BLOCKED"
    );
    refused(
      () => service.movePlanSource(MISSING as never, 1, TO),
      "notFound",
      "NOT_FOUND"
    );
    for (const input of [
      { sourceType: INVOICE, sourceId: "" },
      { sourceType: INVOICE },
      {},
      { ...TO, name: " " },
    ])
      refused(
        () => service.movePlanSource(plan.id, plan.version, input as typeof TO),
        "invalid",
        "INVALID"
      );
    const before = rows("billingschedule_accrual");
    expect(() => service.movePlanSource(plan.id, plan.version + 1, TO)).toThrow(
      expect.objectContaining({ code: "VERSION_CONFLICT" })
    );
    expect(rows("billingschedule_accrual")).toEqual(before);
    service.cancelPlan(plan.id, plan.version);
    refused(
      () => service.movePlanSource(plan.id, plan.version + 1, TO),
      "planNotActive",
      "WRONG_STATUS"
    );
  });
});
