import { describe, expect, test } from "vitest";

import type { RecurringId } from "../../lib/index";
import { MISSING, monthly, refused, setup, tl } from "../support/billing";

describe("recurring charges", () => {
  test("each occurrence is charged once, a reversed one never again", () => {
    const { service, ali, supplier, balanceOf } = setup();
    const charge = service.saveRecurring({
      name: "  Servis aboneliği ",
      rule: monthly("2026-09-15"),
      accountId: ali,
      amount: tl(250),
    });
    expect(charge).toMatchObject({
      name: "Servis aboneliği",
      currency: "TRY",
      status: "active",
      note: null,
      nextOn: "2026-09-15",
    });
    const run = service.runRecurring({ asOf: "2026-11-14" });
    expect(
      run.created.map((line) => [line.period, line.date, line.key])
    ).toEqual([
      ["2026-09", "2026-09-15", `recurring:${charge.id}:2026-09-15`],
      ["2026-10", "2026-10-15", `recurring:${charge.id}:2026-10-15`],
    ]);
    expect(run.created[0]).toMatchObject({
      kind: "recurring",
      recurringId: charge.id,
      sourceType: null,
      description: "Servis aboneliği",
      reference: "2026-09",
    });
    expect(service.getRecurring(charge.id).nextOn).toBe("2026-11-15");
    service.reverseAccrual(run.created[1]?.id as never, "Yanlış");
    expect(service.runRecurring({ asOf: "2026-11-14" }).created).toEqual([]);
    expect(balanceOf(ali)).toBe(25_000);
    expect(
      service.runRecurring({ asOf: "2026-11-15", recurringIds: [charge.id] })
        .created
    ).toHaveLength(1);
    // Another account from now on; the paused and the other ones are left alone.
    const moved = service.saveRecurring({
      id: charge.id,
      version: charge.version,
      name: "Çay ocağı",
      rule: charge.rule,
      accountId: supplier,
      amount: tl(10),
      status: "paused",
      note: "Not",
    });
    expect([moved.accountId, moved.nextOn]).toEqual([supplier, null]);
    expect(service.runRecurring({ asOf: "2027-01-31" }).created).toEqual([]);
    const other = service.saveRecurring({
      name: "Aidat",
      rule: monthly("2026-12-01"),
      accountId: ali,
      amount: tl(1),
    });
    expect(service.runRecurring({ asOf: "2026-11-30" }).created).toEqual([]);
    expect(service.listRecurring().map((r) => r.name)).toEqual([
      "Aidat",
      "Çay ocağı",
    ]);
    expect(
      service
        .listRecurring({ accountId: ali, status: "active" })
        .map((r) => r.id)
    ).toEqual([other.id]);
    service.removeRecurring(other.id, other.version);
    refused(() => service.getRecurring(other.id), "notFound", "NOT_FOUND");
    refused(
      () => service.removeRecurring(MISSING as RecurringId, 1),
      "notFound"
    );
    refused(
      () =>
        service.saveRecurring({
          id: MISSING as RecurringId,
          version: 1,
          name: "X",
          rule: monthly("2026-12-01"),
          accountId: ali,
          amount: tl(1),
        }),
      "notFound"
    );
  });

  test("an ended rule has no next day; a rule the calendar cannot place is refused", () => {
    const { service, ali } = setup();
    const ended = service.saveRecurring({
      name: "Bir kez",
      rule: { ...monthly("2026-01-01"), end: { count: 1 } },
      accountId: ali,
      amount: tl(1),
    });
    service.runRecurring({ asOf: "2026-12-31" });
    expect(service.getRecurring(ended.id).nextOn).toBeNull();
    service.saveRecurring({
      id: ended.id,
      version: ended.version,
      name: "Bir kez",
      rule: ended.rule,
      accountId: ali,
      amount: tl(1),
      status: "ended",
    });
    const far = {
      name: "Uzak",
      rule: {
        schema: 1 as const,
        frequency: "monthly" as const,
        start: "2040-01-01",
        nonBusinessDay: { action: "forward" as const },
      },
      accountId: ali,
      amount: tl(1),
    };
    expect(
      Object.keys(refused(() => service.saveRecurring(far), "invalid"))
    ).toEqual(["rule"]);
    expect(
      refused(() => service.saveRecurring({ ...far, name: "" }), "invalid")
    ).toEqual({ name: "Bu alan zorunlu." });
    refused(
      () =>
        service.saveRecurring({
          ...far,
          rule: monthly("2026-01-01"),
          accountId: MISSING as never,
        }),
      "accountNotFound"
    );
  });
});
