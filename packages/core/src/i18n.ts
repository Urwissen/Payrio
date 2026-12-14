/**
 * Languages, locales and document texts.
 *
 * Payrio runs in Germany and Georgia. The UI and all printed or e-mailed documents
 * (receipts, kitchen tickets, invoices, guest messages) are available in German,
 * English and Georgian. Numbers, dates and money use the locale of the language,
 * the currency comes from the merchant's country settings (EUR or GEL).
 */
import { currency } from "./money.js";

export const LANGUAGES = ["de", "en", "ka"] as const;
export type Lang = (typeof LANGUAGES)[number];

/** Language names in their own language (for pickers). */
export const LANGUAGE_NAMES: Record<Lang, string> = { de: "Deutsch", en: "English", ka: "ქართული" };
/** Short codes shown on compact switches. */
export const LANGUAGE_SHORT: Record<Lang, string> = { de: "DE", en: "EN", ka: "KA" };
/** BCP 47 locale used for numbers, dates and money. */
export const LOCALE_TAGS: Record<Lang, string> = { de: "de-DE", en: "en-GB", ka: "ka-GE" };

export const isLang = (x: unknown): x is Lang => typeof x === "string" && (LANGUAGES as readonly string[]).includes(x);

/**
 * Picks the first supported language from a list of candidates, e.g. a user setting,
 * an Accept-Language header ("ka-GE,ka;q=0.9,en;q=0.8") or navigator.languages.
 */
export function pickLang(candidates: (string | null | undefined)[], fallback: Lang = "de"): Lang {
  for (const c of candidates) {
    if (!c) continue;
    for (const part of c.split(",")) {
      const code = part.split(";")[0].trim().slice(0, 2).toLowerCase();
      if (isLang(code)) return code;
    }
  }
  return fallback;
}

/** Default language for a country (ISO 3166 alpha-2 or alpha-3). */
export const languageForCountry = (country: string | null | undefined): Lang => (/^(GE|GEO)$/i.test(country ?? "") ? "ka" : /^(DE|DEU|AT|AUT|CH|CHE)$/i.test(country ?? "") ? "de" : "en");

// ---------------------------------------------------------------------------
// Formatting with a fallback for Georgian
// ---------------------------------------------------------------------------

/**
 * Chrome and Android ship without Georgian locale data (Intl falls back to en-US), while
 * Safari, Firefox, Node and Bun have it. Without it, numbers and dates use the German layout
 * (1.234,50 / 14.12.2026 / 24 h), which matches Georgian conventions, with Georgian names
 * for weekdays and months and the lari sign.
 */
const KA_WEEKDAYS = { long: ["კვირა", "ორშაბათი", "სამშაბათი", "ოთხშაბათი", "ხუთშაბათი", "პარასკევი", "შაბათი"], short: ["კვ", "ორშ", "სამ", "ოთხ", "ხუთ", "პარ", "შაბ"] };
const KA_MONTHS = {
  long: ["იანვარი", "თებერვალი", "მარტი", "აპრილი", "მაისი", "ივნისი", "ივლისი", "აგვისტო", "სექტემბერი", "ოქტომბერი", "ნოემბერი", "დეკემბერი"],
  short: ["იან", "თებ", "მარ", "აპრ", "მაი", "ივნ", "ივლ", "აგვ", "სექ", "ოქტ", "ნოე", "დეკ"],
};
const CURRENCY_SIGNS: Record<string, string> = { GEL: "₾", EUR: "€", USD: "$" };

const supportCache = new Map<string, boolean>();
/** True if this runtime has locale data for the tag (cached). */
export function localeSupported(tag: string): boolean {
  let ok = supportCache.get(tag);
  if (ok === undefined) {
    try {
      ok = Intl.DateTimeFormat.supportedLocalesOf([tag]).length > 0 && Intl.NumberFormat.supportedLocalesOf([tag]).length > 0;
    } catch {
      ok = false;
    }
    supportCache.set(tag, ok);
  }
  return ok;
}

const needsFallback = (lang: Lang) => lang === "ka" && !localeSupported(LOCALE_TAGS.ka);

