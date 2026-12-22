import { describe, expect, test } from "vitest";

import {
  BILLING_SCHEDULE_TEXTS as T,
  validateAccrualInput,
  validateAttendanceLineInput,
  validateCancelPeriodInput,
  validateLateRuleInput,
  validatePlanChangeInput,
  validatePlanInput,
  validatePostponeInput,
  validatePostponePlanInput,
  validateRecurringInput,
  validateRecurringTaskInput,
  validateRevenueItemInput,
  validateScheduleInput,
} from "../../lib/index";

const ID = "0193a3c4-7e21-7a3b-9c4d-00000000a001";
const rule = { schema: 1, frequency: "monthly", start: "2026-11-01" } as const;
const f = T.fields;

describe("the checks of the forms", () => {
  test("a schedule", () => {
    const base = {
      accountId: ID,
      amount: 100,
      rule,
      startsOn: "2026-11-01",
    } as never;
    expect(validateScheduleInput(base, T)).toEqual({});
    expect(
      validateScheduleInput(
        {
          id: "x",
          accountId: "x",
          sourceType: "Contract",
          sourceId: "",
          amount: -1,
          rule: { ...rule, time: "09:00" },
          startsOn: "2026-11-31",
          endsOn: "nope",
          proration: "weekly",
          dueOffsetDays: 3651,
          businessDay: "sideways",
          status: "done",
          description: "x".repeat(501),
        } as never,
        T
      )
    ).toEqual({
      id: f.invalidId,
      version: f.required,
      accountId: f.invalidId,
      sourceType: f.invalidName,
      sourceId: f.invalidId,
      amount: f.positiveAmount,
      rule: f.rulePeriodsOnly,
      startsOn: f.invalidDate,
      endsOn: f.invalidDate,
      proration: f.invalidChoice,
      dueOffsetDays: "0 ile 3650 arasında bir gün sayısı girin.",
      businessDay: f.invalidChoice,
      status: f.invalidChoice,
      description: "En çok 500 karakter olabilir.",
    });
    expect(
      validateScheduleInput(
        {
          ...(base as object),
          id: ID,
          version: 2,
          endsOn: "2026-10-31",
          sourceType: "a.b",
        } as never,
        T
      )
    ).toEqual({ endsOn: f.endBeforeStart, sourceId: f.required });
    expect(
      validateScheduleInput(
        { ...(base as object), sourceId: "1", dueOffsetDays: 1.5 } as never,
        T
      )
    ).toEqual({
      sourceType: f.required,
      dueOffsetDays: "0 ile 3650 arasında bir gün sayısı girin.",
    });
    expect(
      validateScheduleInput(
        {
          ...(base as object),
          sourceType: 7,
          sourceId: "x".repeat(65),
          description: "  ",
        } as never,
        T
      )
    ).toEqual({
      sourceType: f.invalidName,
      sourceId: f.invalidId,
      description: f.required,
    });
    expect(
      validateScheduleInput({ startsOn: "2026-11-01" } as never, T)
    ).toMatchObject({
      accountId: f.required,
      amount: f.positiveAmount,
    });
    // A rule the recurrence check refuses, and one without a frequency (a meter rule).
    expect(
      validateScheduleInput(
        { ...(base as object), rule: { schema: 1 } } as never,
        T
      ).rule
    ).toMatch(/^Tekrar kuralı geçersiz: /);
    expect(
      validateScheduleInput(
        {
          ...(base as object),
          rule: { schema: 1, meter: "km", every: 10, start: 0 },
        } as never,
        T
      ).rule
    ).toBe("Tekrar kuralı geçersiz: Listedeki seçeneklerden birini seçin.");
  });

  test("a plan", () => {
    const base = {
      accountId: ID,
      name: "P",
      date: "2026-11-01",
      total: 1000,
      count: 2,
      firstDue: "2026-12-01",
    };
    expect(validatePlanInput(base as never, T)).toEqual({});
    expect(
      validatePlanInput(
        {
          accountId: null,
          kind: "loan",
          direction: "up",
          name: 3,
          date: "x",
          total: 0,
          accrue: "later",
          businessDay: "x",
          rate: 0,
          rateDate: "x",
          note: "x".repeat(2001),
        } as never,
        T
      )
    ).toEqual({
      accountId: f.required,
      kind: f.invalidChoice,
      direction: f.invalidChoice,
      name: f.required,
      date: f.invalidDate,
      total: f.positiveAmount,
      accrue: f.invalidChoice,
      businessDay: f.invalidChoice,
      rate: f.invalidRate,
      rateDate: f.invalidDate,
      note: "En çok 2000 karakter olabilir.",
    });
    const shape = (extra: object) =>
      validatePlanInput({ ...base, ...extra } as never, T);
    expect(shape({ method: "annuity" })).toEqual({ method: f.invalidChoice });
    expect(shape({ downPayment: -1 })).toEqual({
      downPayment: f.nonNegativeAmount,
    });
    expect(shape({ downPayment: 1.5 })).toEqual({
      downPayment: f.nonNegativeAmount,
    });
    expect(shape({ downPayment: 1000 })).toEqual({
      downPayment: f.downPaymentTooLarge,
    });
    expect(shape({ downPaymentDate: "x" })).toEqual({
      downPaymentDate: f.invalidDate,
    });
    for (const count of [0, 601, 1.5, undefined])
      expect(shape({ count })).toEqual({
        count: "1 ile 600 arasında bir tam sayı girin.",
      });
    expect(shape({ dates: ["2026-12-01"] })).toEqual({
      dates: "Taksit sayısı kadar tarih girin (2).",
    });
    expect(shape({ dates: ["2026-12-01", "x"] })).toEqual({
      dates: f.invalidDate,
    });
    expect(shape({ dates: ["2026-10-01", "2026-12-01"] })).toEqual({
      dates: f.datesOrder,
    });
    expect(shape({ dates: ["2026-12-01", "2026-11-30"] })).toEqual({
      dates: f.datesOrder,
    });
    expect(shape({ dates: ["2026-11-01", "2026-11-01"] })).toEqual({});
    expect(shape({ rule })).toEqual({});
    expect(shape({ rule: { schema: 1 } }).rule).toMatch(
      /^Tekrar kuralı geçersiz/
    );
    expect(shape({ firstDue: undefined })).toEqual({
      firstDue: f.firstDueRequired,
    });
    expect(shape({ firstDue: "x" })).toEqual({ firstDue: f.invalidDate });
    const manual = (lines: unknown, extra: object = {}) =>
      validatePlanInput(
        { ...base, method: "manual", lines, ...extra } as never,
        T
      );
    expect(manual([{ dueDate: "2026-12-01", amount: 1000 }])).toEqual({});
    expect(
      manual([{ dueDate: "2026-12-01", amount: 900 }], { downPayment: 100 })
    ).toEqual({});
    expect(manual(undefined)).toEqual({ lines: f.linesRequired });
    expect(manual([{ dueDate: null, amount: 0.5 }])).toEqual({
      "lines[0].amount": f.positiveAmount,
      "lines[0].dueDate": f.required,
      lines: "Peşinatla satırların toplamı plan tutarına eşit olmalı (10,00).",
    });
    // A wrong total or date stops the shape's checks.
    expect(
      validatePlanInput({ ...base, total: -1, count: 0 } as never, T)
    ).toEqual({ total: f.positiveAmount });
  });

  test("a charge by hand, a recurring charge and a period's cancellation", () => {
    expect(
      validateAccrualInput(
        {
          accountId: ID,
          amount: 1,
          date: "2026-11-01",
          period: "2026",
        } as never,
        T
      )
    ).toEqual({});
    expect(
      validateAccrualInput(
        {
          accountId: ID,
          amount: 1,
          date: "2026-11-01",
          dueDate: "x",
          period: "2026-13",
          key: "k".repeat(201),
          side: "left",
          rate: -1,
          reference: "r".repeat(101),
          description: "d".repeat(501),
        } as never,
        T
      )
    ).toEqual({
      dueDate: f.invalidDate,
      period: f.invalidPeriod,
      key: "En çok 200 karakter olabilir.",
      side: f.invalidChoice,
      rate: f.invalidRate,
      reference: "En çok 100 karakter olabilir.",
      description: "En çok 500 karakter olabilir.",
    });
    expect(
      validateAccrualInput(
        { accountId: ID, amount: 1, date: "2026-11-01", period: null } as never,
        T
      )
    ).toEqual({});
    expect(
      validateRecurringInput(
        { name: "R", rule, accountId: ID, amount: 1 } as never,
        T
      )
    ).toEqual({});
    expect(
      validateRecurringInput(
        {
          id: ID,
          version: 1.5,
          name: "",
          rule,
          accountId: undefined,
          amount: 0,
          status: "x",
          note: 1,
        } as never,
        T
      )
    ).toEqual({
      version: f.required,
      name: f.required,
      accountId: f.required,
      amount: f.positiveAmount,
      status: f.invalidChoice,
      note: f.required,
    });
    expect(validateCancelPeriodInput({ period: "2026-11" }, T)).toEqual({});
    expect(
      validateCancelPeriodInput(
        {
          period: 202611,
          accountId: "x",
          scheduleIds: ["y"],
          kinds: ["installment"],
          reason: "r".repeat(501),
        } as never,
        T
      )
    ).toEqual({
      period: f.invalidPeriod,
      accountId: f.invalidId,
      "scheduleIds.0": f.invalidId,
      "kinds.0": f.invalidChoice,
      reason: "En çok 500 karakter olabilir.",
    });
  });

  test("a revenue item and a late rule", () => {
    expect(validateRevenueItemInput({ name: "Aidat" }, T)).toEqual({});
    expect(
      validateRevenueItemInput(
        {
          id: "x",
          name: " ",
          code: "c".repeat(41),
          kind: "Aidat",
          vatPct: 10_001,
          lateRuleId: "y",
          note: 1,
        } as never,
        T
      )
    ).toEqual({
      id: f.invalidId,
      version: f.required,
      code: "En çok 40 karakter olabilir.",
      name: f.required,
      kind: f.invalidName,
      vatPct: "%0 ile %100 arasında bir oran girin.",
      lateRuleId: f.invalidId,
      note: f.required,
    });
    expect(
      validateLateRuleInput(
        {
          name: "Genel",
          isGeneral: true,
          ratePct: 300,
          rates: [
            { from: "2026-01-01", ratePct: 400 },
            { from: "2026-07-01", ratePct: 500 },
          ],
        } as never,
        T
      )
    ).toEqual({});
    expect(
      validateLateRuleInput(
        {
          name: "Genel",
          isGeneral: true,
          accountId: ID,
          basis: "daily",
          rates: [
            { from: "2026-07-01", ratePct: -1 },
            { from: "2026-07-01", ratePct: 1 },
          ],
          graceDays: -1,
          startsOn: "2026-02-30",
          earlyPct: 9_901,
          earlyMinDays: 4_000,
          revenueItemId: "x",
        } as never,
        T
      )
    ).toEqual({
      isGeneral: f.scopeConflict,
      basis: f.invalidChoice,
      ratePct: f.required,
      "rates.0.ratePct": "%0 ile %1000 arasında bir oran girin.",
      "rates.1.from": f.ratesOrder,
      graceDays: "0 ile 3650 arasında bir gün sayısı girin.",
      startsOn: f.invalidDate,
      earlyPct: "%0 ile %99 arasında bir oran girin.",
      earlyMinDays: "0 ile 3650 arasında bir gün sayısı girin.",
      revenueItemId: f.invalidId,
    });
  });

  test("a postponement, of one record and of a plan", () => {
    const base = {
      sourceType: "sales.invoice",
      sourceId: ID,
      dueDate: "2026-12-01",
      reason: "Müşteri istedi",
    };
    expect(validatePostponeInput(base, T)).toEqual({});
    expect(
      validatePostponeInput(
        {
          sourceId: ID,
          dueDate: "x",
          currentDueDate: "y",
          reason: " ab ",
        } as never,
        T
      )
    ).toEqual({
      sourceType: f.required,
      dueDate: f.invalidDate,
      currentDueDate: f.invalidDate,
      reason: f.reasonTooShort,
    });
    expect(
      validatePostponeInput({ ...base, reason: "r".repeat(501) }, T)
    ).toEqual({ reason: "En çok 500 karakter olabilir." });
    const plan = { planId: ID, reason: "Hastalık" } as never;
    const by = (more: object) =>
      validatePostponePlanInput({ ...(plan as object), ...more } as never, T);
    expect(by({ days: 10 })).toEqual({});
    expect(by({ months: 1, from: "2026-12-01" })).toEqual({});
    for (const more of [
      {},
      { days: 1, months: 1 },
      { days: 0 },
      { months: 1.5 },
      { days: 3_651 },
    ])
      expect(by(more)).toEqual({ days: f.postponeBy });
  });

  test("a plan change", () => {
    const check = (more: object, carried = 1_000) =>
      validatePlanChangeInput(
        { planId: ID, date: "2026-11-01", ...more } as never,
        carried as never,
        T
      );
    expect(check({ count: 2, firstDue: "2026-12-01" })).toEqual({});
    expect(check({ count: 2, firstDue: "2026-12-01", reason: "" })).toEqual({
      reason: f.reasonTooShort,
    });
    expect(check({ difference: -1_001 })).toEqual({
      difference: "Düşülen tutar kalan borcu (10,00) aşamaz.",
    });
    expect(check({ difference: 0.5 }).difference).toBeDefined();
    // All of it taken off: the plan closes without a new line.
    expect(check({ difference: -1_000 })).toEqual({});
    expect(check({ difference: -1_000, lines: [] })).toEqual({});
    for (const more of [
      { count: 1 },
      { lines: [{ dueDate: "2026-12-01", amount: 1 }] },
    ])
      expect(check({ difference: -1_000, ...more })).toEqual({
        lines: "Peşinatla satırların toplamı plan tutarına eşit olmalı (0,00).",
      });
  });

  test("a recurring task and an attendance line", () => {
    const task = { kind: "invoice", name: "Kira", rule };
    expect(validateRecurringTaskInput(task, T)).toEqual({});
    expect(
      validateRecurringTaskInput({ ...task, amount: null, currency: "USD" }, T)
    ).toEqual({});
    expect(
      validateRecurringTaskInput(
        { name: "Kira", rule, amount: 0, currency: "usd" } as never,
        T
      )
    ).toEqual({
      kind: f.required,
      amount: f.positiveAmount,
      currency: f.invalidChoice,
    });
    const line = {
      accountId: ID,
      kind: "refund",
      sourceType: "membership.enrolment",
      sourceId: ID,
      period: "2026-02",
      units: 28,
      unitAmount: 100,
      date: "2026-03-01",
    };
    const check = (more: object) =>
      validateAttendanceLineInput({ ...line, ...more } as never, T);
    expect(check({})).toEqual({});
    expect(check({ units: 29 })).toEqual({
      units: "Dönemdeki gün sayısını (28) aşamaz.",
    });
    expect(check({ units: -1 })).toEqual({
      units: "0 ile 28 arasında bir gün sayısı girin.",
    });
    expect(check({ units: 1.5 }).units).toBeDefined();
    expect(
      check({ kind: undefined, sourceType: undefined, period: "2026" })
    ).toEqual({
      kind: f.invalidChoice,
      sourceType: f.required,
      period: f.invalidPeriod,
    });
    expect(check({ period: 202602 })).toEqual({ period: f.invalidPeriod });
  });
});
