import { describe, expect, test } from "vitest";

import {
  asBillingScheduleClient,
  BILLING_SCHEDULE_API_METHODS,
  BILLING_SCHEDULE_REFUSAL_CODES,
  BILLING_SCHEDULE_TEXTS,
  BILLING_SCHEDULE_WRITE_METHODS,
  BillingScheduleError,
  billingScheduleError,
  createBillingScheduleClient,
  createBillingScheduleDispatcher,
  fieldErrorsOf,
  fillText,
  hasErrors,
  isBillingScheduleError,
  mergeBillingScheduleTexts,
  reviveBillingScheduleError,
  toFieldIssues,
} from "../../lib/index";
import type { BillingScheduleApi } from "../../lib/index";
import { monthly, setup, tl } from "../support/billing";

describe("errors and texts", () => {
  test("a refusal carries its sentence, code, fields and reason, and survives a process", () => {
    const error = billingScheduleError(
      BILLING_SCHEDULE_TEXTS,
      "rateRequired",
      { currency: "USD" },
      { rate: "Kur girin.", other: undefined }
    );
    expect(error).toBeInstanceOf(BillingScheduleError);
    expect([error.name, error.code, error.message]).toEqual([
      "BillingScheduleError",
      "INVALID",
      "USD hesabına yazmak için işlem gününün kurunu girin.",
    ]);
    expect(error.fields).toEqual([{ field: "rate", message: "Kur girin." }]);
    expect(error.details).toEqual({ reason: "rateRequired" });
    expect(
      billingScheduleError(BILLING_SCHEDULE_TEXTS, "planPaid").fields
    ).toEqual([]);
    const revived = reviveBillingScheduleError(
      JSON.parse(JSON.stringify(error.toJSON()))
    );
    expect(isBillingScheduleError(revived)).toBe(true);
    expect([revived.code, revived.details]).toEqual([
      "INVALID",
      { reason: "rateRequired" },
    ]);
    expect(isBillingScheduleError(new Error("x"))).toBe(false);
    // Every sentence has a code.
    expect(Object.keys(BILLING_SCHEDULE_REFUSAL_CODES).sort()).toEqual(
      Object.keys(BILLING_SCHEDULE_TEXTS.errors).sort()
    );
  });

  test("field errors, the program's words and the marks", () => {
    expect(hasErrors({})).toBe(false);
    expect(hasErrors({ a: undefined })).toBe(false);
    expect(hasErrors({ a: "x" })).toBe(true);
    expect(toFieldIssues({ a: "x", b: undefined })).toEqual([
      { field: "a", message: "x" },
    ]);
    expect(
      fieldErrorsOf([
        { field: "a", message: "1" },
        { field: "a", message: "2" },
        { field: "b", message: "3" },
      ])
    ).toEqual({ a: "1", b: "3" });
    expect(fillText("{a} ve {b} ve {constructor}", { a: 1 })).toBe(
      "1 ve {b} ve {constructor}"
    );
    expect(fillText("{a}")).toBe("{a}");
    const merged = mergeBillingScheduleTexts({ records: { plan: "Plan" } });
    expect([merged.records.plan, merged.records.schedule]).toEqual([
      "Plan",
      "Dönemsel borçlandırma",
    ]);
    expect(mergeBillingScheduleTexts()).toEqual(BILLING_SCHEDULE_TEXTS);
  });
});

describe("the bridge", () => {
  test("a client and a dispatcher carry calls and refusals across a process", async () => {
    const { service, ali } = setup();
    expect(BILLING_SCHEDULE_WRITE_METHODS[0]).toBe("saveSchedule");
    expect([...BILLING_SCHEDULE_API_METHODS].sort()).toEqual(
      // An account merge is the host's, in the data process: no screen reaches it.
      Object.keys(service)
        .filter((name) => name !== "movePartyAccount")
        .sort()
    );
    const dispatcher = createBillingScheduleDispatcher(service);
    const client = createBillingScheduleClient((method, args) =>
      dispatcher(method, JSON.parse(JSON.stringify(args)))
    );
    const schedule = await client.saveSchedule({
      accountId: ali,
      amount: tl(10),
      rule: monthly("2026-11-01"),
      startsOn: "2026-11-01",
    });
    expect((await client.listSchedules()).map((s) => s.id)).toEqual([
      schedule.id,
    ]);
    const refusal = await client
      .getPlan(schedule.id as never)
      .catch((error: unknown) => error);
    expect(isBillingScheduleError(refusal)).toBe(true);
    // Read only: the writes are refused, the reads answer.
    const readOnly = createBillingScheduleDispatcher(service, {
      readOnly: () => true,
    });
    const locked = createBillingScheduleClient((method, args) =>
      readOnly(method, args)
    );
    expect(await locked.listPlans()).toEqual([]);
    await expect(
      locked.removeSchedule(schedule.id, schedule.version)
    ).rejects.toMatchObject({ code: "READ_ONLY" });
  });

  test("a local client clones each call as IPC would", async () => {
    const { service, ali } = setup();
    const client = asBillingScheduleClient(service);
    const line = await client.accrue({
      accountId: ali,
      amount: tl(1),
      date: "2026-11-01",
    });
    expect((await client.getAccrual(line.id)).amount).toBe(100);
    const locked = asBillingScheduleClient(service as BillingScheduleApi, {
      readOnly: () => true,
    });
    await expect(
      locked.accrue({ accountId: ali, amount: tl(1), date: "2026-11-01" })
    ).rejects.toMatchObject({ code: "READ_ONLY" });
  });
});
