import { uniqueKey } from "@handijitcom/data";
import type { Row } from "@handijitcom/data";
import { asPct2 } from "@handijitcom/decimal";
import {
  validateLateRuleInput,
  validateRevenueItemInput,
} from "@handijitcom/domain-billing-schedule";
import type {
  BillingScheduleApi,
  BillingScheduleTexts,
  LateRule,
  LateRuleId,
  LateRuleInput,
  RevenueItem,
  RevenueItemId,
  RevenueItemInput,
} from "@handijitcom/domain-billing-schedule";
import type { AccountId } from "@handijitcom/domain-party";
import { sortKeyTr } from "@handijitcom/tr";

import { dayTr } from "./context";
import type { Context } from "./context";
import { toLateRule, toRevenueItem } from "./rows";

// What charges are for (revenue items) and the late rules they follow. A record something uses
// is not removed, only made passive; the terms a late charge was worked out with are not changed
// under it: a new rate starts on a later day.

type Catalog = Pick<
  BillingScheduleApi,
  | "getRevenueItem"
  | "listRevenueItems"
  | "saveRevenueItem"
  | "removeRevenueItem"
  | "getLateRule"
  | "listLateRules"
  | "lateRuleFor"
  | "saveLateRule"
  | "removeLateRule"
>;

/** What names a revenue item, in the order a refusal looks for it. */
const ITEM_USERS = [
  ["billingschedule_accrual", "accrual"],
  ["billingschedule_schedule", "schedule"],
  ["billingschedule_plan", "plan"],
  ["billingschedule_late_rule", "lateRule"],
] as const satisfies readonly (readonly [
  string,
  keyof BillingScheduleTexts["records"],
])[];

