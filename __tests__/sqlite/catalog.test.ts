import { asPct2 } from "@handijitcom/decimal";
import { describe, expect, test } from "vitest";

import type { RevenueItemId } from "../../lib/index";
import { MISSING, monthly, refused, setup, tl } from "../support/billing";

const pct = (value: number) => asPct2(value * 100);

describe("revenue items", () => {
  test("listed in Turkish order, their code unique whatever its case", () => {
    const { service } = setup();
    const dues = service.saveRevenueItem({
      name: " Şube aidatı ",
      code: " ıhlamur ",
      kind: "dues",
      vatPct: pct(20),
      note: "n",
    });
    expect(dues).toMatchObject({
      name: "Şube aidatı",
      code: "ıhlamur",
      vatPct: 2_000,
      lateRuleId: null,
      isActive: true,
    });
    const meals = service.saveRevenueItem({ name: "Servis", code: "" });
    expect(meals.code).toBeNull();
    service.saveRevenueItem({ name: "Çay", isActive: false });
    expect(service.listRevenueItems().map((item) => item.name)).toEqual([
      "Servis",
      "Şube aidatı",
    ]);
    expect(
      service
        .listRevenueItems({ includeInactive: true })
        .map((item) => item.name)
    ).toEqual(["Çay", "Servis", "Şube aidatı"]);
    expect(
      refused(
        () => service.saveRevenueItem({ name: "X", code: "IHLAMUR" }),
        "invalid"
      )
    ).toEqual({ code: "Bu kod başka bir kalemde kullanılıyor." });
    const changed = service.saveRevenueItem({
      id: dues.id,
      version: dues.version,
      name: "Aidat",
      code: "IHLAMUR",
    });
    expect(service.getRevenueItem(dues.id)).toEqual(changed);
    refused(
      () =>
        service.saveRevenueItem({ name: "X", lateRuleId: MISSING as never }),
      "notFound"
    );
    refused(
      () =>
        service.saveRevenueItem({
          id: MISSING as never,
          version: 1,
          name: "X",
        }),
      "notFound"
    );
  });

  test("an item something uses is not removed", () => {
    const { service, ali } = setup();
    const make = (name: string) => service.saveRevenueItem({ name });
    const [a, b, c, d, free] = ["A", "B", "C", "D", "E"].map(make) as [
      ReturnType<typeof make>,
      ReturnType<typeof make>,
      ReturnType<typeof make>,
      ReturnType<typeof make>,
      ReturnType<typeof make>,
    ];
    const accrual = service.accrue({
      accountId: ali,
      amount: tl(1),
      date: "2026-11-01",
      revenueItemId: a.id,
    });
    expect(accrual.revenueItemId).toBe(a.id);
    const schedule = service.saveSchedule({
      accountId: ali,
      amount: tl(1),
      rule: monthly("2026-11-01"),
      startsOn: "2026-11-01",
      revenueItemId: b.id,
    });
    expect(schedule.revenueItemId).toBe(b.id);
    const plan = service.createPlan({
      accountId: ali,
      name: "P",
      date: "2026-11-01",
      total: tl(1),
      count: 1,
      firstDue: "2026-12-01",
      accrue: "none",
      revenueItemId: c.id,
    });
    expect(plan.revenueItemId).toBe(c.id);
    service.saveLateRule({
      name: "K",
      ratePct: pct(1),
      revenueItemId: d.id,
    });
    const reasons = [a, b, c, d].map((item) => {
      try {
        service.removeRevenueItem(item.id, item.version);
      } catch (error) {
        return (error as Error).message;
      }
      return "";
    });
    expect(reasons).toEqual([
      "A kullanılıyor (Tahakkuk satırı); silinemez. Bunun yerine pasife alın.",
      "B kullanılıyor (Dönemsel borçlandırma); silinemez. Bunun yerine pasife alın.",
      "C kullanılıyor (Ödeme planı); silinemez. Bunun yerine pasife alın.",
      "D kullanılıyor (Gecikme kuralı); silinemez. Bunun yerine pasife alın.",
    ]);
    service.removeRevenueItem(free.id, free.version);
    refused(() => service.getRevenueItem(free.id), "notFound", "NOT_FOUND");
    // The item goes with what it is charged under: every line of a run and a plan.
    expect(
      service.runSchedules({ upTo: "2026-11-30" }).created[0]?.revenueItemId
    ).toBe(b.id);
    expect(service.listAccruals({ revenueItemId: b.id }).total).toBe(1);
    refused(
      () =>
        service.accrue({
          accountId: ali,
          amount: tl(1),
          date: "2026-11-01",
          revenueItemId: free.id,
        }),
      "notFound"
    );
  });

  test("a record is charged once per period and item", () => {
    const { service, ali } = setup();
    const item = service.saveRevenueItem({ name: "Yemek" });
    const line = {
      accountId: ali,
      amount: tl(10),
      date: "2026-11-01",
      period: "2026-11",
      sourceType: "test.child",
      sourceId: "c1",
    };
    const plain = service.accrue(line);
    const meals = service.accrue({ ...line, revenueItemId: item.id });
    expect(meals.id).not.toBe(plain.id);
    expect(plain.key).toBe("source:test.child:c1:2026-11");
    expect(meals.key).toBe(`source:test.child:c1:2026-11:${item.id}`);
    expect(service.accrue({ ...line, revenueItemId: item.id }).id).toBe(
      meals.id
    );
    // The refusal names the period, not the key behind it.
    let message = "";
    try {
      service.accrue({ ...line, amount: tl(11) });
    } catch (error) {
      message = (error as Error).message;
    }
    expect(message).toContain("(2026-11)");
    // Without a period there is only the key the caller gave.
    const keyed = {
      accountId: ali,
      amount: tl(1),
      date: "2026-11-01",
      key: "k",
    };
    service.accrue(keyed);
    refused(() => service.accrue({ ...keyed, amount: tl(2) }), "keyConflict");
  });
});