/** Number in the language's format (Intl.NumberFormat options). */
export function formatNumberIn(lang: Lang, n: number, opts: Intl.NumberFormatOptions = {}): string {
  if (!needsFallback(lang)) return new Intl.NumberFormat(LOCALE_TAGS[lang], opts).format(n);
  if (opts.style !== "currency") return new Intl.NumberFormat("de-DE", opts).format(n);
  const code = (opts.currency ?? "EUR").toUpperCase();
  const plain = new Intl.NumberFormat("de-DE", { ...opts, style: "decimal", minimumFractionDigits: opts.minimumFractionDigits ?? 2, maximumFractionDigits: opts.maximumFractionDigits ?? 2 }).format(n);
  return `${plain}\u00a0${CURRENCY_SIGNS[code] ?? code}`;
}

/** Formats cents as money in the language's locale (currency defaults to the configured one). */
export const formatMoneyIn = (lang: Lang, cents: number, code = currency()) => formatNumberIn(lang, cents / 100, { style: "currency", currency: code });

/** Date and/or time in the language's format (Intl.DateTimeFormat options). */
export function formatDateWith(lang: Lang, date: Date | string, opts: Intl.DateTimeFormatOptions = {}): string {
  const d = typeof date === "string" ? new Date(date) : date;
  if (!needsFallback(lang)) return new Intl.DateTimeFormat(LOCALE_TAGS[lang], opts).format(d);
  const tz = opts.timeZone;
  const weekday = new Intl.DateTimeFormat("en-US", { weekday: "short", timeZone: tz }).format(d);
  const wd = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(weekday);
  const month = Number(new Intl.DateTimeFormat("en-US", { month: "numeric", timeZone: tz }).format(d)) - 1;
  const parts = new Intl.DateTimeFormat("de-DE", opts).formatToParts(d);
  return parts
    .map((p, i) => {
      if (p.type === "weekday") return KA_WEEKDAYS[opts.weekday === "long" ? "long" : "short"][wd];
      if (p.type === "month" && Number.isNaN(Number(p.value))) return KA_MONTHS[opts.month === "long" ? "long" : "short"][month];
      // "14. Dezember" → "14 დეკემბერი"
      if (p.type === "literal" && parts[i - 1]?.type === "day" && parts[i + 1]?.type === "month" && Number.isNaN(Number(parts[i + 1].value))) return " ";
      return p.value;
    })
    .join("");
}

export const formatDateIn = (lang: Lang, iso: string, opts: Intl.DateTimeFormatOptions = { day: "2-digit", month: "2-digit", year: "numeric" }) => formatDateWith(lang, iso, opts);

export const formatDateTimeIn = (lang: Lang, iso: string, opts: Intl.DateTimeFormatOptions = {}) =>
  formatDateWith(lang, iso, { day: "2-digit", month: "2-digit", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...opts });

export const formatTimeIn = (lang: Lang, iso: string, opts: Intl.DateTimeFormatOptions = {}) => formatDateWith(lang, iso, { hour: "2-digit", minute: "2-digit", hourCycle: "h23", ...opts });

// ---------------------------------------------------------------------------
// Georgian on thermal printers
// ---------------------------------------------------------------------------

/**
 * Thermal printers only have Latin code pages. Georgian text (product names, labels) is
 * printed in the official national romanisation (2002) so it stays readable instead of "???".
 */
const GEORGIAN_LATIN: Record<string, string> = {
  ა: "a", ბ: "b", გ: "g", დ: "d", ე: "e", ვ: "v", ზ: "z", თ: "t", ი: "i", კ: "k'", ლ: "l", მ: "m", ნ: "n", ო: "o", პ: "p'", ჟ: "zh",
  რ: "r", ს: "s", ტ: "t'", უ: "u", ფ: "p", ქ: "k", ღ: "gh", ყ: "q'", შ: "sh", ჩ: "ch", ც: "ts", ძ: "dz", წ: "ts'", ჭ: "ch'", ხ: "kh", ჯ: "j", ჰ: "h",
  ჱ: "e", ჲ: "y", ჳ: "w", ჴ: "q", ჵ: "o", ჶ: "f", ჷ: "e", ჸ: "'", ჹ: "u", ჺ: "'", "₾": "GEL",
};

export const hasGeorgian = (s: string) => /[Ⴀ-ჿᲐ-Ჿⴀ-⴯]/.test(s);

/** Georgian letters to Latin; the apostrophes of ejectives are dropped for a cleaner print. */
export function transliterateGeorgian(s: string): string {
  if (!hasGeorgian(s) && !s.includes("₾")) return s;
  let out = "";
  for (const ch of s) {
    // Mtavruli (capital) letters map to the same Mkhedruli letter
    const code = ch.codePointAt(0)!;
    const base = code >= 0x1c90 && code <= 0x1cbf ? String.fromCodePoint(code - 0x1c90 + 0x10d0) : ch;
    const latin = GEORGIAN_LATIN[base];
    out += latin === undefined ? ch : latin.replace("'", "");
  }
  return out;
}

