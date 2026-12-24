import { asPct2 } from "@handijitcom/decimal";
import type { AccountId, MovementId } from "@handijitcom/domain-party";
import { describe, expect, test } from "vitest";

import { setup, tl } from "../support/billing";

const TYPE = "party.account";

/** Ali and a duplicate card, both with a devir due on 1 January: 10.000 and 6.000, 3 % a month. */
const world = () => {
  const base = setup();
  const { party, service, ali, aliContact } = base;
  const twinContact = party.contacts.save({
    kind: "customer",
    name: "Ali V.",
  });
  const twin = party.accounts.ensure(twinContact.id).id;
  const devir = (accountId: AccountId, amount: number) =>
    party.ledger.setOpeningBalance({
      accountId,
      date: "2026-01-01",
      amount: tl(amount),
    }).movement?.id as MovementId;
  const own = devir(ali, 10_000);
  const brought = devir(twin, 6000);
  service.saveLateRule({
    name: "Aylık",
    ratePct: asPct2(300),
    startsOn: "2026-01-01",
    isGeneral: true,
    earlyPct: asPct2(200),
  });
  const merge = () =>
    party.contacts.merge({
      keepId: aliContact.id,
      mergeId: twinContact.id,
      mergeVersion: party.contacts.get(twinContact.id)?.version as number,
    });
  const charge = (accountId: AccountId, asOf: string) =>
    service
      .applyLateCharges({ accountId, asOf, scope: "account" })
      .map(({ amount }) => amount);
  const late = (accountId: AccountId, asOf: string) =>
    service
      .previewLateCharges({ accountId, asOf, scope: "account" })
      .map(({ movementId, dueDate, amount }) => ({
        movementId,
        dueDate,
        amount,
      }));
  const postpone = (
    sourceType: string,
    sourceId: string,
    dueDate: string,
    currentDueDate = "2026-01-01"
  ) =>
    service.postpone({
      sourceType,
      sourceId,
      currentDueDate,
      dueDate,
      reason: "Rica",
    });
  const unmerge = () => party.contacts.unmerge({ mergeId: twinContact.id });
  return {
    ...base,
    twin,
    twinContact,
    own,
    brought,
    devir,
    merge,
    unmerge,
    charge,
    late,
    postpone,
  };
};

const byMovement = (
  lines: readonly { movementId: MovementId | null; dueDate: string }[]
) => Object.fromEntries(lines.map((line) => [line.movementId, line.dueDate]));

/** A record of another package both cards owe a part of. */
const ORDER = "0193a3c4-7e21-7a3b-9c4d-0000000000aa";

