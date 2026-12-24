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
    revenue_item_id: {
      type: "id",
      nullable: true,
      references: "billingschedule_revenue_item",
      specName: "gelir_kalemi_id",
    },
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
    revenue_item_id: {
      type: "id",
      nullable: true,
      references: "billingschedule_revenue_item",
      specName: "gelir_kalemi_id",
    },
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
    // What was paid of it when its plan changed or a line was postponed: it stays its own.
    settled_amount: { type: "integer", scale: "kurus" },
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
    // Bond columns: a plan's lines follow it to another document (`movePlanSource`).
    source_type: { type: "text", nullable: true, link: true },
    source_id: {
      type: "text",
      nullable: true,
      link: true,
      specName: "kayit_id",
    },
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
    revenue_item_id: {
      type: "id",
      nullable: true,
      references: "billingschedule_revenue_item",
      specName: "gelir_kalemi_id",
    },
    purpose: { type: "text", nullable: true, specName: "amac" },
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
    resume_on: { type: "date", nullable: true },
  },
  search: ["name", "note"],
  description:
    "A recurring charge (tekrarlayan tahakkuk): an amount on every occurrence of a recurrence rule.",
});

const revenueItem = defineTable({
  name: "billingschedule_revenue_item",
  prefix: PREFIX,
  class: "main",
  columns: {
    code: { type: "text", nullable: true, specName: "kod" },
    code_key: { type: "text", nullable: true, businessKey: true },
    name: { type: "text", specName: "ad" },
    name_sort: { type: "text" },
    kind: { type: "text", nullable: true, specName: "tur" },
    vat_pct: {
      type: "integer",
      nullable: true,
      scale: "pct2",
      specName: "kdv",
    },
    late_rule_id: {
      type: "id",
      nullable: true,
      references: "billingschedule_late_rule",
      specName: "gecikme_kurali_id",
    },
    is_active: { type: "boolean", specName: "aktif" },
    note: { type: "text", nullable: true, specName: "aciklama" },
  },
  search: ["code", "name", "note"],
  description: "What a charge is for (gelir kalemi).",
});

const lateRule = defineTable({
  name: "billingschedule_late_rule",
  prefix: PREFIX,
  class: "main",
  columns: {
    name: { type: "text", specName: "ad" },
    name_sort: { type: "text" },
    account_id: {
      type: "id",
      nullable: true,
      references: "party_account",
      specName: "hesap_id",
    },
    is_general: { type: "boolean", specName: "genel" },
    basis: { type: "text", specName: "esas" },
    rate_pct: { type: "integer", scale: "pct2", specName: "oran" },
    rates: { type: "json", specName: "tarihli_oranlar" },
    grace_days: { type: "integer", specName: "odemesiz_gun" },
    starts_on: { type: "date", specName: "baslangic" },
    early_pct: { type: "integer", scale: "pct2", specName: "iskonto" },
    early_min_days: { type: "integer", specName: "erken_gun" },
    revenue_item_id: {
      type: "id",
      nullable: true,
      references: "billingschedule_revenue_item",
      specName: "gelir_kalemi_id",
    },
    is_active: { type: "boolean", specName: "aktif" },
    note: { type: "text", nullable: true, specName: "aciklama" },
  },
  description:
    "A late payment and early payment rule (gecikme kuralı): of one account, of a revenue item's lines, or general.",
});

const charge = defineTable({
  name: "billingschedule_charge",
  prefix: PREFIX,
  class: "main",
  columns: {
    account_id: {
      type: "id",
      references: "party_account",
      specName: "hesap_id",
    },
    kind: { type: "text", specName: "tur" },
    base_type: { type: "text", specName: "borc_turu" },
    base_id: { type: "text", specName: "borc_id" },
    rule_id: {
      type: "id",
      references: "billingschedule_late_rule",
      specName: "kural_id",
    },
    as_of: { type: "date", specName: "tarih" },
    amount: { type: "integer", scale: "kurus", specName: "tutar" },
    currency: { type: "text", specName: "para_birimi" },
    accrual_id: {
      type: "id",
      nullable: true,
      references: "billingschedule_accrual",
      specName: "tahakkuk_id",
    },
    document_type: { type: "text", nullable: true, specName: "belge_turu" },
    document_id: { type: "text", nullable: true, specName: "belge_id" },
    payment_id: {
      type: "id",
      nullable: true,
      references: "party_movement",
      specName: "odeme_id",
    },
    status: { type: "text", specName: "durum" },
  },
  description:
    "Late interest charged on a debt up to a day, or the discount an early payment earned on it: what keeps either from being given twice.",
});