// ---------------------------------------------------------------------------
// Document texts (receipts, tickets, invoices, guest messages)
// ---------------------------------------------------------------------------

export interface DocTexts {
  receipt: string;
  table: string;
  servedBy: string;
  discount: string;
  serviceCharge: string;
  total: string;
  tip: string;
  change: string;
  vat: string;
  vatColumns: string;
  customer: string;
  loyaltyPoints: string;
  phone: string;
  taxNumber: string;
  vatId: string;
  tseFailed: string;
  registerSerial: string;
  tseSerial: string;
  tseTransaction: string;
  tseCounter: string;
  tseStart: string;
  tseEnd: string;
  tseSignature: string;
  // titles
  trainingReceipt: string;
  refund: string;
  refundCancel: string;
  interimBill: string;
  giftReceipt: string;
  entertainmentReceipt: string;
  copy: string;
  // kitchen
  tableShort: string;
  rush: string;
  seatShort: string;
  voidTicket: string;
  course: string;
  // payment methods
  methods: Record<string, string>;
  thanks: string;
  // e-mails and SMS
  yourReceipt: string;
  receiptSms: string;
  reservationReminder: string;
  reservationSubject: string;
  scheduleGreeting: string;
  scheduleIntro: string;
  scheduleOutro: string;
  scheduleSubject: string;
  // invoice
  invoice: string;
  creditNote: string;
  invoiceDate: string;
  deliveryDate: string;
  yourReference: string;
  toInvoice: string;
  pos: string;
  description: string;
  quantity: string;
  unitNet: string;
  lineNet: string;
  sumNet: string;
  vatOn: string;
  grandTotal: string;
  alreadyPaid: string;
  openAmount: string;
  dueOn: string;
  printPdf: string;
  einvoiceNote: string;
  invoiceMail: string;
  includesDiscounts: string;
  includesServiceCharge: string;
  vatNotTaxable: string;
  vatExempt: string;
  vatUnknown: string;
}

