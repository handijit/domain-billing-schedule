import { describe, expect, test } from "vitest";

import type { BillingScheduleEvent, RecurringTaskInput } from "../../lib/index";
import type { RecurringTaskCall } from "../../lib/sqlite";
import { MISSING, monthly, refused, setup, tl } from "../support/billing";

const world = () => {
  const calls: RecurringTaskCall[] = [];
  const events: BillingScheduleEvent[] = [];
  let failOn = "";
  const base = setup({
    onEvent: (event) => events.push(event),
    recurringHandlers: {
      invoice: (call) => {
        if (call.occurrence.planned === failOn) throw new Error("kapalı");
        calls.push(call);
        return {
          type: "sales.invoice",
          id: `${call.task.name}/${call.occurrence.key}`,
        };
      },
      notice: () => null,
    },
  });
  const save = (more: Partial<RecurringTaskInput> = {}) =>
    base.service.saveRecurringTask({
      kind: "invoice",
      name: "Kira",
      rule: monthly("2026-01-31"),
      ...more,
    });
  const run = (asOf: string) =>
    base.service.runRecurringTasks({ asOf }).runs.map((each) => each.planned);
  return {
    ...base,
    calls,
    events,
    save,
    run,
    failOn: (day: string) => {
      failOn = day;
    },
  };
};

describe("recurring tasks", () => {
  test("each occurrence once, the missed months too, the month ends right", () => {
    const { service, ali, save, run, calls, events } = world();
    const task = save({
      accountId: ali,
      amount: tl(100),
      template: { category: "rent" },
    });
    expect(task).toMatchObject({ currency: "TRY", nextOn: "2026-01-31" });
    expect(run("2026-01-30")).toEqual([]);
    expect(run("2026-01-31")).toEqual(["2026-01-31"]);
    // The program was closed for months.
    expect(run("2026-04-30")).toEqual([
      "2026-02-28",
      "2026-03-31",
      "2026-04-30",
    ]);
    expect(run("2026-04-30")).toEqual([]);
    expect(service.getRecurringTask(task.id).nextOn).toBe("2026-05-31");
    expect(calls[0]).toMatchObject({
      task: { template: { category: "rent" }, amount: tl(100) },
      occurrence: { key: "2026-01-31", date: "2026-01-31" },
    });
    expect(
      service.listRecurringRuns({ taskId: task.id, from: "2026-04-01" })
    ).toMatchObject([
      {
        planned: "2026-04-30",
        amount: tl(100),
        resultType: "sales.invoice",
        resultId: "Kira/2026-04-30",
      },
    ]);
    expect(
      events.filter((event) => event.type === "recurring.ran")
    ).toHaveLength(4);
  });

  test("a throw undoes the whole run; the next one does it all", () => {
    const { service, save, run, failOn } = world();
    save();
    failOn("2026-03-31");
    expect(() => run("2026-04-30")).toThrow("kapalı");
    expect(service.listRecurringRuns()).toEqual([]);
    failOn("");
    expect(run("2026-04-30")).toHaveLength(4);
  });

  test("a kind without a handler waits; one that names no record is kept", () => {
    const { service, save } = world();
    const waiting = save({ kind: "expense", name: "Elektrik" });
    save({ kind: "notice", name: "Duyuru" });
    const result = service.runRecurringTasks({ asOf: "2026-01-31" });
    expect(result.waiting).toEqual([
      { taskId: waiting.id, occurrenceKey: "2026-01-31" },
    ]);
    expect(result.runs).toMatchObject([
      { resultType: null, resultId: null, amount: null },
    ]);
    expect(
      service.runRecurringTasks({
        asOf: "2026-01-31",
        taskIds: [waiting.id],
      }).waiting
    ).toHaveLength(1);
    expect(setup().service.runRecurringTasks({ asOf: "2026-01-31" })).toEqual({
      runs: [],
      waiting: [],
    });
    expect(
      refused(() => service.runRecurringTasks({ asOf: "bugün" }), "invalid")
    ).toHaveProperty("asOf");
  });

  test("a run forgotten is carried out again", () => {
    const { service, save, run } = world();
    save();
    run("2026-03-31");
    const [, second] = service.listRecurringRuns({
      resultType: "sales.invoice",
    });
    service.undoRecurringRun(second?.id as never, second?.version as number);
    expect(run("2026-03-31")).toEqual(["2026-02-28"]);
    refused(
      () => service.undoRecurringRun(MISSING as never, 1),
      "notFound",
      "NOT_FOUND"
    );
  });

  test("a changed rule goes on from the next period; one set by hand from its day", () => {
    const { save, run } = world();
    const task = save({ rule: monthly("2026-01-01") });
    run("2026-03-01");
    const moved = save({
      id: task.id,
      version: task.version,
      rule: monthly("2026-01-05"),
    });
    // March was carried out on the 1st: its 5th is not.
    expect(moved).toMatchObject({
      resumeOn: "2026-04-01",
      nextOn: "2026-04-05",
    });
    expect(run("2026-04-30")).toEqual(["2026-04-05"]);
    const later = save({
      id: task.id,
      version: moved.version,
      rule: monthly("2026-01-05"),
      resumeOn: "2026-08-01",
    });
    expect(later.nextOn).toBe("2026-08-05");
    // A later day set by hand holds against the next period.
    const again = save({
      id: task.id,
      version: later.version,
      rule: monthly("2026-01-10"),
    });
    expect(again.resumeOn).toBe("2026-08-01");
    expect(run("2026-08-31")).toEqual(["2026-08-10"]);
    // Resumed before the rule starts: the rule's start holds.
    expect(save({ name: "Yeni", resumeOn: "2025-01-01" }).nextOn).toBe(
      "2026-01-31"
    );
  });

  test("kept in the account's currency, listed, paused, ended and removed", () => {
    const { service, usd, save, run } = world();
    expect(
      refused(() => save({ accountId: usd, currency: "TRY" }), "invalid")
    ).toEqual({ currency: "Para birimi carinin para birimiyle aynı olmalı." });
    expect(save({ accountId: usd, name: "Şirket" }).currency).toBe("USD");
    expect(save({ currency: "EUR", name: "İnternet" }).currency).toBe("EUR");
    const paused = save({ name: "Aidat", kind: "notice", status: "paused" });
    expect(paused.nextOn).toBeNull();
    const ended = save({
      name: "Biten",
      rule: { ...monthly("2026-01-01"), end: { count: 1 } } as never,
    });
    run("2026-01-01");
    expect(service.getRecurringTask(ended.id).nextOn).toBeNull();
    expect(service.listRecurringTasks().map((task) => task.name)).toEqual([
      "Aidat",
      "Biten",
      "İnternet",
      "Şirket",
    ]);
    expect(service.listRecurringTasks({ kind: "notice" })).toHaveLength(1);
    expect(
      service.listRecurringTasks({ accountId: usd, status: "active" })
    ).toHaveLength(1);
    service.removeRecurringTask(paused.id, paused.version);
    refused(() => service.getRecurringTask(paused.id), "notFound");
    refused(
      () => service.removeRecurringTask(paused.id, paused.version),
      "notFound"
    );
    // A rule the holiday calendar does not reach says so on its field.
    expect(
      refused(
        () =>
          save({
            rule: {
              ...monthly("2090-01-01"),
              nonBusinessDay: { action: "forward" },
            } as never,
          }),
        "invalid"
      )
    ).toHaveProperty("rule");
  });
});

