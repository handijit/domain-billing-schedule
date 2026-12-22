import type { AccountId } from "@handijitcom/domain-party";

import type { Context } from "./context";
import { BILLING_SCHEDULE_TABLES } from "./tables";

/** Every column of this package that names a party account, from the tables' declarations. */
const ACCOUNT_COLUMNS = Object.values(BILLING_SCHEDULE_TABLES).flatMap(
  (table) =>
    Object.entries(table.columns).flatMap(([column, definition]) =>
      "references" in definition && definition.references === "party_account"
        ? [{ table: table.name, column }]
        : []
    )
);

/** The source type of an account's opening balance (devir), whose source is the account. */
const ACCOUNT_TYPE = "party.account";

/** Moves this module's records of one party account to another; rows moved per column. */
type MovePartyAccount = (
  fromId: AccountId,
  toId: AccountId,
  reason?: string | null
) => Record<string, number>;

/**
 * Moves every schedule, plan, line, rule, charge and recurring record of one party account to
 * another: domain-party's `onAccountMerge` calls it when it merges two accounts. Movements keep
 * their ids, so a line's `party_movement_id` stays right. Where both accounts have what one may
 * have only once (an active late rule, a postponed opening balance), the account that stays
 * keeps its own. Each moved row is journaled, as data's `mergeRecords` does.
 */
const createAccountMerge =
  (ctx: Context): MovePartyAccount =>
  (fromId, toId, reason = null) =>
    ctx.tx(() => {
      if (fromId === toId)
        throw new TypeError(
          "movePartyAccount: an account cannot be moved to itself"
        );
      const { lateRule, postponement } = ctx.stores;
      const ruleOf = (id: AccountId) =>
        lateRule.list({
          where: "account_id = ? AND is_active = 1",
          params: [id],
        })[0];
      const rule = ruleOf(fromId);
      if (rule !== undefined && ruleOf(toId) !== undefined)
        lateRule.remove(rule.id as string, rule.version as number, { reason });
      const moved: Record<string, number> = {};
      const move = (
        table: string,
        column: string,
        from: string,
        to: string,
        where = ""
      ): void => {
        const rows = ctx.all<{ id: string }>(
          `SELECT id FROM ${table} WHERE ${column} = ?${where}`,
          from
        );
        for (const { id } of rows) {
          ctx.run(`UPDATE ${table} SET ${column} = ? WHERE id = ?`, to, id);
          ctx.data.journal.append({
            table,
            rowId: id,
            op: "update",
            version: null,
            changes: { [column]: [from, to] },
            reason,
          });
        }
        moved[`${table}.${column}`] = rows.length;
      };
      for (const { table, column } of ACCOUNT_COLUMNS)
        move(table, column, fromId, toId);
      const due = ctx.postponementOf(ACCOUNT_TYPE, fromId);
      if (
        due !== undefined &&
        ctx.postponementOf(ACCOUNT_TYPE, toId) !== undefined
      )
        postponement.remove(due.id as string, due.version as number, {
          reason,
        });
      const { name: overrides } = BILLING_SCHEDULE_TABLES.postponement;
      move(
        BILLING_SCHEDULE_TABLES.charge.name,
        "base_id",
        fromId,
        toId,
        ` AND base_type = '${ACCOUNT_TYPE}'`
      );
      move(
        overrides,
        "source_id",
        fromId,
        toId,
        ` AND source_type = '${ACCOUNT_TYPE}'`
      );
      move(
        overrides,
        "source_key",
        `${ACCOUNT_TYPE}:${fromId}`,
        `${ACCOUNT_TYPE}:${toId}`
      );
      return moved;
    });

export { createAccountMerge };
export type { MovePartyAccount };