export const DOC_TEXTS: Record<Lang, DocTexts> = {
  de: {
    receipt: "Beleg", table: "Tisch", servedBy: "Bedient von", discount: "Rabatt", serviceCharge: "Servicezuschlag", total: "SUMME",
    tip: "Trinkgeld", change: "Rückgeld", vat: "USt", vatColumns: "Netto      USt     Brutto", customer: "Kunde", loyaltyPoints: "Bonuspunkte",
    phone: "Tel.", taxNumber: "St.-Nr.", vatId: "USt-IdNr.", tseFailed: "TSE ausgefallen", registerSerial: "Kassen-Seriennr.", tseSerial: "TSE-Seriennr.",
    tseTransaction: "TSE-Transaktion", tseCounter: "TSE-Signaturzähler", tseStart: "TSE-Start", tseEnd: "TSE-Ende", tseSignature: "TSE-Signatur",
    trainingReceipt: "Trainingsbeleg - kein gültiger Beleg", refund: "Rückgabe", refundCancel: "Rückgabe / Storno", interimBill: "Zwischenrechnung - kein Kassenbeleg",
    giftReceipt: "Geschenkbeleg", entertainmentReceipt: "Bewirtungsbeleg", copy: "Kopie",
    tableShort: "Tisch", rush: "*** EILIG ***", seatShort: "P", voidTicket: "STORNO", course: "Gang",
    methods: { cash: "Bar", card: "Karte", card_external: "Karte", gift_card: "Gutschein", voucher: "Voucher", online: "Online", invoice: "Rechnung", loyalty: "Bonuspunkte", other: "Sonstige", house_account: "Rechnung (Kundenkonto)", mobile: "Mobile Payment" },
    thanks: "Vielen Dank für Ihren Besuch!",
    yourReceipt: "Ihr Beleg", receiptSms: "Ihr Beleg {number} über {amount}: {url}",
    reservationReminder: "Hallo {name}, wir freuen uns auf Ihren Besuch am {when} für {party} Personen im {location}. Falls Sie verhindert sind, sagen Sie bitte kurz ab.",
    reservationSubject: "Ihre Reservierung im {location}",
    scheduleGreeting: "Hallo {name},", scheduleIntro: "deine Schichten:", scheduleOutro: "Tausch oder Übernahme direkt in der Team-App.", scheduleSubject: "Dienstplan {location} ab {date}",
    invoice: "Rechnung", creditNote: "Gutschrift / Rechnungskorrektur", invoiceDate: "Rechnungsdatum", deliveryDate: "Leistungsdatum", yourReference: "Ihre Referenz",
    toInvoice: "zu Rechnung {number} vom {date}", pos: "Pos.", description: "Bezeichnung", quantity: "Menge", unitNet: "Einzelpreis netto", lineNet: "Gesamt netto",
    sumNet: "Summe netto", vatOn: "USt {rate} % auf {basis}", grandTotal: "Gesamtbetrag", alreadyPaid: "Bereits bezahlt", openAmount: "Offener Betrag",
    dueOn: "Fällig am {date}.", printPdf: "Drucken / PDF", einvoiceNote: "Diese Rechnung liegt zusätzlich als elektronische Rechnung (XRechnung, EN 16931) vor.",
    invoiceMail: "Guten Tag,\n\nanbei erhalten Sie unsere {kind} {number} über {amount} als elektronische Rechnung (XRechnung).\n\nMit freundlichen Grüßen\n{seller}",
    includesDiscounts: "Enthält Rabatte von {amount}", includesServiceCharge: "Enthält Servicepauschale von {amount}",
    vatNotTaxable: "nicht steuerbar", vatExempt: "steuerfrei", vatUnknown: "nicht ermittelbar",
  },
  en: {
    receipt: "Receipt", table: "Table", servedBy: "Served by", discount: "Discount", serviceCharge: "Service charge", total: "TOTAL",
    tip: "Tip", change: "Change", vat: "VAT", vatColumns: "Net        VAT     Gross", customer: "Customer", loyaltyPoints: "Loyalty points",
    phone: "Tel.", taxNumber: "Tax no.", vatId: "VAT ID", tseFailed: "TSE unavailable", registerSerial: "Register serial", tseSerial: "TSE serial",
    tseTransaction: "TSE transaction", tseCounter: "TSE signature counter", tseStart: "TSE start", tseEnd: "TSE end", tseSignature: "TSE signature",
    trainingReceipt: "Training receipt - not valid", refund: "Refund", refundCancel: "Refund / cancellation", interimBill: "Interim bill - not a receipt",
    giftReceipt: "Gift receipt", entertainmentReceipt: "Entertainment receipt", copy: "Copy",
    tableShort: "Table", rush: "*** RUSH ***", seatShort: "S", voidTicket: "VOID", course: "Course",
    methods: { cash: "Cash", card: "Card", card_external: "Card", gift_card: "Gift card", voucher: "Voucher", online: "Online", invoice: "Invoice", loyalty: "Loyalty points", other: "Other", house_account: "Invoice (customer account)", mobile: "Mobile payment" },
    thanks: "Thank you for your visit!",
    yourReceipt: "Your receipt", receiptSms: "Your receipt {number} for {amount}: {url}",
    reservationReminder: "Hello {name}, we look forward to your visit on {when} for {party} people at {location}. If you cannot make it, please let us know.",
    reservationSubject: "Your reservation at {location}",
    scheduleGreeting: "Hello {name},", scheduleIntro: "your shifts:", scheduleOutro: "Swap or take over shifts directly in the team app.", scheduleSubject: "Schedule {location} from {date}",
    invoice: "Invoice", creditNote: "Credit note / invoice correction", invoiceDate: "Invoice date", deliveryDate: "Delivery date", yourReference: "Your reference",
    toInvoice: "for invoice {number} of {date}", pos: "No.", description: "Description", quantity: "Qty", unitNet: "Unit price net", lineNet: "Total net",
    sumNet: "Total net", vatOn: "VAT {rate} % on {basis}", grandTotal: "Total amount", alreadyPaid: "Already paid", openAmount: "Amount due",
    dueOn: "Due on {date}.", printPdf: "Print / PDF", einvoiceNote: "This invoice is also available as an electronic invoice (XRechnung, EN 16931).",
    invoiceMail: "Hello,\n\nplease find attached our {kind} {number} for {amount} as an electronic invoice (XRechnung).\n\nKind regards\n{seller}",
    includesDiscounts: "Includes discounts of {amount}", includesServiceCharge: "Includes a service charge of {amount}",
    vatNotTaxable: "not taxable", vatExempt: "exempt", vatUnknown: "undetermined",
  },
  ka: {
    receipt: "ქვითარი", table: "მაგიდა", servedBy: "მოგემსახურათ", discount: "ფასდაკლება", serviceCharge: "მომსახურების საფასური", total: "სულ",
    tip: "ჩაის ფული", change: "ხურდა", vat: "დღგ", vatColumns: "ნეტო       დღგ      ბრუტო", customer: "მომხმარებელი", loyaltyPoints: "ბონუს ქულები",
    phone: "ტელ.", taxNumber: "საიდ. კოდი", vatId: "დღგ ნომერი", tseFailed: "TSE მიუწვდომელია", registerSerial: "სალაროს სერ. ნომერი", tseSerial: "TSE სერ. ნომერი",
    tseTransaction: "TSE ტრანზაქცია", tseCounter: "TSE ხელმოწერის მთვლელი", tseStart: "TSE დასაწყისი", tseEnd: "TSE დასასრული", tseSignature: "TSE ხელმოწერა",
    trainingReceipt: "სასწავლო ქვითარი - არ არის ძალაში", refund: "დაბრუნება", refundCancel: "დაბრუნება / გაუქმება", interimBill: "შუალედური ანგარიში - არ არის ქვითარი",
    giftReceipt: "სასაჩუქრე ქვითარი", entertainmentReceipt: "წარმომადგენლობითი ხარჯის ქვითარი", copy: "ასლი",
    tableShort: "მაგიდა", rush: "*** სასწრაფო ***", seatShort: "ად.", voidTicket: "გაუქმება", course: "რიგი",
    methods: { cash: "ნაღდი", card: "ბარათი", card_external: "ბარათი", gift_card: "სასაჩუქრე ბარათი", voucher: "ვაუჩერი", online: "ონლაინ", invoice: "ინვოისი", loyalty: "ბონუს ქულები", other: "სხვა", house_account: "ინვოისი (კლიენტის ანგარიში)", mobile: "მობილური გადახდა" },
    thanks: "გმადლობთ სტუმრობისთვის!",
    yourReceipt: "თქვენი ქვითარი", receiptSms: "თქვენი ქვითარი {number}, თანხა {amount}: {url}",
    reservationReminder: "გამარჯობა {name}, გელოდებით {when}, {party} სტუმარი, {location}. თუ ვერ მოდიხართ, გთხოვთ, შეგვატყობინოთ.",
    reservationSubject: "თქვენი ჯავშანი: {location}",
    scheduleGreeting: "გამარჯობა {name},", scheduleIntro: "შენი ცვლები:", scheduleOutro: "ცვლის გაცვლა ან აღება პირდაპირ გუნდის აპლიკაციაში.", scheduleSubject: "სამუშაო გრაფიკი: {location}, {date}-დან",
    invoice: "ინვოისი", creditNote: "კრედიტ-ნოტა / ინვოისის შესწორება", invoiceDate: "ინვოისის თარიღი", deliveryDate: "მიწოდების თარიღი", yourReference: "თქვენი მითითება",
    toInvoice: "ინვოისზე {number}, {date}", pos: "№", description: "დასახელება", quantity: "რაოდ.", unitNet: "ერთეულის ფასი (ნეტო)", lineNet: "სულ (ნეტო)",
    sumNet: "სულ ნეტო", vatOn: "დღგ {rate} % თანხაზე {basis}", grandTotal: "სულ გადასახდელი", alreadyPaid: "უკვე გადახდილია", openAmount: "გადასახდელი ნაშთი",
    dueOn: "გადახდის ვადა: {date}.", printPdf: "ბეჭდვა / PDF", einvoiceNote: "ეს ინვოისი ასევე ხელმისაწვდომია ელექტრონული ინვოისის სახით (XRechnung, EN 16931).",
    invoiceMail: "გამარჯობა,\n\nგიგზავნით {kind} {number}, თანხა {amount}, ელექტრონული ინვოისის სახით (XRechnung).\n\nპატივისცემით,\n{seller}",
    includesDiscounts: "მოიცავს ფასდაკლებას {amount}", includesServiceCharge: "მოიცავს მომსახურების საფასურს {amount}",
    vatNotTaxable: "არ იბეგრება", vatExempt: "გათავისუფლებული", vatUnknown: "განუსაზღვრელი",
  },
};

/** Document texts for a language (German if the language is unknown). */
export const docTexts = (lang: string | null | undefined): DocTexts => DOC_TEXTS[isLang(lang) ? lang : "de"];

/** Fills {placeholders}. */
export const fillText = (text: string, vars: Record<string, string | number>) => text.replace(/\{(\w+)\}/g, (m, k: string) => (vars[k] == null ? m : String(vars[k])));