describe("late rules", () => {
  test("an account's goes before its item's, and that before the general one", () => {
    const { service, ali, supplier } = setup();
    const general = service.saveLateRule({
      name: "Genel",
      isGeneral: true,
      ratePct: pct(3),
    });
    expect(general).toMatchObject({
      basis: "monthly30",
      rates: [],
      graceDays: 0,
      startsOn: "2026-11-12",
      earlyPct: 0,
      earlyMinDays: 0,
    });
    const forItem = service.saveLateRule({ name: "Aidat", ratePct: pct(5) });
    const item = service.saveRevenueItem({
      name: "Aidat",
      lateRuleId: forItem.id,
    });
    const own = service.saveLateRule({
      name: "Ali",
      accountId: ali,
      ratePct: pct(1),
      basis: "annual365",
    });
    const rule = (accountId: typeof ali, revenueItemId?: RevenueItemId) =>
      service.lateRuleFor({
        accountId,
        ...(revenueItemId === undefined ? {} : { revenueItemId }),
      })?.name;
    expect(rule(ali, item.id)).toBe("Ali");
    expect(rule(supplier, item.id)).toBe("Aidat");
    expect(rule(supplier)).toBe("Genel");
    expect(service.listLateRules().map((each) => each.name)).toEqual([
      "Aidat",
      "Ali",
      "Genel",
    ]);
    // One active rule each; a passive one stands beside it.
    refused(
      () =>
        service.saveLateRule({ name: "2", accountId: ali, ratePct: pct(1) }),
      "ruleExists",
      "CONFLICT"
    );
    refused(
      () =>
        service.saveLateRule({ name: "2", isGeneral: true, ratePct: pct(1) }),
      "ruleExists"
    );
    service.saveLateRule({
      name: "2",
      accountId: ali,
      ratePct: pct(1),
      isActive: false,
    });
    service.saveLateRule({
      id: general.id,
      version: general.version,
      name: "Genel",
      isGeneral: true,
      ratePct: pct(3),
      isActive: false,
    });
    expect(service.lateRuleFor({ accountId: supplier })).toBeNull();
    refused(
      () => service.removeLateRule(forItem.id, forItem.version),
      "ruleInUse",
      "BLOCKED"
    );
    service.removeLateRule(own.id, own.version);
    refused(() => service.getLateRule(own.id), "notFound");
    refused(
      () =>
        service.saveLateRule({
          name: "X",
          accountId: MISSING as never,
          ratePct: pct(1),
        }),
      "accountNotFound"
    );
  });

  test("terms that charged interest are not changed under it", () => {
    const { service, ali } = setup();
    service.accrue({ accountId: ali, amount: tl(1_000), date: "2026-01-01" });
    const rule = service.saveLateRule({
      name: "Genel",
      isGeneral: true,
      ratePct: pct(3),
      rates: [{ from: "2026-01-20", ratePct: pct(4) }],
      startsOn: "2026-01-01",
    });
    const [charge] = service.applyLateCharges({ asOf: "2026-01-31" });
    const save = (more: object) =>
      service.saveLateRule({
        id: rule.id,
        version: rule.version,
        name: "Genel",
        isGeneral: true,
        ratePct: rule.ratePct,
        rates: rule.rates,
        startsOn: rule.startsOn,
        ...more,
      });
    for (const more of [
      { ratePct: pct(5) },
      { basis: "annual365" },
      { graceDays: 1 },
      { startsOn: "2026-01-02" },
      { rates: [] },
      { rates: [...rule.rates, { from: "2026-01-31", ratePct: pct(9) }] },
    ])
      refused(() => save(more), "ruleCharged", "BLOCKED");
    refused(() => service.removeLateRule(rule.id, rule.version), "ruleInUse");
    // A rate from a later day, and what charges nothing, can.
    const raised = save({
      rates: [...rule.rates, { from: "2026-02-01", ratePct: pct(9) }],
      earlyPct: pct(2),
      startsOn: undefined,
    });
    expect(raised.startsOn).toBe("2026-01-01");
    // Once its charge is taken back the rule is free again.
    service.reverseCharges({ chargeIds: [charge?.id as never] });
    service.removeLateRule(rule.id, raised.version);
    expect(service.listLateRules()).toEqual([]);
  });
});
