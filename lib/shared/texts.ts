// The module's Turkish words: the refusals (one sentence each, what happened and what to do),
// the field messages of the forms and the names of the kinds and states a screen shows. A
// program replaces any of them (the service's `texts` option, `mergeBillingScheduleTexts`).

const BILLING_SCHEDULE_TEXTS = {
  errors: {
    invalid: "Bilgiler eksik ya da hatalı. İşaretli alanları düzeltin.",
    notFound: "{record} bulunamadı. Liste yenilenmiş olabilir; yeniden açın.",
    accountNotFound:
      "Cari hesap bulunamadı ya da silinmiş. Başka bir hesap seçin.",
    rateRequired: "{currency} hesabına yazmak için işlem gününün kurunu girin.",
    outsideHolidayCalendar:
      "{date} için resmî tatil takvimi yok. İş günü kaydırmasını kapatın ya da daha yakın bir tarih seçin.",
    keyConflict:
      "Bu dönem ({key}) başka bir tutarla zaten tahakkuk ettirilmiş. Önce o satırı iptal edin.",
    planNotActive:
      "Plan artık geçerli değil ({status}). Gerekirse yeni bir plan kurun.",
    alreadyReversed: "Bu tahakkuk satırı zaten iptal edilmiş.",
    notReversible:
      "Bu satır bir iptal satırıdır; iptal edilemez. Gerekirse elle yeni bir tahakkuk yazın.",
    scheduleCharged:
      "Bu borçlandırmayla dönem yazıldı; dönem kuralı artık değiştirilemez. Borçlandırmayı bitirip yeni kuralla yeni bir borçlandırma açın.",
    planPaid:
      "Planın ödenmiş satırı var; plan bütünüyle iptal edilemez. Ödenmemiş satırları tek tek iptal edin.",
  },
  records: {
    schedule: "Dönemsel borçlandırma",
    plan: "Ödeme planı",
    accrual: "Tahakkuk satırı",
    recurring: "Tekrarlayan tahakkuk",
  },
  fields: {
    required: "Bu alan zorunlu.",
    tooLong: "En çok {max} karakter olabilir.",
    invalidDate: "Geçerli bir tarih girin (GG.AA.YYYY).",
    invalidPeriod: "Dönemi YYYY-AA biçiminde girin.",
    invalidId: "Listeden bir kayıt seçin.",
    invalidChoice: "Listedeki seçeneklerden birini seçin.",
    invalidName:
      "Küçük harf, rakam ve alt çizgiyle yazın (en çok 40 karakter, harfle başlar).",
    positiveAmount: "Sıfırdan büyük bir tutar girin.",
    nonNegativeAmount: "Tutar eksi olamaz.",
    downPaymentTooLarge: "Peşinat toplam tutardan küçük olmalı.",
    invalidCount: "1 ile {max} arasında bir tam sayı girin.",
    invalidDays: "0 ile {max} arasında bir gün sayısı girin.",
    invalidRate: "Sıfırdan büyük bir kur girin.",
    endBeforeStart: "Bitiş başlangıçtan önce olamaz.",
    datesCount: "Taksit sayısı kadar tarih girin ({count}).",
    datesOrder: "Tarihler artan sırada ve plan tarihinden sonra olmalı.",
    linesTotal:
      "Peşinatla satırların toplamı plan tutarına eşit olmalı ({total}).",
    linesRequired: "En az bir satır girin.",
    firstDueRequired: "İlk vade ya da tarih listesi girin.",
    ruleInvalid: "Tekrar kuralı geçersiz: {reason}",
    rulePeriodsOnly:
      "Dönem kuralı saat, istisna gün ve tatil kaydırması taşıyamaz; vadeyi iş gününe kaydırma seçeneğiyle ayarlayın.",
  },
  planKinds: {
    installment: "Taksitli satış",
    contract: "Sözleşme",
    other: "Diğer",
  },
  planMethods: {
    equal: "Eşit taksit",
    manual: "Elle (düzensiz)",
  },
  accrueModes: {
    on_create: "Plan kurulunca borçlandır",
    on_due: "Vade gününde borçlandır",
    none: "Yalnız takvim (borç belgeden doğar)",
  },
  planStatuses: {
    active: "Geçerli",
    cancelled: "İptal edildi",
  },
  installmentKinds: {
    down_payment: "Peşinat",
    installment: "Taksit",
  },
  installmentStatuses: {
    planned: "Bekliyor",
    accrued: "Tahakkuk etti",
    cancelled: "İptal",
  },
  accrualKinds: {
    periodic: "Dönem",
    installment: "Taksit",
    manual: "Elle tahakkuk",
    recurring: "Tekrarlayan",
    reversal: "İptal",
  },
  runStatuses: {
    active: "Çalışıyor",
    paused: "Durduruldu",
    ended: "Bitti",
  },
  descriptions: {
    reversal: "İptal: {reference}",
    planCancelled: "Plan iptal edildi: {name}",
    downPayment: "{name} peşinat",
    installment: "{name} {seq}. taksit",
  },
} as const;

/** The module's texts, as `BILLING_SCHEDULE_TEXTS` holds them (overrides keep this shape). */
type BillingScheduleTexts = {
  readonly [Group in keyof typeof BILLING_SCHEDULE_TEXTS]: {
    readonly [Key in keyof (typeof BILLING_SCHEDULE_TEXTS)[Group]]: string;
  };
};

/** A program's replacements: any group, any sentence. */
type BillingScheduleTextOverrides = {
  readonly [Group in keyof BillingScheduleTexts]?: Partial<
    BillingScheduleTexts[Group]
  >;
};

/** The module's words with a program's replacements over them. */
const mergeBillingScheduleTexts = (
  overrides: BillingScheduleTextOverrides = {}
): BillingScheduleTexts => {
  const merged: Record<string, Record<string, string>> = {};
  for (const [group, words] of Object.entries(BILLING_SCHEDULE_TEXTS))
    merged[group] = {
      ...words,
      ...(overrides[group as keyof BillingScheduleTexts] as Record<
        string,
        string
      >),
    };
  return merged as BillingScheduleTexts;
};

/** A sentence with its `{name}` marks filled in; a mark without a value stays as it is. */
const fillText = (
  template: string,
  values: Readonly<Record<string, string | number>> = {}
): string =>
  template.replace(/\{(\w+)\}/g, (mark, name: string) =>
    Object.hasOwn(values, name) ? String(values[name]) : mark
  );

export { BILLING_SCHEDULE_TEXTS, fillText, mergeBillingScheduleTexts };
export type { BillingScheduleTextOverrides, BillingScheduleTexts };
