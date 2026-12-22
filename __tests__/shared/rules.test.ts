import { asKurus } from "@handijitcom/decimal";
import { describe, expect, test } from "vitest";

import {
  coveredDays,
  daysIn,
  inHolidayCalendar,
  isPeriodRule,
  LAST_DAY,
  lineDates,
  monthlyRule,
  periodsBetween,
  planLines,
  prorate,
  resumeDay,
  rollDue,
  sameOccurrences,
  spreadPayments,
} from "../../lib/index";

describe("the arithmetic", () => {
  test("proration by days, rounded once half away from zero", () => {
    expect(prorate(asKurus(30_000), 15, 30)).toBe(15_000);
    expect(prorate(asKurus(10_000), 19, 28)).toBe(6_786);
    expect(prorate(asKurus(1), 1, 2)).toBe(1);
    expect(prorate(asKurus(1), 0, 31)).toBe(0);
    for (const [used, days] of [
      [-1, 30],
      [31, 30],
      [1, 0],
      [1.5, 30],
      [1, Number.NaN],
    ] as const)
      expect(() => prorate(asKurus(1), used, days)).toThrow(RangeError);
  });

  test("days of a span and the days a service covers", () => {
    expect(daysIn("2026-11-01", "2026-11-30")).toBe(30);
    expect(daysIn("2026-11-02", "2026-11-01")).toBe(0);
    expect(coveredDays("2026-11-01", "2026-11-30", "2026-11-16", null)).toBe(
      15
    );
    expect(
      coveredDays("2026-11-01", "2026-11-30", "2026-10-01", "2026-11-10")
    ).toBe(10);
    expect(coveredDays("2026-11-01", "2026-11-30", "2026-12-01", null)).toBe(0);
  });

  test("holidays: the calendar's reach and a due date's move", () => {
    expect(inHolidayCalendar("2026-10-29")).toBe(true);
    expect(inHolidayCalendar("2040-01-01")).toBe(false);
    expect(inHolidayCalendar("1900-01-01")).toBe(false);
    expect(rollDue("2026-10-29", "none")).toBe("2026-10-29");
    expect(rollDue("2026-10-29", "forward")).toBe("2026-10-30");
    expect(rollDue("2026-11-01", "backward")).toBe("2026-10-30");
  });

  test("a schedule's periods end the day before the next start, also past the rule's end", () => {
    const rule = { ...monthlyRule("2026-01-31", 2) };
    expect(periodsBetween(rule, "2026-01-01", "2026-12-31")).toEqual([
      {
        key: "2026-01-31",
        start: "2026-01-31",
        end: "2026-02-27",
        period: "2026-01",
      },
      {
        key: "2026-02-28",
        start: "2026-02-28",
        end: "2026-03-30",
        period: "2026-02",
      },
    ]);
    expect(
      periodsBetween(monthlyRule("2026-01-31", 2), "2026-03-01", "2026-12-31")
    ).toEqual([]);
    expect(LAST_DAY).toBe("9999-12-31");
    expect(isPeriodRule(rule)).toBe(true);
    expect(isPeriodRule({ ...rule, time: "09:00" } as never)).toBe(false);
    expect(isPeriodRule({ ...rule, except: ["2026-02-28"] } as never)).toBe(
      false
    );
    expect(
      isPeriodRule({ ...rule, nonBusinessDay: { action: "forward" } } as never)
    ).toBe(false);
  });

  test("a plan's dates and lines", () => {
    expect(lineDates(monthlyRule("2026-01-31", 3), 3)).toEqual([
      "2026-01-31",
      "2026-02-28",
      "2026-03-31",
    ]);
    expect(
      lineDates(
        { schema: 1, frequency: "weekly", start: "2026-11-02" } as never,
        2
      )
    ).toEqual(["2026-11-02", "2026-11-09"]);
    expect(
      planLines({
        method: "equal",
        total: asKurus(1_000),
        downPayment: asKurus(0),
        downPaymentDate: "2026-11-01",
        dueDates: ["2026-12-01", "2027-01-01", "2027-02-01"],
      }).map((line) => line.amount)
    ).toEqual([333, 333, 334]);
    expect(
      planLines({
        method: "manual",
        total: asKurus(1_000),
        downPayment: asKurus(100),
        downPaymentDate: "2026-11-01",
        dueDates: [],
      })
    ).toEqual([{ kind: "down_payment", dueDate: "2026-11-01", amount: 100 }]);
  });

  test("a changed rule goes on from the old rule's next period", () => {
    const from = (more: object) =>
      ({
        schema: 1,
        frequency: "monthly",
        start: "2026-01-05",
        ...more,
      }) as never;
    expect(sameOccurrences(from({}), from({ end: { count: 3 } }))).toBe(true);
    expect(sameOccurrences(from({}), from({ start: "2026-01-01" }))).toBe(
      false
    );
    expect(resumeDay(from({}), "2026-03-05")).toBe("2026-04-01");
    // Its end does not matter: the next period is where another rule starts.
    expect(resumeDay(from({ end: { count: 3 } }), "2026-03-05")).toBe(
      "2026-04-01"
    );
    expect(resumeDay(from({ frequency: "yearly" }), "2026-01-05")).toBe(
      "2027-01-01"
    );
    expect(resumeDay(from({ frequency: "weekly" }), "2026-01-05")).toBe(
      "2026-01-12"
    );
    expect(resumeDay(from({ frequency: "daily" }), "2026-01-05")).toBe(
      "2026-01-06"
    );
  });

  test("payments fill the settled parts, then the earliest lines", () => {
    const line = (id: string, seq: number, dueDate: string, settled = 0) => ({
      id,
      seq,
      dueDate,
      amount: 100,
      settled,
    });
    const spread = spreadPayments(
      [
        line("late", 1, "2026-05-01", 40),
        line("b", 3, "2026-02-01"),
        line("a", 2, "2026-02-01"),
      ],
      [
        { date: "2026-03-01", amount: 120 },
        { date: "2026-01-01", amount: 30 },
      ]
    );
    expect(spread.get("late")).toEqual([
      { date: "2026-01-01", amount: 30 },
      { date: "2026-03-01", amount: 10 },
    ]);
    expect(spread.get("a")).toEqual([{ date: "2026-03-01", amount: 100 }]);
    expect(spread.get("b")).toEqual([{ date: "2026-03-01", amount: 10 }]);
  });
});