const createCatalog = (ctx: Context): Catalog => {
  const { stores, texts } = ctx;

  const getRevenueItem = (id: RevenueItemId): RevenueItem =>
    toRevenueItem(ctx.found(stores.revenueItem.get(id), "revenueItem"));

  const getLateRule = (id: LateRuleId): LateRule =>
    toLateRule(ctx.found(stores.lateRule.get(id), "lateRule"));

  const saveRevenueItem = (input: RevenueItemInput): RevenueItem =>
    ctx.tx(() => {
      ctx.invalid(validateRevenueItemInput(input, texts));
      if (input.id !== undefined) getRevenueItem(input.id);
      const lateRule =
        input.lateRuleId === undefined || input.lateRuleId === null
          ? null
          : getLateRule(input.lateRuleId);
      const code = input.code?.trim() || null;
      const codeKey = code === null ? null : uniqueKey(code);
      if (
        codeKey !== null &&
        stores.revenueItem.count({
          where: "code_key = ? AND id <> ?",
          params: [codeKey, input.id ?? ""],
        }) > 0
      )
        ctx.fail("invalid", {}, { code: texts.fields.codeTaken });
      const name = input.name.trim();
      const values = {
        code,
        code_key: codeKey,
        name,
        name_sort: sortKeyTr(name),
        kind: input.kind ?? null,
        vat_pct: input.vatPct ?? null,
        late_rule_id: lateRule?.id ?? null,
        is_active: input.isActive === false ? 0 : 1,
        note: input.note ?? null,
      };
      return toRevenueItem(
        input.id === undefined
          ? stores.revenueItem.insert(values)
          : stores.revenueItem.update(input.id, input.version as number, values)
      );
    });

  const removeRevenueItem = (id: RevenueItemId, version: number): void => {
    ctx.tx(() => {
      const item = getRevenueItem(id);
      const user = ITEM_USERS.find(
        ([table]) =>
          ctx.get(
            `SELECT id FROM ${table} WHERE revenue_item_id = ? AND deleted_at IS NULL LIMIT 1`,
            id
          ) !== undefined
      );
      if (user !== undefined)
        ctx.fail("itemInUse", {
          name: item.name,
          reason: texts.records[user[1]],
        });
      stores.revenueItem.remove(id, version);
    });
  };

  /** The day late interest was charged up to by a rule, or null when it charged none. */
  const chargedTo = (id: LateRuleId): string | null =>
    (
      ctx.get<{ day: string | null }>(
        `SELECT max(as_of) AS day FROM billingschedule_charge
          WHERE rule_id = ? AND kind = 'late' AND status <> 'reversed' AND deleted_at IS NULL`,
        id
      ) as { day: string | null }
    ).day;

  /** The terms that decided the days up to `day`, as text. */
  const termsUpTo = (
    rule: Pick<
      LateRule,
      "basis" | "ratePct" | "rates" | "graceDays" | "startsOn"
    >,
    day: string
  ): string =>
    JSON.stringify([
      rule.basis,
      rule.ratePct,
      rule.graceDays,
      rule.startsOn,
      rule.rates
        .filter((rate) => rate.from <= day)
        .map((rate) => [rate.from, rate.ratePct]),
    ]);

  const saveLateRule = (input: LateRuleInput): LateRule =>
    ctx.tx(() => {
      ctx.invalid(validateLateRuleInput(input, texts));
      const current = input.id === undefined ? null : getLateRule(input.id);
      const accountId = input.accountId ?? null;
      if (accountId !== null) ctx.account(accountId);
      const revenueItem = ctx.revenueItem(input.revenueItemId);
      const isGeneral = input.isGeneral === true;
      const isActive = input.isActive !== false;
      const terms = {
        basis: input.basis ?? "monthly30",
        ratePct: input.ratePct,
        rates: (input.rates ?? []).map(({ from, ratePct }) => ({
          from,
          ratePct,
        })),
        graceDays: input.graceDays ?? 0,
        startsOn: input.startsOn ?? current?.startsOn ?? ctx.today(),
      };
      const day = current === null ? null : chargedTo(current.id);
      if (
        current !== null &&
        day !== null &&
        termsUpTo(terms, day) !== termsUpTo(current, day)
      )
        ctx.fail("ruleCharged", { date: dayTr(day) });
      // One rule for an account, one for everybody else.
      const other = isActive
        ? stores.lateRule.list({
            where: `is_active = 1 AND id <> ? AND ${accountId === null ? "is_general = 1 AND ? = 1" : "account_id = ?"}`,
            params: [current?.id ?? "", accountId ?? (isGeneral ? 1 : 0)],
          })[0]
        : undefined;
      if (other !== undefined)
        ctx.fail("ruleExists", { name: other.name as string });
      const name = input.name.trim();
      const values = {
        name,
        name_sort: sortKeyTr(name),
        account_id: accountId,
        is_general: isGeneral ? 1 : 0,
        basis: terms.basis,
        rate_pct: terms.ratePct,
        rates: JSON.stringify(terms.rates),
        grace_days: terms.graceDays,
        starts_on: terms.startsOn,
        early_pct: input.earlyPct ?? asPct2(0),
        early_min_days: input.earlyMinDays ?? 0,
        revenue_item_id: revenueItem?.id ?? null,
        is_active: isActive ? 1 : 0,
        note: input.note ?? null,
      };
      return toLateRule(
        current === null
          ? stores.lateRule.insert(values)
          : stores.lateRule.update(current.id, input.version as number, values)
      );
    });

  const removeLateRule = (id: LateRuleId, version: number): void => {
    ctx.tx(() => {
      const rule = getLateRule(id);
      const usedByItem =
        stores.revenueItem.count({ where: "late_rule_id = ?", params: [id] }) >
        0;
      const usedByCharge =
        stores.charge.count({
          where: "rule_id = ? AND status <> 'reversed'",
          params: [id],
        }) > 0;
      if (usedByItem || usedByCharge)
        ctx.fail("ruleInUse", {
          name: rule.name,
          reason: texts.records[usedByItem ? "revenueItem" : "charge"],
        });
      stores.lateRule.remove(id, version);
    });
  };

  const lateRuleFor = ({
    accountId,
    revenueItemId,
  }: {
    accountId: AccountId;
    revenueItemId?: RevenueItemId | null;
  }): LateRule | null => {
    const row = ctx.get<Row>(
      `SELECT r.*, CASE WHEN r.account_id IS NOT NULL THEN 0 WHEN i.id IS NOT NULL THEN 1 ELSE 2 END AS rank
         FROM billingschedule_late_rule r
         LEFT JOIN billingschedule_revenue_item i ON i.late_rule_id = r.id AND i.id = ?
        WHERE r.is_active = 1 AND r.deleted_at IS NULL
          AND (r.account_id = ? OR (r.account_id IS NULL AND (i.id IS NOT NULL OR r.is_general = 1)))
        ORDER BY rank LIMIT 1`,
      revenueItemId ?? "",
      accountId
    );
    return row === undefined ? null : toLateRule(row);
  };

  return {
    getRevenueItem,
    listRevenueItems: (query = {}) =>
      stores.revenueItem
        .list({
          ...(query.includeInactive === true ? {} : { where: "is_active = 1" }),
          orderBy: "name_sort, id",
        })
        .map(toRevenueItem),
    saveRevenueItem,
    removeRevenueItem,
    getLateRule,
    listLateRules: () =>
      stores.lateRule.list({ orderBy: "name_sort, id" }).map(toLateRule),
    lateRuleFor,
    saveLateRule,
    removeLateRule,
  };
};

export { createCatalog };
export type { Catalog };
