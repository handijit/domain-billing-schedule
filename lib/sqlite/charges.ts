import type { Row } from "@handijitcom/data";
import { addDays } from "@handijitcom/date";
import { asKurus } from "@handijitcom/decimal";
import type { Kurus } from "@handijitcom/decimal";
import {
  ACCRUAL_SOURCE_TYPE,
  BILLING_SCHEDULE_RECORD_TYPES,
  earlyDiscount,
  fillText,
  lastEarlyDay,
  lateCharge,
  paidEarlyDiscount,
  spreadPayments,
} from "@handijitcom/domain-billing-schedule";
import type {
  Accrual,
  AccrualId,
  ApplyLateChargesInput,
  BillingScheduleApi,
  Charge,
  ChargeId,
  ChargeQuery,
  ChargeScope,
  DatedPayment,
  EarlyDiscountInput,
  EarlyDiscountLine,
  EarlyDiscountsQuery,
  LateChargeLine,
  LateChargesQuery,
  LateRule,
  ReverseChargesInput,
  RevenueItemId,
} from "@handijitcom/domain-billing-schedule";
import { SETTLING_KINDS } from "@handijitcom/domain-party";
import type {
  AccountId,
  Movement,
  MovementId,
} from "@handijitcom/domain-party";

import type { Catalog } from "./catalog";
import { dayTr, filtersOf, MOVEMENT_TYPE } from "./context";
import type { Context } from "./context";
import type { PlanParts } from "./plan-lines";
import { toAccrual, toCharge, toPlan } from "./rows";
import type { Standings } from "./standing";

// Late interest and early payment discounts. What a rule makes of a debt up to a day is worked
// out from the debt and its payments every time and what was charged of it before is taken off,
// so a run repeated the same day, or after months, charges each day once. Interest is never
// counted on interest: a late charge is no debt to be late with.

/** The ledger's own kind for late interest (vade farkı). */
const LATE_KIND = "due_difference";
/** The kinds of movement that are no debt to be late with or to pay early. */
const NOT_A_DEBT: ReadonlySet<string> = new Set([...SETTLING_KINDS, LATE_KIND]);
/** How many movements of an account are read at a time. */
const PAGE = 2000;

const { installment: LINE_TYPE } = BILLING_SCHEDULE_RECORD_TYPES;

/** What is due on one day, with what was paid of it. */
type DuePart = { dueDate: string; amount: Kurus; payments: DatedPayment[] };

/** A debt as interest and discounts are worked out on it. */
type Debt = {
  accountId: AccountId;
  baseType: string;
  baseId: string;
  /** Its movement, or null for a line of a plan that posts nothing. */
  movement: Movement | null;
  reference: string;
  /** The day it is expected on. */
  dueDate: string;
  amount: Kurus;
  payments: DatedPayment[];
  /** The parts it is due in, a day each; none of a debt due on one day. */
  parts?: readonly DuePart[];
  currency: string;
  revenueItemId: RevenueItemId | null;
  sourceType: string | null;
  sourceId: string | null;
};

type ChargesPart = Pick<
  BillingScheduleApi,
  | "previewLateCharges"
  | "applyLateCharges"
  | "previewEarlyDiscounts"
  | "applyEarlyDiscount"
  | "listCharges"
  | "reverseCharges"
>;

/** What taking a debt back does with the charges on it. */
type ChargeBook = {
  /** Whether something was paid of the late interest posted for a debt. */
  isPaid: (baseType: string, baseId: string) => boolean;
  /** Takes back what was posted for a debt that is taken back itself. */
  takeBack: (
    baseType: string,
    baseId: string,
    reason: string,
    date?: string
  ) => void;
  /** The same for an accrual line, by the plan line it posts or by itself. */
  takeBackOf: (accrual: Row, reason: string, date?: string) => void;
  /** Marks the charge a reversed accrual line posted, if it posted one. */
  settleLine: (accrual: Row) => void;
};