describe("two opening balances side by side after a merge", () => {
  test("late interest runs on each of them, month after month", () => {
    const { ali, merge, charge, late, own, brought } = world();
    merge();
    expect(charge(ali, "2026-01-31")).toEqual([tl(300), tl(180)]);
    expect(late(ali, "2026-01-31")).toEqual([]);
    expect(late(ali, "2026-03-02")).toEqual([
      { movementId: own, dueDate: "2026-01-01", amount: tl(300) },
      { movementId: brought, dueDate: "2026-01-01", amount: tl(180) },
    ]);
  });

  test("what was charged before the merge stays with its own devir, and goes back with it", () => {
    const { ali, twin, merge, unmerge, charge, late, own, brought } = world();
    expect(charge(ali, "2026-01-31")).toEqual([tl(300)]);
    expect(charge(twin, "2026-01-16")).toEqual([tl(90)]);
    merge();
    expect(late(ali, "2026-01-31")).toMatchObject([
      { movementId: brought, amount: tl(90) },
    ]);
    unmerge();
    expect(late(ali, "2026-03-02")).toMatchObject([
      { movementId: own, amount: tl(300) },
    ]);
    expect(late(twin, "2026-01-31")).toMatchObject([
      { movementId: brought, amount: tl(90) },
    ]);
  });

  test("one of them is charged by its own id", () => {
    const { ali, merge, service, brought } = world();
    merge();
    const lines = service.previewLateCharges({
      accountId: ali,
      asOf: "2026-01-31",
      scope: "account",
    });
    const { baseType, baseId } = lines.find(
      ({ movementId }) => movementId === brought
    ) as (typeof lines)[number];
    expect({ baseType, baseId }).toEqual({
      baseType: "party.movement",
      baseId: brought,
    });
    expect(
      service
        .applyLateCharges({
          accountId: ali,
          asOf: "2026-01-31",
          scope: "account",
          baseIds: [baseId],
        })
        .map(({ amount }) => amount)
    ).toEqual([tl(180)]);
  });

  test("a devir set anew counts what was charged on the ones it replaces", () => {
    const { ali, merge, charge, late, devir } = world();
    merge();
    charge(ali, "2026-01-31");
    const whole = devir(ali, 15_000);
    expect(late(ali, "2026-03-02")).toEqual([
      { movementId: whole, dueDate: "2026-01-01", amount: tl(420) },
    ]);
  });

  test("a postponement stays with its own devir, and goes back with it", () => {
    const w = world();
    const first = w.postpone(TYPE, w.twin, "2026-02-01");
    const second = w.postpone(TYPE, w.twin, "2026-03-01");
    w.merge();
    expect(byMovement(w.late(w.ali, "2026-04-01"))).toEqual({
      [w.own]: "2026-01-01",
      [w.brought]: "2026-03-01",
    });
    // Taken back after the merge, the day it had before comes back on the same devir.
    w.data.transaction(() => {
      w.service.undoPostponement(second.id, second.version);
      expect(byMovement(w.late(w.ali, "2026-04-01"))).toEqual({
        [w.own]: "2026-01-01",
        [w.brought]: first.effectiveDate,
      });
    });
  });

  test("both postponed: each keeps its own, and a merge taken back restores them", () => {
    const { ali, twin, merge, unmerge, late, postpone, own, brought, service } =
      world();
    postpone(TYPE, ali, "2026-02-01");
    postpone(TYPE, twin, "2026-03-01");
    merge();
    expect(byMovement(late(ali, "2026-04-01"))).toEqual({
      [own]: "2026-02-01",
      [brought]: "2026-03-01",
    });
    unmerge();
    expect(
      service
        .listPostponements()
        .map(({ sourceType, sourceId, effectiveDate }) => [
          sourceType,
          sourceId,
          effectiveDate,
        ])
    ).toEqual([
      [TYPE, ali, "2026-02-01"],
      [TYPE, twin, "2026-03-01"],
    ]);
    expect(byMovement(late(twin, "2026-04-01"))).toEqual({
      [brought]: "2026-03-01",
    });
  });

  test("postponing one after the merge leaves the other where it is", () => {
    const { ali, merge, late, postpone, own, brought } = world();
    merge();
    postpone("party.movement", brought, "2026-03-01");
    expect(byMovement(late(ali, "2026-04-01"))).toEqual({
      [own]: "2026-01-01",
      [brought]: "2026-03-01",
    });
    postpone(TYPE, ali, "2026-02-01");
    expect(byMovement(late(ali, "2026-04-01"))).toEqual({
      [own]: "2026-02-01",
      [brought]: "2026-03-01",
    });
  });

  test("one collection closes both with their early discounts", () => {
    const { ali, merge, party, service, balanceOf, own, brought } = world();
    merge();
    const lines = service.previewEarlyDiscounts({
      accountId: ali,
      paidOn: "2026-01-01",
      scope: "account",
    });
    expect(lines.map(({ payable }) => payable)).toEqual([tl(9800), tl(5880)]);
    const payment = party.ledger.post({
      accountId: ali,
      date: "2026-01-01",
      kind: "collection",
      side: "credit",
      amount: tl(15_680),
    });
    for (const { movementId, payable } of lines)
      party.ledger.allocate(movementId, payment.id, payable);
    expect(
      [own, brought].map(
        (movementId) =>
          service.applyEarlyDiscount({ movementId, paymentId: payment.id })
            .amount
      )
    ).toEqual([tl(200), tl(120)]);
    expect(balanceOf(ali)).toBe(0);
    expect(() =>
      service.applyEarlyDiscount({
        movementId: brought,
        paymentId: payment.id,
      })
    ).toThrow();
    expect(
      service.reverseCharges({ paymentId: payment.id }).map((c) => c.status)
    ).toEqual(["reversed", "reversed"]);
    expect(balanceOf(ali)).toBe(tl(320));
  });

  test("merged on into a third card, each of the three keeps its own", () => {
    const w = world();
    const { party, service, ali, aliContact, postpone, devir } = w;
    postpone(TYPE, w.twin, "2026-03-01");
    w.charge(w.twin, "2026-03-31");
    w.merge();
    postpone(TYPE, ali, "2026-02-01");
    const third = party.contacts.save({ kind: "customer", name: "A. Veli" });
    const account = party.accounts.ensure(third.id).id;
    const last = devir(account, 1000);
    party.contacts.merge({
      keepId: third.id,
      mergeId: aliContact.id,
      mergeVersion: party.contacts.get(aliContact.id)?.version as number,
    });
    expect(byMovement(w.late(account, "2026-04-30"))).toEqual({
      [w.own]: "2026-02-01",
      [w.brought]: "2026-03-01",
      [last]: "2026-01-01",
    });
    expect(service.listCharges()).toMatchObject([
      { baseType: "party.movement", baseId: w.brought, accountId: account },
    ]);
  });

  test("one set anew in place of two keeps their interest through another merge and back", () => {
    const w = world();
    const { party, service, ali, aliContact, devir, late } = w;
    w.merge();
    w.charge(ali, "2026-01-31");
    const whole = devir(ali, 15_000);
    const third = party.contacts.save({ kind: "customer", name: "A. Holding" });
    const account = party.accounts.ensure(third.id).id;
    const last = devir(account, 1000);
    const before = service.listCharges();
    const alone = late(ali, "2026-03-02");
    expect(alone).toMatchObject([{ movementId: whole, amount: tl(420) }]);
    party.contacts.merge({
      keepId: third.id,
      mergeId: aliContact.id,
      mergeVersion: party.contacts.get(aliContact.id)?.version as number,
    });
    const amounts = () =>
      Object.fromEntries(
        late(account, "2026-03-02").map((line) => [
          line.movementId,
          line.amount,
        ])
      );
    expect(amounts()).toEqual({ [whole]: tl(420), [last]: tl(60) });
    party.contacts.unmerge({ mergeId: aliContact.id });
    expect(
      service.listCharges().map(({ baseType, baseId, accountId }) => ({
        baseType,
        baseId,
        accountId,
      }))
    ).toEqual(
      before.map(({ baseType, baseId, accountId }) => ({
        baseType,
        baseId,
        accountId,
      }))
    );
    expect(late(ali, "2026-03-02")).toEqual(alone);
    expect(amounts()).toEqual({ [last]: tl(60) });
  });

  test.each(["goes", "stays"])(
    "a devir taken back on the card that %s leaves its interest and its day to no other",
    (which) => {
      const w = world();
      const { ali, twin, service, late } = w;
      const [dead, live, id] =
        which === "goes" ? [twin, ali, w.own] : [ali, twin, w.brought];
      w.postpone(TYPE, dead, "2026-01-11");
      w.charge(dead, "2026-02-10");
      w.devir(dead, 0);
      const alone = late(live, "2026-03-02");
      const rows = () =>
        [
          ...service
            .listCharges()
            .map((c) => [c.baseType, c.baseId, c.accountId]),
          ...service
            .listPostponements()
            .map((p) => [p.sourceType, p.sourceId, p.effectiveDate]),
        ] as const;
      const before = rows();
      w.merge();
      expect(alone).toMatchObject([{ movementId: id, dueDate: "2026-01-01" }]);
      expect(late(ali, "2026-03-02")).toEqual(alone);
      w.unmerge();
      expect(rows()).toEqual(before);
      expect(late(live, "2026-03-02")).toEqual(alone);
    }
  );

  test("a merge taken back and made the other way round tells the two devirs apart", () => {
    const w = world();
    const { party, service, ali, twin, aliContact, twinContact, late } = w;
    w.merge();
    w.unmerge();
    w.postpone(TYPE, ali, "2026-01-11");
    expect(w.charge(ali, "2026-02-10")).toEqual([tl(300)]);
    w.devir(ali, 0);
    const rows = () => [service.listCharges(), service.listPostponements()];
    const known = () =>
      rows().map((list) =>
        list.map((row) =>
          "baseId" in row
            ? [row.baseType, row.baseId, row.accountId]
            : [row.sourceType, row.sourceId, row.effectiveDate]
        )
      );
    const before = known();
    const merge = () =>
      party.contacts.merge({
        keepId: twinContact.id,
        mergeId: aliContact.id,
        mergeVersion: party.contacts.get(aliContact.id)?.version as number,
      });
    const whole = [
      { movementId: w.brought, dueDate: "2026-01-01", amount: tl(360) },
    ];
    merge();
    expect(late(twin, "2026-03-02")).toEqual(whole);
    party.contacts.unmerge({ mergeId: aliContact.id });
    expect(known()).toEqual(before);
    // The same once more: what the last merge wrote is not taken for this one's.
    merge();
    expect(late(twin, "2026-03-02")).toEqual(whole);
  });

  test("two set anew as one and taken back leave a third card's devir its whole interest", () => {
    const w = world();
    const { party, ali, aliContact, devir, late } = w;
    w.merge();
    w.charge(ali, "2026-01-31");
    devir(ali, 15_000);
    devir(ali, 0);
    const third = party.contacts.save({ kind: "customer", name: "A. Holding" });
    const account = party.accounts.ensure(third.id).id;
    const last = devir(account, 1000);
    party.contacts.merge({
      keepId: third.id,
      mergeId: aliContact.id,
      mergeVersion: party.contacts.get(aliContact.id)?.version as number,
    });
    expect(late(account, "2026-03-02")).toMatchObject([
      { movementId: last, amount: tl(60) },
    ]);
  });

  test("two devirs both taken back keep one postponement", () => {
    const w = world();
    w.postpone(TYPE, w.ali, "2026-02-01");
    w.postpone(TYPE, w.twin, "2026-03-01");
    w.devir(w.ali, 0);
    w.devir(w.twin, 0);
    w.merge();
    expect(w.service.listPostponements()).toMatchObject([
      { sourceId: w.ali, effectiveDate: "2026-02-01" },
    ]);
  });
});