describe("a recurring charge whose rule changes", () => {
  test("one period is never charged twice", () => {
    const { service, ali } = setup();
    const charge = service.saveRecurring({
      name: "Bakım",
      rule: monthly("2026-10-01"),
      accountId: ali,
      amount: tl(100),
    });
    const run = (asOf: string) =>
      service.runRecurring({ asOf }).created.map((line) => line.date);
    expect(run("2026-11-12")).toEqual(["2026-10-01", "2026-11-01"]);
    const moved = service.saveRecurring({
      id: charge.id,
      version: charge.version,
      name: "Bakım",
      rule: monthly("2026-10-15"),
      accountId: ali,
      amount: tl(100),
    });
    expect(moved).toMatchObject({
      resumeOn: "2026-12-01",
      nextOn: "2026-12-15",
    });
    expect(run("2026-11-30")).toEqual([]);
    expect(run("2026-12-31")).toEqual(["2026-12-15"]);
    // Its amount alone changes nothing of its days.
    const raised = service.saveRecurring({
      id: charge.id,
      version: moved.version,
      name: "Bakım",
      rule: monthly("2026-10-15"),
      accountId: ali,
      amount: tl(120),
      resumeOn: null,
    });
    expect(raised).toMatchObject({ resumeOn: null, nextOn: "2027-01-15" });
  });
});
