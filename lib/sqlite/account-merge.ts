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
 * Where the journal of this very merge begins: domain-party moves the rows one after another, each
 * written as `["from","to"]` (`?2`), and removes the account last. What stands before that run is
 * older; a merge taken back is written with the same two accounts and ends with its own note.
 */
const BEFORE_SQL = `SELECT COALESCE((SELECT j.seq FROM data_journal j
  WHERE instr(j.changes, ?2) = 0 AND j.seq < (SELECT MAX(d.seq) FROM data_journal d
    WHERE d.table_name = 'party_account' AND d.row_id = ?1 AND d.op = 'delete')
  ORDER BY j.seq DESC LIMIT 1), 0) AS seq`;

/** Whether this merge (the journal after `?3`) moved a movement here from `?1`: 1 or 0. */
const cameOver = (movement: string): string =>
  `EXISTS (SELECT 1 FROM data_journal j
    WHERE j.table_name = 'party_movement' AND j.row_id = ${movement}.id AND j.seq > ?3
      AND json_extract(j.changes, '$.account_id[0]') = ?1)`;

/** The last debt one of the accounts had of a source and took back, and the source. */
type Dead = {
  id: string;
  sourceType: string;
  sourceId: string;
  cameOver: 0 | 1;
};

/**
 * The debts one account had taken back while the other's of the same source stands: the devir of
 * one card removed, the other's in force. What was charged on them is none of the standing one's.
 */
const DEAD_SQL = `SELECT MAX(dead.id) AS id, dead.source_type AS sourceType,
    dead.source_id AS sourceId, ${cameOver("dead")} AS cameOver
  FROM party_movement dead
  JOIN party_movement live ON live.source_type = dead.source_type
    AND live.source_id = dead.source_id AND live.account_id = dead.account_id
    AND live.part_id IS NULL AND live.reversal_of IS NULL AND live.reversed_by IS NULL
  WHERE dead.account_id = ?2 AND dead.part_id IS NULL AND dead.reversal_of IS NULL
    AND dead.reversed_by IS NOT NULL AND ${cameOver("dead")} <> ${cameOver("live")}
  GROUP BY dead.source_type, dead.source_id, ${cameOver("dead")}`;

/**
 * Moves every schedule, plan, line, rule, charge and recurring record of one party account to
 * another: domain-party's `onAccountMerge` calls it when it merges two accounts. Movements keep
 * their ids, so a line's `party_movement_id` stays right. Two debts of one source that stand side
 * by side now (each account's devir) keep their own charges and postponement: those of the one
 * that came over name its movement. Those of a debt taken back name its movement too, never the
 * other account's debt. Of what an account may have only once (an active late rule)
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

      /** Gives a movement what one account's replaced parts of its source were charged. */
      const takeReplaced = (id: string, accountId: AccountId): void => {
        rewrite(
          charges,
          "base_id",
          { base_id: id },
          `account_id = ? AND base_type = ? AND base_id IN (SELECT old.id
            FROM party_movement old JOIN party_movement m ON m.id = ?
              AND old.account_id = m.account_id AND old.source_type = m.source_type
              AND old.source_id = m.source_id
            WHERE old.part_id IS NOT NULL AND old.reversed_by IS NOT NULL)`,
          accountId,
          MOVEMENT_TYPE,
          id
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
        takeReplaced(part.id, fromId);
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

      const { seq } = ctx.get<{ seq: number }>(
        BEFORE_SQL,
        fromId,
        JSON.stringify([fromId, toId])
      ) as { seq: number };
      for (const dead of ctx.all<Dead>(DEAD_SQL, fromId, toId, seq)) {
        const owner = dead.cameOver === 1 ? fromId : toId;
        const isDevir = dead.sourceType === ACCOUNT_TYPE;
        rewrite(
          charges,
          "base_id",
          { base_type: MOVEMENT_TYPE, base_id: dead.id },
          "account_id = ? AND base_type = ? AND base_id = ?",
          owner,
          dead.sourceType,
          isDevir ? owner : dead.sourceId
        );
        takeReplaced(dead.id, owner);
        const due = isDevir
          ? ctx.postponementOf(ACCOUNT_TYPE, owner)
          : undefined;
        if (due !== undefined)
          postponement.remove(due.id as string, due.version as number, {
            reason,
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
      // A devir that came over alone goes on under the account's name; of two taken back, one does.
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
