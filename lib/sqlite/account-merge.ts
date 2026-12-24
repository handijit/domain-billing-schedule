import type { AccountId } from "@handijitcom/domain-party";

import { MOVEMENT_TYPE } from "./context";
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

/** A movement the merge brought beside one of the same source, and the source it had before. */
type Part = { id: string; sourceType: string; sourceId: string };

/**
 * The parts this very merge made: domain-party's mark on a movement, then its move from the
 * account that goes. A part of an earlier merge was marked before another move.
 */
const PARTS_SQL = `SELECT m.id, m.source_type AS sourceType,
    CASE WHEN m.source_type = '${ACCOUNT_TYPE}' THEN ?1 ELSE m.source_id END AS sourceId
  FROM party_movement m
  WHERE m.account_id = ?2 AND m.part_id IS NOT NULL AND ?1 = (
    SELECT json_extract(j.changes, '$.account_id[0]') FROM data_journal j
    WHERE j.table_name = 'party_movement' AND j.row_id = m.id
      AND json_extract(j.changes, '$.account_id[0]') IS NOT NULL
      AND j.seq > (SELECT MAX(k.seq) FROM data_journal k
        WHERE k.table_name = 'party_movement' AND k.row_id = m.id
          AND json_extract(k.changes, '$.part_id[1]') IS NOT NULL)
    ORDER BY j.seq LIMIT 1)
  ORDER BY m.id`;

/**
 * Moves every schedule, plan, line, rule, charge and recurring record of one party account to
 * another: domain-party's `onAccountMerge` calls it when it merges two accounts. Movements keep
 * their ids, so a line's `party_movement_id` stays right. Two debts of one source that stand side
 * by side now (each account's devir) keep their own charges and postponement: those of the one
 * that came over name its movement. Of what an account may have only once (an active late rule)
 * the account that stays keeps its own. Each moved row is journaled, as data's `mergeRecords`
 * does, so that taking the merge back brings it back.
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
      const { name: charges } = BILLING_SCHEDULE_TABLES.charge;
      const { name: overrides } = BILLING_SCHEDULE_TABLES.postponement;
      const moved: Record<string, number> = {};
      /** Sets columns of the rows `where` finds and journals each; `counted` names the move. */
      const rewrite = (
        table: string,
        counted: string,
        values: Readonly<Record<string, string>>,
        where: string,
        ...params: readonly string[]
      ): void => {
        const columns = Object.keys(values);
        const rows = ctx.all<Record<string, string>>(
          `SELECT id, ${columns.join(", ")} FROM ${table} WHERE ${where}`,
          ...params
        );
        for (const { id, ...before } of rows) {
          ctx.run(
            `UPDATE ${table} SET ${columns.map((column) => `${column} = ?`).join(", ")} WHERE id = ?`,
            ...Object.values(values),
            id as string
          );
          ctx.data.journal.append({
            table,
            rowId: id as string,
            op: "update",
            version: null,
            changes: Object.fromEntries(
              columns.map((column) => [
                column,
                [before[column] as string, values[column] as string],
              ])
            ),
            reason,
          });
        }
        const key = `${table}.${counted}`;
        moved[key] = (moved[key] ?? 0) + rows.length;
      };
      /** Gives the postponements of one record, the replaced ones too, to another. */
      const movePostponements = (
        from: string,
        type: string,
        id: string
      ): void => {
        rewrite(
          overrides,
          "source_id",
          { source_type: type, source_id: id, source_key: `${type}:${id}` },
          "source_key = ?",
          from
        );
      };

      for (const part of ctx.all<Part>(PARTS_SQL, fromId, toId)) {
        rewrite(
          charges,
          "base_id",
          { base_type: MOVEMENT_TYPE, base_id: part.id },
          "account_id = ? AND base_type = ? AND base_id = ?",
          fromId,
          part.sourceType,
          part.sourceId
        );
        // What was charged on the parts it took the place of (a devir set anew) comes with it.
        rewrite(
          charges,
          "base_id",
          { base_id: part.id },
          `account_id = ? AND base_type = ? AND base_id IN (SELECT old.id
            FROM party_movement old JOIN party_movement m ON m.id = ?
              AND old.account_id = m.account_id AND old.source_type = m.source_type
              AND old.source_id = m.source_id
            WHERE old.part_id IS NOT NULL AND old.reversed_by IS NOT NULL)`,
          fromId,
          MOVEMENT_TYPE,
          part.id
        );
        if (part.sourceType === ACCOUNT_TYPE) {
          movePostponements(
            `${ACCOUNT_TYPE}:${fromId}`,
            MOVEMENT_TYPE,
            part.id
          );
          continue;
        }
        // A record both owed was postponed for both: each has the day of its own from here on.
        const shared = ctx.postponementOf(part.sourceType, part.sourceId);
        if (shared !== undefined)
          postponement.insert({
            source_type: MOVEMENT_TYPE,
            source_id: part.id,
            source_key: `${MOVEMENT_TYPE}:${part.id}`,
            original_date: shared.original_date as string,
            previous_date: shared.previous_date as string,
            effective_date: shared.effective_date as string,
            reason: shared.reason as string,
            previous_id: null,
          });
      }

      const ruleOf = (id: AccountId) =>
        lateRule.list({
          where: "account_id = ? AND is_active = 1",
          params: [id],
        })[0];
      const rule = ruleOf(fromId);
      if (rule !== undefined && ruleOf(toId) !== undefined)
        lateRule.remove(rule.id as string, rule.version as number, { reason });
      for (const { table, column } of ACCOUNT_COLUMNS)
        rewrite(table, column, { [column]: toId }, `${column} = ?`, fromId);
      // A devir that came over alone, or one taken back since, goes on under the account's name.
      const due = ctx.postponementOf(ACCOUNT_TYPE, fromId);
      if (
        due !== undefined &&
        ctx.postponementOf(ACCOUNT_TYPE, toId) !== undefined
      )
        postponement.remove(due.id as string, due.version as number, {
          reason,
        });
      rewrite(
        charges,
        "base_id",
        { base_id: toId },
        "base_type = ? AND base_id = ?",
        ACCOUNT_TYPE,
        fromId
      );
      movePostponements(`${ACCOUNT_TYPE}:${fromId}`, ACCOUNT_TYPE, toId);
      return moved;
    });

export { createAccountMerge };
export type { MovePartyAccount };