const postponement = defineTable({
  name: "billingschedule_due_override",
  prefix: PREFIX,
  class: "main",
  columns: {
    source_type: { type: "text", specName: "kaynak_turu" },
    source_id: { type: "text", specName: "kaynak_id" },
    source_key: { type: "text", businessKey: true },
    original_date: { type: "date", specName: "ilk_vade" },
    previous_date: { type: "date", specName: "onceki_vade" },
    effective_date: { type: "date", specName: "yeni_vade" },
    reason: { type: "text", specName: "gerekce" },
    previous_id: {
      type: "id",
      nullable: true,
      references: "billingschedule_due_override",
    },
  },
  description:
    "A postponed due date (erteleme) of a plan line, an accrual line or another package's record; one in force per record.",
});

const planChange = defineTable({
  name: "billingschedule_plan_change",
  prefix: PREFIX,
  class: "main",
  columns: {
    plan_id: {
      type: "id",
      references: "billingschedule_plan",
      specName: "plan_id",
    },
    change_no: { type: "integer", specName: "sira" },
    date: { type: "date", specName: "tarih" },
    reason: { type: "text", specName: "gerekce" },
    carried: { type: "integer", scale: "kurus", specName: "kalan" },
    difference: { type: "integer", scale: "kurus", specName: "fark" },
    before: { type: "json", specName: "eski_plan" },
    after: { type: "json", specName: "yeni_plan" },
    status: { type: "text", specName: "durum" },
  },
  description:
    "A change of a payment plan (plan değişikliği): why, and the plan before and after it.",
});

const recurringTask = defineTable({
  name: "billingschedule_recurring_task",
  prefix: PREFIX,
  class: "main",
  columns: {
    kind: { type: "text", specName: "tur" },
    name: { type: "text", specName: "ad" },
    name_sort: { type: "text" },
    rule: { type: "json", specName: "siklik" },
    account_id: {
      type: "id",
      nullable: true,
      references: "party_account",
      specName: "hesap_id",
    },
    amount: {
      type: "integer",
      nullable: true,
      scale: "kurus",
      specName: "tutar",
    },
    currency: { type: "text", specName: "para_birimi" },
    template: { type: "json", specName: "sablon" },
    status: { type: "text", specName: "durum" },
    note: { type: "text", nullable: true, specName: "aciklama" },
    resume_on: { type: "date", nullable: true },
  },
  search: ["name", "note"],
  description:
    "A recurring task (tekrarlayan kayıt) the host carries out: an invoice draft, a planned payment, an expense.",
});

const recurringRun = defineTable({
  name: "billingschedule_recurring_run",
  prefix: PREFIX,
  class: "main",
  columns: {
    task_id: {
      type: "id",
      references: "billingschedule_recurring_task",
      specName: "tekrar_id",
    },
    occurrence_key: { type: "text" },
    planned: { type: "date", specName: "plan_gunu" },
    date: { type: "date", specName: "tarih" },
    amount: {
      type: "integer",
      nullable: true,
      scale: "kurus",
      specName: "tutar",
    },
    result_type: { type: "text", nullable: true, specName: "sonuc_turu" },
    result_id: { type: "text", nullable: true, specName: "sonuc_id" },
  },
  description:
    "An occurrence of a recurring task carried out, once per task and planned day.",
});

/** The module's tables, as `@handijitcom/data`'s registry reads them. */
const BILLING_SCHEDULE_TABLES = Object.freeze({
  schedule,
  plan,
  installment,
  accrual,
  recurring,
  revenueItem,
  lateRule,
  charge,
  postponement,
  planChange,
  recurringTask,
  recurringRun,
  schema: schemaTable(PREFIX),
});

export { BILLING_SCHEDULE_TABLES };