const createCharges = (
  ctx: Context,
  catalog: Catalog,
  plans: PlanParts,
  standings: Standings
): ChargesPart & ChargeBook => {
  const { stores, texts } = ctx;

  // ---------------------------------------------------------------------- the debts ---
  /**
   * When a posted debt is to be paid: the day the party ledger was told last (a postponement tells
   * it too), else `expected`. Due in parts, what was paid closed the earliest first.
   */
  const dueOf = (
    movement: Movement,
    expected: string
  ): DuePart & Pick<Debt, "parts"> => {
    const agreed = ctx.agreedDue(movement.id);
    const debt = {
      dueDate: expected,
      amount: movement.amount,
      payments: ctx.payments(movement.id),
    };
    if (agreed === null) return debt;
    if (agreed.parts === null) return { ...debt, dueDate: agreed.dueOn };
    const lines = agreed.parts.map(({ amount, dueOn }) => ({
      id: dueOn,
      seq: 0,
      dueDate: dueOn,
      amount,
      settled: 0,
    }));
    const paid = spreadPayments(lines, debt.payments);
    return {
      ...debt,
      parts: lines.map(({ amount, dueDate }) => ({
        dueDate,
        amount: asKurus(amount),
        payments: paid.get(dueDate) as DatedPayment[],
      })),
    };
  };

  /** A posted line of this module as a debt; null when it is none (a credit, interest). */
  const debtOfAccrual = (row: Row): Debt | null => {
    const accrual = toAccrual(row, null, null);
    if (
      accrual.side !== "debit" ||
      (accrual.purpose !== null && accrual.purpose !== "attendance_charge")
    )
      return null;
    const movement = ctx.ledger().get(accrual.partyMovementId) as Movement;
    return {
      accountId: accrual.accountId,
      baseType:
        accrual.installmentId === null ? ACCRUAL_SOURCE_TYPE : LINE_TYPE,
      baseId: accrual.installmentId ?? accrual.id,
      movement,
      reference:
        accrual.installmentId === null
          ? accrual.reference || (accrual.description ?? "")
          : (accrual.description as string),
      ...dueOf(movement, ctx.accrual(row).effectiveDueDate),
      currency: accrual.currency,
      revenueItemId: accrual.revenueItemId,
      sourceType: accrual.sourceType,
      sourceId: accrual.sourceId,
    };
  };

  /** The movements the plans that post nothing are paid by: their lines are the debts. */
  const plannedDebts = (accountId: AccountId | undefined): Set<MovementId> => {
    const debtsOf = ctx.options.planDebts;
    return new Set(
      debtsOf === undefined ? [] : datePlans(accountId).flatMap(debtsOf)
    );
  };

  const datePlans = (accountId: AccountId | undefined) => {
    const { where, params } = filtersOf([
      ["status", "active"],
      ["accrue", "none"],
      ["direction", "receivable"],
      ["account_id", accountId],
    ]);
    return stores.plan.list({ where: where.join(" AND "), params }).map(toPlan);
  };

  /** Another module's movement as a debt; null when it is none. */
  const debtOfMovement = (
    movement: Movement,
    planned: ReadonlySet<MovementId>
  ): Debt | null => {
    if (
      movement.side !== "debit" ||
      movement.amount === 0 ||
      movement.reversalOf !== null ||
      movement.reversedBy !== null ||
      NOT_A_DEBT.has(movement.kind) ||
      planned.has(movement.id) ||
      chargesOf([
        ["document_type", movement.sourceType ?? MOVEMENT_TYPE],
        ["document_id", movement.sourceId ?? movement.id],
        ["status <> ?", "reversed"],
      ]).length > 0
    )
      return null;
    const { id: baseId, type: baseType } = ctx.baseOf(movement);
    return {
      accountId: movement.accountId,
      baseType,
      baseId,
      movement,
      reference: movement.reference || movement.description,
      ...dueOf(movement, ctx.postponedTo(baseType, baseId) ?? movement.dueDate),
      currency: movement.currency,
      revenueItemId: null,
      sourceType: movement.sourceType,
      sourceId: movement.sourceId,
    };
  };

  /** The lines of the plans that post nothing, as debts. */
  const plannedLines = (accountId: AccountId | undefined): Debt[] => {
    if (ctx.options.planDebts === undefined) return [];
    return datePlans(accountId).flatMap((plan) => {
      const lines = plans
        .installmentsOf(plan.id)
        .filter((line) => line.status !== "cancelled");
      const payments = standings.paymentsOf(plan, lines);
      return lines.map((line) => ({
        accountId: plan.accountId,
        baseType: LINE_TYPE,
        baseId: line.id,
        movement: null,
        reference: plans.describe(plan, line),
        dueDate: line.effectiveDueDate,
        amount: line.amount,
        payments: payments.get(line.id) as DatedPayment[],
        currency: plan.currency,
        revenueItemId: plan.revenueItemId,
        sourceType: plan.sourceType,
        sourceId: plan.sourceId,
      }));
    });
  };

  /** Every debit movement of an account that another module posted. */
  const otherMovements = (accountId: AccountId): Movement[] => {
    const face = ctx.ledger();
    if (face.movements === undefined)
      throw new TypeError(
        "createBillingScheduleService: pass createPartyStore's ledger; its movements are needed for the scope account"
      );
    const found: Movement[] = [];
    for (let offset = 0; ; offset += PAGE) {
      const { rows, total } = face.movements({
        accountId,
        limit: PAGE,
        offset,
      });
      found.push(...rows);
      if (offset + PAGE >= total) break;
    }
    return found
      .filter((row) => row.sourceType !== ACCRUAL_SOURCE_TYPE)
      .toSorted((a, b) => a.id.localeCompare(b.id));
  };

  const debtsIn = ({ accountId, scope }: ChargeScope): Debt[] => {
    if (scope === "account" && accountId === undefined)
      ctx.fail("invalid", {}, { accountId: texts.fields.accountRequired });
    const { where, params } = filtersOf([["account_id", accountId]]);
    const own = ctx
      .all<Row>(
        `SELECT * FROM billingschedule_accrual
          WHERE ${["reversal_of IS NULL AND reversed_by IS NULL", ...where].join(" AND ")}
          ORDER BY due_date, date, id`,
        ...params
      )
      .map(debtOfAccrual);
    const planned = plannedDebts(accountId);
    const others =
      scope === "account"
        ? otherMovements(accountId as AccountId).map((movement) =>
            debtOfMovement(movement, planned)
          )
        : [];
    return [...own, ...plannedLines(accountId), ...others]
      .filter((debt): debt is Debt => debt !== null)
      .toSorted((a, b) => a.dueDate.localeCompare(b.dueDate));
  };

  // -------------------------------------------------------------------- the charges ---
  const chargesOf = (
    pairs: readonly (readonly [string, string | undefined])[]
  ): Charge[] => {
    const { where, params } = filtersOf(pairs);
    return stores.charge
      .list({
        ...(where.length === 0 ? {} : { where: where.join(" AND "), params }),
        orderBy: "as_of, created_at, id",
      })
      .map(toCharge);
  };

  const listCharges = (query: ChargeQuery = {}): Charge[] =>
    chargesOf([
      ["account_id", query.accountId],
      ["kind", query.kind],
      ["status", query.status],
      ["base_type", query.baseType],
      ["base_id", query.baseId],
      ["payment_id", query.paymentId],
      ["document_type", query.document?.type],
      ["document_id", query.document?.id],
    ]);

  /** Writes a charge: the accrual line that posts it, unless the host's document does. */
  const insertCharge = (
    debt: Debt,
    values: {
      kind: Charge["kind"];
      rule: LateRule;
      asOf: string;
      amount: Kurus;
      paymentId: MovementId | null;
    },
    document: { type: string; id: string } | undefined,
    post: () => Accrual
  ): Charge => {
    const charge = toCharge(
      stores.charge.insert({
        account_id: debt.accountId,
        kind: values.kind,
        base_type: debt.baseType,
        base_id: debt.baseId,
        rule_id: values.rule.id,
        as_of: values.asOf,
        amount: values.amount,
        currency: debt.currency,
        accrual_id: document === undefined ? post().id : null,
        document_type: document?.type ?? null,
        document_id: document?.id ?? null,
        payment_id: values.paymentId,
        status: "active",
      })
    );
    ctx.emit({ type: "charge.applied", charge });
    return charge;
  };

  /** The late interest charged on a debt, and on what it took the place of, by day. */
  const lateChargesOf = ({
    accountId,
    baseId,
    baseType,
    movement,
  }: Debt): Charge[] => {
    const on = (type: string, id: string): Charge[] =>
      chargesOf([
        ["kind", "late"],
        ["status <> ?", "reversed"],
        ["base_type", type],
        ["base_id", id],
        ["account_id", accountId],
      ]);
    const replaced =
      movement === null || baseType === MOVEMENT_TYPE
        ? []
        : ctx.replacedParts(movement);
    return [
      ...on(baseType, baseId),
      ...replaced.flatMap((id) => on(MOVEMENT_TYPE, id)),
    ];
  };

  /** What of a debt's late interest is not charged yet, or null when nothing is. */
  const lateLineOf = (
    debt: Debt,
    asOf: string
  ): { line: LateChargeLine; rule: LateRule } | null => {
    const due = (debt.parts ?? [debt]).filter((part) => part.dueDate < asOf);
    const [first] = due;
    if (first === undefined) return null;
    const rule = catalog.lateRuleFor(debt);
    if (rule === null) return null;
    const before = lateChargesOf(debt);
    // Days another rule charged stay as they were charged; days before the rule are free.
    const start = [
      first.dueDate,
      addDays(rule.startsOn, -1),
      ...before
        .filter((charge) => charge.ruleId !== rule.id)
        .map((charge) => charge.asOf),
    ].reduce((latest, day) => (day > latest ? day : latest));
    const late = due.map((part) => ({
      dueDate: part.dueDate,
      ...lateCharge({
        ...part,
        asOf,
        basis: rule.basis,
        ratePct: rule.ratePct,
        rates: rule.rates,
        graceDays: rule.graceDays,
        countedTo: start,
      }),
    }));
    const sum = (of: "charge" | "open"): Kurus =>
      asKurus(late.reduce((total, part) => total + part[of], 0));
    const charge = sum("charge");
    const charged = before
      .filter((each) => each.asOf > start)
      .reduce((sum, each) => sum + each.amount, 0);
    if (charge <= charged) return null;
    // The oldest part that was charged says since when: one paid in its time is not late.
    const { dueDate, daysLate } = late.find(
      (part) => part.charge > 0
    ) as (typeof late)[number];
    return {
      rule,
      line: {
        accountId: debt.accountId,
        baseType: debt.baseType,
        baseId: debt.baseId,
        movementId: debt.movement?.id ?? null,
        reference: debt.reference,
        dueDate,
        daysLate,
        open: sum("open"),
        ruleId: rule.id,
        total: charge,
        charged: asKurus(charged),
        amount: asKurus(charge - charged),
        currency: debt.currency,
      },
    };
  };

  const previewLateCharges = (query: LateChargesQuery): LateChargeLine[] => {
    ctx.checkDays({ asOf: query.asOf });
    return debtsIn(query).flatMap(
      (debt) => lateLineOf(debt, query.asOf)?.line ?? []
    );
  };

  const applyLateCharges = (input: ApplyLateChargesInput): Charge[] =>
    ctx.tx(() => {
      const { asOf, dueDate = asOf, document } = input;
      ctx.checkDays({ asOf, dueDate });
      const only =
        input.baseIds === undefined ? null : new Set<string>(input.baseIds);
      return debtsIn(input).flatMap((debt) => {
        if (only !== null && !only.has(debt.baseId)) return [];
        const late = lateLineOf(debt, asOf);
        if (late === null) return [];
        const { rule, line } = late;
        return [
          insertCharge(
            debt,
            { kind: "late", rule, asOf, amount: line.amount, paymentId: null },
            document,
            () =>
              ctx.insertAccrual(
                {
                  accountId: debt.accountId,
                  kind: "manual",
                  side: "debit",
                  movementKind: LATE_KIND,
                  purpose: "late_charge",
                  revenueItemId: rule.revenueItemId,
                  sourceType: debt.sourceType,
                  sourceId: debt.sourceId,
                  date: asOf,
                  dueDate,
                  amount: line.amount,
                  reference: debt.reference,
                  description: fillText(texts.descriptions.lateCharge, {
                    reference: debt.reference,
                    date: dayTr(asOf),
                  }).trim(),
                },
                input
              )
          ),
        ];
      });
    });

  // ------------------------------------------------------------- the early discounts ---
  const previewEarlyDiscounts = (
    query: EarlyDiscountsQuery
  ): EarlyDiscountLine[] => {
    const paidOn = query.paidOn ?? ctx.today();
    ctx.checkDays({ paidOn });
    ctx.account(query.accountId);
    return debtsIn(query).flatMap((debt) => {
      const { movement } = debt;
      if (movement === null || movement.openAmount === 0) return [];
      const rule = catalog.lateRuleFor(debt);
      if (rule === null || rule.earlyPct === 0) return [];
      const lastDay = lastEarlyDay(debt.dueDate, rule.earlyMinDays);
      const discount = earlyDiscount(movement.openAmount, rule.earlyPct);
      if (paidOn > lastDay || discount === 0) return [];
      return [
        {
          baseType: debt.baseType,
          baseId: debt.baseId,
          movementId: movement.id,
          reference: debt.reference,
          dueDate: debt.dueDate,
          lastDay,
          open: movement.openAmount,
          discount,
          payable: asKurus(movement.openAmount - discount),
          currency: debt.currency,
          ruleId: rule.id,
        },
      ];
    });
  };

  /** The live debt a movement posts, or null when it is no debt a discount is given on. */
  const debtBehind = (movement: Movement): Debt | null => {
    const planned = plannedDebts(movement.accountId);
    if (movement.sourceType !== ACCRUAL_SOURCE_TYPE)
      return debtOfMovement(movement, planned);
    return movement.reversedBy === null && movement.reversalOf === null
      ? debtOfAccrual(ctx.accrualRow(movement.sourceId as AccrualId))
      : null;
  };

  const applyEarlyDiscount = (input: EarlyDiscountInput): Charge =>
    ctx.tx(() => {
      const movement = ctx.found(
        ctx.ledger().get(input.movementId) ?? undefined,
        "movement"
      );
      const payment = ctx.found(
        ctx.ledger().get(input.paymentId) ?? undefined,
        "movement"
      );
      const debt = debtBehind(movement) ?? ctx.fail("nothingToDiscount");
      const rule = catalog.lateRuleFor(debt);
      if (rule === null || rule.earlyPct === 0) return ctx.fail("noLateRule");
      const lastDay = lastEarlyDay(debt.dueDate, rule.earlyMinDays);
      if (payment.date > lastDay)
        ctx.fail("notEarly", { date: dayTr(lastDay) });
      const paid = ctx
        .allocations(movement.id)
        .filter((match) => match.creditId === payment.id)
        .reduce((sum, match) => sum + match.amount, 0);
      const given = chargesOf([
        ["payment_id", payment.id],
        ["base_type", debt.baseType],
        ["base_id", debt.baseId],
        ["status <> ?", "reversed"],
      ]);
      const open = movement.openAmount;
      // What the preview asked for closes the debt to the kuruş; less earns its share.
      const whole = earlyDiscount(asKurus(open + paid), rule.earlyPct);
      const amount = asKurus(
        open <= whole
          ? open
          : Math.min(paidEarlyDiscount(asKurus(paid), rule.earlyPct), open)
      );
      if (paid === 0 || given.length > 0 || amount === 0)
        ctx.fail("nothingToDiscount");
      return insertCharge(
        debt,
        {
          kind: "discount",
          rule,
          asOf: payment.date,
          amount,
          paymentId: payment.id,
        },
        input.document,
        () => {
          const accrual = ctx.insertAccrual(
            {
              accountId: debt.accountId,
              kind: "manual",
              side: "credit",
              movementKind: "accrual",
              purpose: "early_discount",
              revenueItemId: debt.revenueItemId,
              sourceType: debt.sourceType,
              sourceId: debt.sourceId,
              date: payment.date,
              dueDate: payment.date,
              amount,
              reference: debt.reference,
              description: fillText(texts.descriptions.earlyDiscount, {
                reference: debt.reference,
              }).trim(),
            },
            // The debt's own rate: a discount makes no exchange difference.
            { rate: movement.rate, rateDate: movement.rateDate }
          );
          ctx.ledger().allocate(movement.id, accrual.partyMovementId, amount);
          return accrual;
        }
      );
    });

  // ----------------------------------------------------------------- taking them back ---
  const settle = (charge: Charge, status: Charge["status"]): Charge => {
    const settled = toCharge(
      stores.charge.update(charge.id, charge.version, { status })
    );
    ctx.emit({ type: "charge.reversed", charge: settled });
    return settled;
  };

  const reverseLine = (
    charge: Charge,
    reason: string | null,
    date?: string
  ): void => {
    if (charge.accrualId === null) return;
    const row = ctx.accrualRow(charge.accrualId);
    if (row.reversed_by === null)
      ctx.reverse(row, ctx.reasonFor(row, reason), date);
  };

  const reverseCharges = (input: ReverseChargesInput): Charge[] =>
    ctx.tx(() => {
      const { chargeIds, date, document, paymentId, reason = null } = input;
      if (
        chargeIds === undefined &&
        paymentId === undefined &&
        document === undefined
      )
        throw new TypeError(
          "reverseCharges: give chargeIds, paymentId or document"
        );
      ctx.checkDays({ date });
      const charges =
        chargeIds === undefined
          ? listCharges({
              ...(paymentId === undefined ? {} : { paymentId }),
              ...(document === undefined ? {} : { document }),
            })
          : [...new Set<ChargeId>(chargeIds)].map((id) =>
              toCharge(ctx.found(stores.charge.get(id), "charge"))
            );
      return charges.flatMap((charge) => {
        const status =
          input.waive === true && charge.kind === "late"
            ? "waived"
            : "reversed";
        if (charge.status === "reversed" || charge.status === status) return [];
        reverseLine(charge, reason, date);
        return [settle(charge, status)];
      });
    });

  /** What stands of a debt's charges and was posted by this module. */
  const postedFor = (baseType: string, baseId: string): Charge[] =>
    chargesOf([
      ["base_type", baseType],
      ["base_id", baseId],
      ["status", "active"],
    ]).filter((charge) => charge.accrualId !== null);

  const isPaid: ChargeBook["isPaid"] = (baseType, baseId) =>
    postedFor(baseType, baseId).some((charge) => {
      const line = ctx.accrual(ctx.accrualRow(charge.accrualId as AccrualId));
      return charge.kind === "late" && line.openAmount !== line.amount;
    });

  const takeBack: ChargeBook["takeBack"] = (baseType, baseId, reason, date) => {
    for (const charge of postedFor(baseType, baseId)) {
      reverseLine(charge, reason, date);
      settle(charge, "reversed");
    }
  };

  return {
    previewLateCharges,
    applyLateCharges,
    previewEarlyDiscounts,
    applyEarlyDiscount,
    listCharges,
    reverseCharges,
    isPaid,
    takeBack,
    takeBackOf: (accrual, reason, date) => {
      if (accrual.installment_id === null)
        takeBack(ACCRUAL_SOURCE_TYPE, accrual.id as string, reason, date);
      else takeBack(LINE_TYPE, accrual.installment_id as string, reason, date);
    },
    // Interest taken back by its line was forgiven: the next run does not charge it again.
    settleLine: (accrual) => {
      for (const charge of chargesOf([
        ["accrual_id", accrual.id as string],
        ["status", "active"],
      ]))
        settle(charge, charge.kind === "late" ? "waived" : "reversed");
    },
  };
};

export { createCharges };
export type { ChargeBook };
