import type { MovementId } from "@handijitcom/domain-party";
import { describe, expect, test } from "vitest";

import type { BillingScheduleEvent } from "../../lib/index";
import { MISSING, refused, setup, tl } from "../support/billing";

const LINE = "billingschedule.installment";
const ACCRUAL = "billingschedule.accrual";

const world = (accrue: "on_create" | "on_due" | "none" = "on_create") => {
  const events: BillingScheduleEvent[] = [];
  const debts: MovementId[] = [];
  const base = setup({
    planDebts: () => debts,
    onEvent: (event) => events.push(event),
  });
  const plan = base.service.createPlan({
    accountId: base.ali,
    name: "Taksit",
    date: "2026-01-01",
    total: tl(400),
    count: 4,
    firstDue: "2026-01-31",
    accrue,
  });
  const lineId = (index: number) => plan.installments[index]?.id as string;
  const days = () =>
    base.service
      .getPlan(plan.id)
      .installments.map((line) => line.effectiveDueDate);
  return { ...base, events, debts, plan, lineId, days };
};

describe("a postponed due date", () => {
  test("stands beside the record's own, is late from the new day, and is undone", () => {
    const { service, party, ali, plan, lineId, days, events } = world();
    const postpone = (dueDate: string, reason = "Hastalık") =>
      service.postpone({
        sourceType: LINE,
        sourceId: lineId(0),
        dueDate,
        reason,
      });
    const first = postpone("2026-02-10");
    expect(first).toMatchObject({
      originalDate: "2026-01-31",
      previousDate: "2026-01-31",
      effectiveDate: "2026-02-10",
      previousId: null,
      isCurrent: true,
    });
    const line = service.getPlan(plan.id).installments[0];
    expect([line?.dueDate, line?.effectiveDueDate]).toEqual([
      "2026-01-31",
      "2026-02-10",
    ]);
    expect(service.listOverdue({ asOf: "2026-02-10" })).toEqual([]);
    expect(service.listOverdue({ asOf: "2026-02-12" })).toMatchObject([
      { dueDate: "2026-01-31", effectiveDueDate: "2026-02-10", daysOverdue: 2 },
    ]);
    const dueOn = () =>
      party.ledger
        .openDebts({ accountId: ali })
        .find((debt) => debt.movement.id === movementId)?.dueOn;
    const { partyMovementId: movementId } = service.getAccrual(
      line?.accrualId as never
    );
    expect(dueOn()).toBe("2026-02-10");
    for (const day of ["2026-02-10", "2026-02-01"])
      expect(refused(() => postpone(day), "invalid")).toEqual({
        dueDate: "Bugünkü vadeden (10.02.2026) sonraki bir gün seçin.",
      });
    // By its accrual line it is the same postponement.
    const second = service.postpone({
      sourceType: ACCRUAL,
      sourceId: line?.accrualId as string,
      dueDate: "2026-02-20",
      reason: "Yine",
    });
    expect(second).toMatchObject({ sourceType: LINE, previousId: first.id });
    expect(service.listPostponements()).toEqual([second]);
    expect(
      service
        .listPostponements({ sourceId: lineId(0), includePast: true })
        .map((each) => each.isCurrent)
    ).toEqual([false, true]);
    expect(service.listPostponements({ from: "2026-02-21" })).toEqual([]);
    expect(
      service.listPostponements({
        sourceType: LINE,
        to: "2026-02-15",
        includePast: true,
      })
    ).toHaveLength(1);
    service.undoPostponement(second.id, second.version);
    expect(days()[0]).toBe("2026-02-10");
    expect(dueOn()).toBe("2026-02-10");
    const [back] = service.listPostponements();
    service.undoPostponement(back?.id as never, back?.version as number);
    expect(days()[0]).toBe("2026-01-31");
    expect(dueOn() ?? null).toBeNull();
    refused(() => service.undoPostponement(first.id, 1), "notFound");
    expect(
      events.map((event) => event.type).filter((type) => type.startsWith("due"))
    ).toEqual([
      "due.postponed",
      "due.postponed",
      "due.restored",
      "due.restored",
    ]);
  });

  test("the unpaid lines of a plan together, paid ones left alone", () => {
    const { service, collect, ali, plan, days } = world();
    collect(ali, tl(150), "2026-02-01");
    const moved = service.postponePlan({
      planId: plan.id,
      months: 1,
      reason: "Yaz arası",
    });
    expect(moved).toHaveLength(3);
    // 31 January is paid; 28 February, 31 March and 30 April a month on.
    expect(days()).toEqual([
      "2026-01-31",
      "2026-03-28",
      "2026-04-30",
      "2026-05-30",
    ]);
    const again = service.postponePlan({
      planId: plan.id,
      days: 10,
      from: "2026-05-01",
      reason: "Yine",
    });
    expect(again.map((each) => each.effectiveDate)).toEqual(["2026-06-09"]);
    expect(service.getPlanStanding(plan.id).paid).toBe(tl(150));
    refused(
      () =>
        service.postponePlan({
          planId: plan.id,
          days: 1,
          from: "2027-01-01",
          reason: "Yine",
        }),
      "nothingToPostpone",
      "BLOCKED"
    );
  });

  test("moved to a business day, always a later one", () => {
    const { service, ali } = setup();
    const plan = service.createPlan({
      accountId: ali,
      name: "P",
      date: "2026-11-01",
      total: tl(1),
      count: 1,
      firstDue: "2026-11-13",
      businessDay: "backward",
    });
    // A Friday and a day more: back from Saturday is the same Friday, so Monday it is.
    const [moved] = service.postponePlan({
      planId: plan.id,
      days: 1,
      reason: "Rica",
    });
    expect(moved?.effectiveDate).toBe("2026-11-16");
  });

  test("a waiting line is posted on the day it is expected", () => {
    const { service, party, plan, lineId } = world("on_due");
    service.postpone({
      sourceType: LINE,
      sourceId: lineId(0),
      dueDate: "2026-02-15",
      reason: "Rica",
    });
    expect(service.runPlans({ upTo: "2026-02-14" }).created).toEqual([]);
    const [posted] = service.runPlans({ upTo: "2026-02-15" }).created;
    expect(posted).toMatchObject({
      date: "2026-02-15",
      dueDate: "2026-01-31",
      effectiveDueDate: "2026-02-15",
    });
    expect(party.ledger.get(posted?.partyMovementId as never)?.dueDate).toBe(
      "2026-02-15"
    );
    // Its line taken back waits again, still postponed.
    service.reverseAccrual(posted?.id as never);
    expect(service.listPostponements()).toHaveLength(1);
    const [current] = service.listPostponements();
    service.undoPostponement(current?.id as never, current?.version as number);
    expect(service.getPlan(plan.id).installments[0]?.effectiveDueDate).toBe(
      "2026-01-31"
    );
  });

  test("a payment stays with the line it paid when the lines change order", () => {
    const { service, party, ali, debts, collect, plan, lineId } = world("none");
    debts.push(
      party.ledger.post({
        accountId: ali,
        date: "2026-01-01",
        kind: "invoice",
        side: "debit",
        amount: tl(400),
        sourceType: "sales.invoice",
        sourceId: MISSING,
      }).id
    );
    collect(ali, tl(40), "2026-01-31");
    service.postpone({
      sourceType: LINE,
      sourceId: lineId(0),
      dueDate: "2026-12-31",
      reason: "Rica",
    });
    const paid = () =>
      service.getPlanStanding(plan.id).lines.map((line) => line.paid as number);
    expect(paid()).toEqual([tl(40), 0, 0, 0]);
    // The next payment goes to the line now expected first.
    collect(ali, tl(100), "2026-02-28");
    expect(paid()).toEqual([tl(40), tl(100), 0, 0]);
    refused(
      () =>
        service.postpone({
          sourceType: LINE,
          sourceId: lineId(1),
          dueDate: "2026-12-31",
          reason: "Rica",
        }),
      "alreadyPaid",
      "BLOCKED"
    );
  });

  test("a charge by hand, and another package's record", () => {
    const { service, collect, supplier, plan, lineId } = world();
    const line = service.accrue({
      accountId: supplier,
      amount: tl(10),
      side: "credit",
      date: "2026-01-01",
    });
    const postpone = (sourceType: string, sourceId: string, more = {}) =>
      service.postpone({
        sourceType,
        sourceId,
        dueDate: "2026-03-01",
        reason: "Rica",
        ...more,
      });
    const undone = postpone(ACCRUAL, line.id);
    service.undoPostponement(undone.id, undone.version);
    expect(service.getAccrual(line.id).effectiveDueDate).toBe("2026-01-01");
    postpone(ACCRUAL, line.id);
    expect(service.getAccrual(line.id).effectiveDueDate).toBe("2026-03-01");
    service.reverseAccrual(line.id);
    // Its postponement goes with it.
    expect(service.listPostponements()).toEqual([]);
    refused(() => postpone(ACCRUAL, line.id), "alreadyReversed");
    const { rows } = service.listAccruals({
      accountId: supplier,
      includeReversed: true,
    });
    refused(
      () => postpone(ACCRUAL, rows.find((row) => row.reversalOf)?.id as string),
      "alreadyReversed"
    );
    const paid = service.accrue({
      accountId: supplier,
      amount: tl(5),
      date: "2026-01-01",
    });
    collect(supplier, tl(5), "2026-01-02");
    refused(() => postpone(ACCRUAL, paid.id), "alreadyPaid");
    refused(() => postpone(LINE, MISSING), "notFound");
    service.cancelPlan(plan.id, plan.version);
    refused(() => postpone(LINE, lineId(0)), "planNotActive");

    expect(
      refused(() => postpone("treasury.cheque", MISSING), "invalid")
    ).toEqual({ currentDueDate: "Bu alan zorunlu." });
    const cheque = postpone("treasury.cheque", MISSING, {
      currentDueDate: "2026-02-01",
    });
    expect(cheque.originalDate).toBe("2026-02-01");
    // Known by now: its own day is not asked again.
    expect(
      postpone("treasury.cheque", MISSING, { dueDate: "2026-04-01" })
    ).toMatchObject({
      originalDate: "2026-02-01",
      previousDate: "2026-03-01",
    });
    const [current] = service.listPostponements({
      sourceType: "treasury.cheque",
    });
    service.undoPostponement(current?.id as never, current?.version as number);
    expect(service.listPostponements()[0]?.effectiveDate).toBe("2026-03-01");
  });

  test("a debt entered after its due date is postponed to a day before its entry", () => {
    const { service, party, ali } = setup();
    const line = service.accrue({
      accountId: ali,
      amount: tl(10),
      date: "2026-03-01",
      dueDate: "2026-01-01",
    });
    service.postpone({
      sourceType: ACCRUAL,
      sourceId: line.id,
      dueDate: "2026-02-01",
      reason: "Rica",
    });
    // The ledger takes no payment day before the debt's own: it is only kept here.
    expect(party.ledger.openDebts({ accountId: ali })[0]?.dueOn ?? null).toBe(
      null
    );
    expect(service.listPostponements({ includePast: true })).toHaveLength(1);
  });

  test("interest is counted from the postponed day", () => {
    const { service, lineId } = world();
    service.saveLateRule({
      name: "Genel",
      isGeneral: true,
      ratePct: 300 as never,
      startsOn: "2026-01-01",
    });
    service.postpone({
      sourceType: LINE,
      sourceId: lineId(0),
      dueDate: "2026-02-20",
      reason: "Rica",
    });
    expect(
      service
        .previewLateCharges({ asOf: "2026-02-27" })
        .map((line) => [line.dueDate, line.daysLate, line.amount])
    ).toEqual([["2026-02-20", 7, 70]]);
  });

  test("a line a change took out is not listed; undone, it is expected as before", () => {
    const { service, plan, lineId, days } = world();
    service.postpone({
      sourceType: LINE,
      sourceId: lineId(0),
      dueDate: "2026-02-15",
      reason: "Rica",
    });
    const change = service.changePlan({
      planId: plan.id,
      version: plan.version,
      date: "2026-01-15",
      reason: "Yeniden",
      count: 2,
      firstDue: "2026-03-31",
    });
    expect(service.listPostponements()).toEqual([]);
    service.undoPlanChange(change.id);
    expect(service.listPostponements()).toHaveLength(1);
    expect(days()[0]).toBe("2026-02-15");
  });
});
