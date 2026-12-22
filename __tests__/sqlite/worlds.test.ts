import { addDays } from "@handijitcom/date";
import { describe, expect, test } from "vitest";

import type { AccrualId, PlanId } from "../../lib/index";
import { monthly, setup, tl } from "../support/billing";

/** A seeded generator (a linear congruential one), so a failing world can be run again. */
const random = (seed: number) => {
  let state = seed;
  const next = (): number => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
  const int = (lo: number, hi: number): number =>
    lo + Math.floor(next() * (hi - lo + 1));
  const pick = <T>(list: readonly T[]): T => list[int(0, list.length - 1)] as T;
  return { int, pick };
};

const WORLDS = 60;
const STEPS = 30;

// Random worlds of schedules, plans, recurring charges, charges by hand, payments, reversals,
// cancellations, plan changes and their undoing, postponements and late interest, each followed by the invariants every world keeps: a run repeated writes
// nothing; no two live lines share a key; a live line's movement is live and a reversed line's
// is reversed; a plan line is accrued exactly when its line is live; and each account's ledger
// balance is its live lines minus its payments, to the kuruş.
describe("random worlds", () => {
  test("every world keeps the invariants", { timeout: 60_000 }, () => {
    for (let world = 0; world < WORLDS; world += 1) {
      const { int, pick } = random(7_000 + world);
      const { service, party, ali, supplier, collect, balanceOf } = setup();
      const accounts = [ali, supplier];
      const paid = new Map<string, number>(accounts.map((id) => [id, 0]));
      let today = "2026-01-01";
      service.saveLateRule({
        name: "Genel",
        isGeneral: true,
        ratePct: 450 as never,
        graceDays: int(0, 5),
        startsOn: today,
      });
      const refusal = (work: () => unknown): void => {
        try {
          work();
        } catch (error) {
          expect((error as Error).name).toBe("BillingScheduleError");
        }
      };
      for (let step = 0; step < STEPS; step += 1) {
        today = addDays(today, int(0, 20));
        const account = pick(accounts);
        switch (int(0, 13)) {
          case 0:
            service.saveSchedule({
              accountId: account,
              amount: tl(int(1, 500)),
              rule: monthly(addDays(today, -int(0, 40))),
              startsOn: addDays(today, -int(0, 40)),
              ...(int(0, 1) === 0
                ? { endsOn: addDays(today, int(0, 90)) }
                : {}),
              proration: pick(["none", "daily"] as const),
              dueOffsetDays: int(0, 15),
              businessDay: pick(["none", "forward", "backward"] as const),
            });
            break;
          case 1:
            service.createPlan({
              accountId: account,
              direction: pick(["receivable", "payable"] as const),
              name: `Plan ${String(step)}`,
              date: today,
              total: tl(int(1, 900)),
              count: int(1, 6),
              firstDue: addDays(today, int(0, 30)),
              accrue: pick(["on_create", "on_due", "none"] as const),
            });
            break;
          case 2:
            service.saveRecurring({
              name: `Tekrar ${String(step)}`,
              rule: monthly(addDays(today, -int(0, 60))),
              accountId: account,
              amount: tl(int(1, 100)),
            });
            break;
          case 3:
            refusal(() =>
              service.accrue({
                accountId: account,
                amount: tl(int(1, 50)),
                date: today,
                period: today.slice(0, 7),
                sourceType: "test.record",
                sourceId: String(int(1, 3)),
              })
            );
            break;
          case 4: {
            const amount = tl(int(1, 300));
            collect(account, amount, today);
            paid.set(account, (paid.get(account) ?? 0) + amount);
            break;
          }
          case 5: {
            const lines = service.listAccruals().rows;
            if (lines.length > 0)
              service.reverseAccrual(pick(lines).id as AccrualId);
            break;
          }
          case 6:
            service.cancelPeriod({
              period: today.slice(0, 7),
              kinds: ["periodic", "manual", "recurring"],
            });
            break;
          case 7: {
            const plans = service.listPlans({ status: "active" });
            if (plans.length > 0) {
              const plan = pick(plans);
              refusal(() =>
                service.cancelPlan(plan.id as PlanId, plan.version)
              );
            }
            break;
          }
          case 8: {
            const plans = service
              .listPlans({ status: "active" })
              .filter((plan) => plan.accrue !== "none");
            if (plans.length > 0) {
              const plan = pick(plans);
              refusal(() =>
                service.changePlan({
                  planId: plan.id,
                  version: plan.version,
                  date: today,
                  reason: "Değişiklik",
                  count: int(1, 5),
                  firstDue: addDays(today, int(0, 30)),
                  difference: pick([0, 0, tl(int(1, 40)), -int(1, 900)]),
                })
              );
            }
            break;
          }
          case 9: {
            const plans = service.listPlans();
            const changes =
              plans.length === 0 ? [] : service.listPlanChanges(pick(plans).id);
            if (changes.length > 0)
              refusal(() => service.undoPlanChange(pick(changes).id));
            break;
          }
          case 10: {
            const plans = service.listPlans({ status: "active" });
            if (plans.length > 0)
              refusal(() =>
                service.postponePlan({
                  planId: pick(plans).id,
                  days: int(1, 45),
                  reason: "Erteleme",
                })
              );
            break;
          }
          case 11: {
            const [postponement] = service.listPostponements();
            if (postponement !== undefined)
              service.undoPostponement(postponement.id, postponement.version);
            break;
          }
          case 12: {
            const charges = service.listCharges({ status: "active" });
            if (charges.length > 0)
              service.reverseCharges({
                chargeIds: [pick(charges).id],
                waive: int(0, 1) === 0,
              });
            break;
          }
          default:
            service.applyLateCharges({ asOf: today });
            expect(service.applyLateCharges({ asOf: today })).toEqual([]);
            break;
        }
        service.runSchedules({ upTo: today });
        service.runPlans({ upTo: today });
        service.runRecurring({ asOf: today });
        // A run repeated writes nothing.
        expect(service.runSchedules({ upTo: today }).created).toEqual([]);
        expect(service.runPlans({ upTo: today }).created).toEqual([]);
        expect(service.runRecurring({ asOf: today }).created).toEqual([]);
      }
      const all = service.listAccruals({
        includeReversed: true,
        limit: 100_000,
      }).rows;
      const live = all.filter(
        (line) => line.kind !== "reversal" && line.reversedBy === null
      );
      const keys = live.flatMap((line) =>
        line.key === null ? [] : [line.key]
      );
      expect(new Set(keys).size).toBe(keys.length);
      for (const line of all) {
        const movement = party.ledger.get(line.partyMovementId);
        if (line.kind === "reversal")
          expect(movement?.reversalOf).not.toBeNull();
        else
          expect(movement?.reversedBy === null).toBe(line.reversedBy === null);
      }
      // A charge counts exactly while its line is posted.
      for (const charge of service.listCharges())
        expect(charge.status === "active").toBe(
          live.some((line) => line.id === charge.accrualId)
        );
      // A plan is always the sum of its lines, whatever was changed and taken back.
      for (const plan of service.listPlans())
        expect(
          plan.installments.reduce((sum, line) => sum + line.amount, 0)
        ).toBe(plan.total);
      for (const plan of service.listPlans())
        for (const installment of plan.installments) {
          const line = live.find(
            (each) => each.installmentId === installment.id
          );
          expect(
            installment.status === "accrued",
            `${plan.name} ${String(installment.seq)}`
          ).toBe(line !== undefined);
        }
      for (const account of accounts) {
        const owed = live
          .filter((line) => line.accountId === account)
          .reduce(
            (sum, line) =>
              sum + (line.side === "debit" ? line.amount : -line.amount),
            0
          );
        expect(balanceOf(account), `world ${String(world)}`).toBe(
          owed - (paid.get(account) ?? 0)
        );
      }
    }
  });
});
