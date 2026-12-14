import { defineTable, schemaTable } from "@handijitcom/data";

const PREFIX = "billingschedule_";

// The module's tables as `@handijitcom/data`'s table registry knows them (ORTAK §2): the class
// of each, its columns with their types and scales, the bond column of the ledger, the business
// key and the fields folded into `search`. The store, the sync and the export archive read these
// declarations; `BILLING_SCHEDULE_SCHEMA_SQL` makes the same tables. A party account and a
// ledger movement are `@handijitcom/domain-party`'s, by foreign key (the dependency's
// direction); the record a charge is for (a contract, a safekeeping item) is polymorphic.

const schedule = defineTable({
  name: "billingschedule_schedule",
  prefix: PREFIX,
  class: "main",
  columns: {
    account_id: {
      type: "id",
      references: "party_account",
      specName: "hesap_id",
    },
    source_type: { type: "text", nullable: true, specName: "kaynak_turu" },
    source_id: { type: "text", nullable: true, specName: "kaynak_id" },
    amount: { type: "integer", scale: "kurus", specName: "tutar" },
    currency: { type: "text", specName: "para_birimi" },
    rule: { type: "json", specName: "tahakkuk_periyodu" },
    starts_on: { type: "date", specName: "baslangic" },
    ends_on: { type: "date", nullable: true, specName: "bitis" },
    proration: { type: "text", specName: "kist" },
    due_offset_days: { type: "integer", specName: "vade_gun" },
    business_day: { type: "text", specName: "is_gunu" },
    status: { type: "text", specName: "durum" },
    description: { type: "text", nullable: true, specName: "aciklama" },
  },
  description:
    "A periodic charge (dönemsel borçlandırma) of a party account: an amount every period of a recurrence rule, from a start to an end.",
});

const plan = defineTable({
  name: "billingschedule_plan",
  prefix: PREFIX,
  class: "main",
  columns: {
    account_id: {
      type: "id",
      references: "party_account",
      specName: "hesap_id",
    },
    kind: { type: "text", specName: "tur" },
    direction: { type: "text", specName: "yon" },
    source_type: { type: "text", nullable: true, specName: "kaynak_turu" },
    source_id: { type: "text", nullable: true, specName: "kaynak_id" },
    name: { type: "text", specName: "ad" },
    date: { type: "date", specName: "tarih" },
    currency: { type: "text", specName: "para_birimi" },
    total: { type: "integer", scale: "kurus", specName: "toplam_tutar" },
    down_payment: { type: "integer", scale: "kurus", specName: "pesinat" },
    count: { type: "integer", specName: "taksit_sayisi" },
    method: { type: "text", specName: "plan_turu" },
    accrue: { type: "text", specName: "borclandirma" },
    business_day: { type: "text", specName: "is_gunu" },
    status: { type: "text", specName: "durum" },
    note: { type: "text", nullable: true, specName: "aciklama" },
  },
  search: ["name", "note"],
  description:
    "A payment plan (ödeme planı) of a party account: a down payment and instalments.",
});

const installment = defineTable({
  name: "billingschedule_installment",
  prefix: PREFIX,
  class: "main",
  columns: {
    plan_id: {
      type: "id",
      references: "billingschedule_plan",
      specName: "plan_id",
    },
    seq: { type: "integer", specName: "sira" },
    kind: { type: "text", specName: "tur" },
    due_date: { type: "date", specName: "vade_tarihi" },
    amount: { type: "integer", scale: "kurus", specName: "tutar" },
    status: { type: "text", specName: "durum" },
    accrual_id: {
      type: "id",
      nullable: true,
      references: "billingschedule_accrual",
      specName: "tahakkuk_id",
    },
  },
  description:
    "A line of a payment plan (taksit): its due date, amount and the accrual line that posted it; amounts in its plan's currency.",
});

const accrual = defineTable({
  name: "billingschedule_accrual",
  prefix: PREFIX,
  class: "ledger",
  columns: {
    account_id: {
      type: "id",
      references: "party_account",
      specName: "hesap_id",
    },
    kind: { type: "text", specName: "kaynak" },
    side: { type: "text", specName: "yon" },
    // Unique among live lines: two files that charged the same period meet as a conflict.
    accrual_key: { type: "text", nullable: true, businessKey: true },
    schedule_id: {
      type: "id",
      nullable: true,
      references: "billingschedule_schedule",
    },
    plan_id: {
      type: "id",
      nullable: true,
      references: "billingschedule_plan",
    },
    installment_id: {
      type: "id",
      nullable: true,
      references: "billingschedule_installment",
    },
    recurring_id: {
      type: "id",
      nullable: true,
      references: "billingschedule_recurring",
    },
    source_type: { type: "text", nullable: true },
    source_id: { type: "text", nullable: true, specName: "kayit_id" },
    period: { type: "period", nullable: true, specName: "donem" },
    period_start: { type: "date", nullable: true },
    period_end: { type: "date", nullable: true },
    used_days: { type: "integer", nullable: true },
    period_days: { type: "integer", nullable: true },
    date: { type: "date", specName: "tarih" },
    due_date: { type: "date", specName: "vade" },
    amount: { type: "integer", scale: "kurus", specName: "tutar" },
    currency: { type: "text", specName: "para_birimi" },
    rate: { type: "integer", scale: "rate6", specName: "kur" },
    rate_date: { type: "date", nullable: true, specName: "kur_tarihi" },
    amount_base: { type: "integer", scale: "kurus", specName: "tl_tutar" },
    party_movement_id: {
      type: "id",
      references: "party_movement",
      specName: "cari_hareketi_id",
    },
    reference: { type: "text", specName: "referans" },
    description: { type: "text", nullable: true, specName: "aciklama" },
    reversal_of: {
      type: "id",
      nullable: true,
      references: "billingschedule_accrual",
    },
    reversed_by: {
      type: "id",
      nullable: true,
      link: true,
      references: "billingschedule_accrual",
    },
    created_by: { type: "text", nullable: true },
  },
  description:
    "An accrual line (tahakkuk) posted once to the party ledger (source billingschedule.accrual) under its unique key; a correction is a reversal, reversed_by its bond column.",
});

const recurring = defineTable({
  name: "billingschedule_recurring",
  prefix: PREFIX,
  class: "main",
  columns: {
    name: { type: "text", specName: "ad" },
    // The name's Turkish sort key (`sortKeyTr`, ORTAK §6): the list's order.
    name_sort: { type: "text" },
    rule: { type: "json", specName: "siklik" },
    account_id: {
      type: "id",
      references: "party_account",
      specName: "hesap_id",
    },
    amount: { type: "integer", scale: "kurus", specName: "tutar" },
    currency: { type: "text", specName: "para_birimi" },
    status: { type: "text", specName: "durum" },
    note: { type: "text", nullable: true, specName: "aciklama" },
  },
  search: ["name", "note"],
  description:
    "A recurring charge (tekrarlayan tahakkuk): an amount on every occurrence of a recurrence rule.",
});

/** The module's tables, as `@handijitcom/data`'s registry reads them. */
const BILLING_SCHEDULE_TABLES = Object.freeze({
  schedule,
  plan,
  installment,
  accrual,
  recurring,
  schema: schemaTable(PREFIX),
});

export { BILLING_SCHEDULE_TABLES };