test("a debt both cards owed of one record keeps the record's day and its own charges", () => {
  const { party, ali, twin, merge, unmerge, late, charge, postpone, service } =
    world();
  const order = (sourceId: string) =>
    [
      ...party.ledger
        .setSourceDebts({
          sourceType: "shop.order",
          sourceId,
          date: "2026-01-01",
          kind: "accrual",
          debts: new Map([
            [ali, tl(1000)],
            [twin, tl(500)],
          ]),
        })
        .values(),
    ].map(({ movement }) => movement?.id as MovementId) as [
      MovementId,
      MovementId,
    ];
  const [mine, theirs] = order(ORDER);
  // Nobody postponed this one: it stays due on its own day.
  const [, plain] = order(ORDER.replace("aa", "ab"));
  postpone("shop.order", ORDER, "2026-02-01");
  charge(twin, "2026-03-03");
  merge();
  const days = byMovement(late(ali, "2026-04-02"));
  expect(days[mine]).toBe("2026-02-01");
  expect(days[theirs]).toBe("2026-02-01");
  expect(days[plain]).toBe("2026-01-01");
  expect(
    late(ali, "2026-04-02").find(({ movementId }) => movementId === theirs)
  ).toMatchObject({ amount: tl(15) });
  unmerge();
  expect(service.listPostponements()).toMatchObject([
    { sourceType: "shop.order", sourceId: ORDER },
  ]);
  expect(byMovement(late(twin, "2026-04-02"))[theirs]).toBe("2026-02-01");
});

test("a record's debt taken back on one card leaves its interest to no other", () => {
  const { party, ali, twin, merge, late, charge } = world();
  const set = (mine: number, theirs: number) =>
    party.ledger.setSourceDebts({
      sourceType: "shop.order",
      sourceId: ORDER,
      date: "2026-01-01",
      kind: "accrual",
      debts: new Map([
        [ali, tl(mine)],
        [twin, tl(theirs)],
      ]),
    });
  const id = set(1000, 500).get(ali)?.movement?.id;
  charge(twin, "2026-01-31");
  set(1000, 0);
  merge();
  expect(
    late(ali, "2026-01-31").find(({ movementId }) => movementId === id)
  ).toMatchObject({ amount: tl(30) });
});
