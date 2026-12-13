/**
 * DSFinV-K export (Digitale Schnittstelle der Finanzverwaltung für Kassensysteme), version 2.x.
 *
 * Produces the CSV files of the three modules (master data, single records, cash point
 * closing) plus index.xml as required for a tax audit (Kassen-Nachschau / Außenprüfung).
 * Format rules: UTF-8, column separator ";", text in double quotes, decimal separator ",",
 * timestamps as ISO 8601 with offset.
 */
import { Cents, sum } from "../money.js";
import { netFromGross, VAT_LABELS, VAT_RATES, VatId } from "../tax.js";

export type GvTyp =
  | "Umsatz"
  | "Pfand"
  | "PfandRueckzahlung"
  | "Rabatt"
  | "Aufschlag"
  | "TrinkgeldAG"
  | "TrinkgeldAN"
  | "EinzweckgutscheinKauf"
  | "EinzweckgutscheinEinloesung"
  | "MehrzweckgutscheinKauf"
  | "MehrzweckgutscheinEinloesung"
  | "Forderungsentstehung"
  | "Forderungsaufloesung"
  | "Anzahlungseinstellung"
  | "Anzahlungsaufloesung"
  | "Anfangsbestand"
  | "Privatentnahme"
  | "Privateinlage"
  | "Geldtransit"
  | "Lohnzahlung"
  | "Einzahlung"
  | "Auszahlung"
  | "DifferenzSollIst";

export type BonTyp = "Beleg" | "AVTransfer" | "AVBestellung" | "AVTraining" | "AVBelegstorno" | "AVBelegabbruch" | "AVSachbezug" | "AVSonstige" | "AVRechnung";

export type ZahlartTyp = "Bar" | "Unbar" | "ECKarte" | "Kreditkarte" | "ElZahlungsdienstleister" | "GuthabenKarte" | "Keine";

export interface DsfinvkLine {
  lineNo: number;
  text: string;
  gvTyp: GvTyp;
  inHouse: boolean;
  voided: boolean;
  articleNo?: string;
  gtin?: string;
  groupId?: string;
  groupName?: string;
  quantity: number;
  unit?: string;
  unitPriceGross: Cents;
  gross: Cents;
  vatId: VatId;
  voucherNo?: string;
  /** Base price and discount, for itemamounts.csv */
  basePriceGross?: Cents;
  discountGross?: Cents;
  subItems?: { name: string; quantity: number; vatId: VatId; priceGross: Cents; articleNo?: string }[];
}

export interface DsfinvkTransaction {
  bonId: string;
  bonNr: number;
  bonTyp: BonTyp;
  bonName?: string;
  terminalId: string;
  storno: boolean;
  start: string;
  end: string;
  operatorId: string;
  operatorName: string;
  gross: Cents;
  allocationGroup?: string; // e.g. table / room
  customer?: { id?: string; name?: string; type?: string; street?: string; zip?: string; city?: string; country?: string; vatId?: string };
  note?: string;
  lines: DsfinvkLine[];
  payments: { type: ZahlartTyp; name?: string; currency: string; amount: Cents }[];
  references?: { lineNo?: number; type: "Transaktion" | "ExterneRechnung" | "ExterneLieferung" | "ExterneSonstige"; name?: string; date?: string; cashRegisterId?: string; zNr?: number; bonId?: string }[];
  tse: {
    tseId: number;
    transactionNumber: number;
    start: string;
    end: string;
    processType: string;
    signatureCounter: number;
    signature: string;
    error?: string;
    processData: string;
  };
}

export interface DsfinvkClosing {
  cashRegisterId: string;
  createdAt: string; // Z_ERSTELLUNG
  zNr: number;
  businessDay: string; // YYYY-MM-DD
  firstBonId: string;
  lastBonId: string;
  company: { name: string; street: string; zip: string; city: string; country: string; taxNumber: string; vatId: string };
  location: { name: string; street: string; zip: string; city: string; country: string; vatId: string };
  cashRegister: { brand: string; model: string; serial: string; swBrand: string; swVersion: string; currency: string };
  terminals: { id: string; brand: string; model: string; serial: string; swBrand: string; swVersion: string }[];
  tse: { id: number; serial: string; signatureAlgorithm: string; timeFormat: string; publicKey: string; certificate?: string }[];
  transactions: DsfinvkTransaction[];
  /** Cash movements without receipt lines (opening float, deposits, withdrawals...) */
  cashMovements?: { gvTyp: GvTyp; amount: Cents; vatId: VatId }[];
  /** Counted cash per currency at closing */
  cashCounted?: { currency: string; amount: Cents }[];
}

// ---------------------------------------------------------------------------
// CSV helpers
// ---------------------------------------------------------------------------

type ColType = { kind: "text"; max: number } | { kind: "num"; accuracy: number } | { kind: "date" };
const T = (max: number): ColType => ({ kind: "text", max });
const N = (accuracy = 0): ColType => ({ kind: "num", accuracy });
const D: ColType = { kind: "date" };

const KEY: [string, ColType][] = [
  ["Z_KASSE_ID", T(50)],
  ["Z_ERSTELLUNG", D],
  ["Z_NR", N()],
];

export const TABLES: Record<string, { file: string; description: string; columns: [string, ColType][] }> = {
  // Master data module
  cashpointclosing: {
    file: "cashpointclosing.csv",
    description: "Stamm_Abschluss",
    columns: [...KEY, ["Z_BUCHUNGSTAG", D], ["TAXONOMIE_VERSION", T(10)], ["Z_START_ID", T(40)], ["Z_ENDE_ID", T(40)], ["NAME", T(60)], ["STRASSE", T(60)], ["PLZ", T(10)], ["ORT", T(62)], ["LAND", T(3)], ["STNR", T(20)], ["USTID", T(15)], ["Z_SE_ZAHLUNGEN", N(2)], ["Z_SE_BARZAHLUNGEN", N(2)]],
  },
  location: {
    file: "location.csv",
    description: "Stamm_Orte",
    columns: [...KEY, ["LOC_NAME", T(60)], ["LOC_STRASSE", T(60)], ["LOC_PLZ", T(10)], ["LOC_ORT", T(62)], ["LOC_LAND", T(3)], ["LOC_USTID", T(15)]],
  },
  cashregister: {
    file: "cashregister.csv",
    description: "Stamm_Kassen",
    columns: [...KEY, ["KASSE_BRAND", T(50)], ["KASSE_MODELL", T(50)], ["KASSE_SERIENNR", T(70)], ["KASSE_SW_BRAND", T(50)], ["KASSE_SW_VERSION", T(50)], ["KASSE_BASISWAEH_CODE", T(3)], ["KEINE_UST_ZUORDNUNG", T(1)]],
  },
  slaves: {
    file: "slaves.csv",
    description: "Stamm_Terminals",
    columns: [...KEY, ["TERMINAL_ID", T(50)], ["TERMINAL_BRAND", T(50)], ["TERMINAL_MODELL", T(50)], ["TERMINAL_SERIENNR", T(70)], ["TERMINAL_SW_BRAND", T(50)], ["TERMINAL_SW_VERSION", T(50)]],
  },
  pa: {
    file: "pa.csv",
    description: "Stamm_Agenturen",
    columns: [...KEY, ["AGENTUR_ID", N()], ["AGENTUR_NAME", T(60)], ["AGENTUR_STRASSE", T(60)], ["AGENTUR_PLZ", T(10)], ["AGENTUR_ORT", T(62)], ["AGENTUR_LAND", T(3)], ["AGENTUR_STNR", T(20)], ["AGENTUR_USTID", T(15)]],
  },
  vat: {
    file: "vat.csv",
    description: "Stamm_USt",
    columns: [...KEY, ["UST_SCHLUESSEL", N()], ["UST_SATZ", N(2)], ["UST_BESCHR", T(55)]],
  },
  tse: {
    file: "tse.csv",
    description: "Stamm_TSE",
    columns: [...KEY, ["TSE_ID", N()], ["TSE_SERIAL", T(68)], ["TSE_SIG_ALGO", T(21)], ["TSE_ZEITFORMAT", T(31)], ["TSE_PD_ENCODING", T(5)], ["TSE_PUBLIC_KEY", T(512)], ["TSE_ZERTIFIKAT_I", T(1000)], ["TSE_ZERTIFIKAT_II", T(1000)]],
  },
  // Single record module
  transactions: {
    file: "transactions.csv",
    description: "Bonkopf",
    columns: [...KEY, ["BON_ID", T(40)], ["BON_NR", N()], ["BON_TYP", T(30)], ["BON_NAME", T(60)], ["TERMINAL_ID", T(50)], ["BON_STORNO", T(1)], ["BON_START", D], ["BON_ENDE", D], ["BEDIENER_ID", T(50)], ["BEDIENER_NAME", T(50)], ["UMS_BRUTTO", N(2)], ["KUNDE_NAME", T(50)], ["KUNDE_ID", T(50)], ["KUNDE_TYP", T(50)], ["KUNDE_STRASSE", T(60)], ["KUNDE_PLZ", T(10)], ["KUNDE_ORT", T(62)], ["KUNDE_LAND", T(3)], ["KUNDE_USTID", T(15)], ["BON_NOTIZ", T(255)]],
  },
  transactions_vat: {
    file: "transactions_vat.csv",
    description: "Bonkopf_USt",
    columns: [...KEY, ["BON_ID", T(40)], ["UST_SCHLUESSEL", N()], ["BON_BRUTTO", N(5)], ["BON_NETTO", N(5)], ["BON_UST", N(5)]],
  },
  allocation_groups: {
    file: "allocation_groups.csv",
    description: "Bonkopf_AbrKreis",
    columns: [...KEY, ["BON_ID", T(40)], ["ABRECHNUNGSKREIS", T(50)]],
  },
  datapayment: {
    file: "datapayment.csv",
    description: "Bonkopf_Zahlarten",
    columns: [...KEY, ["BON_ID", T(40)], ["ZAHLART_TYP", T(25)], ["ZAHLART_NAME", T(60)], ["ZAHLWAEH_CODE", T(3)], ["ZAHLWAEH_BETRAG", N(2)], ["BASISWAEH_BETRAG", N(2)]],
  },
  references: {
    file: "references.csv",
    description: "Bon_Referenzen",
    columns: [...KEY, ["BON_ID", T(40)], ["POS_ZEILE", T(50)], ["REF_TYP", T(20)], ["REF_NAME", T(40)], ["REF_DATUM", D], ["REF_KASSE_ID", T(50)], ["REF_Z_NR", N()], ["REF_BON_ID", T(40)]],
  },
  transactions_tse: {
    file: "transactions_tse.csv",
    description: "TSE_Transaktionen",
    columns: [...KEY, ["BON_ID", T(40)], ["TSE_ID", N()], ["TSE_TANR", N()], ["TSE_TA_START", D], ["TSE_TA_ENDE", D], ["TSE_TA_VORGANGSART", T(30)], ["TSE_TA_SIGZ", N()], ["TSE_TA_SIG", T(512)], ["TSE_TA_FEHLER", T(200)], ["TSE_VORGANGSDATEN", T(100000)]],
  },
  lines: {
    file: "lines.csv",
    description: "Bonpos",
    columns: [...KEY, ["BON_ID", T(40)], ["POS_ZEILE", T(50)], ["GUTSCHEIN_NR", T(50)], ["ARTIKELTEXT", T(255)], ["POS_TERMINAL_ID", T(50)], ["GV_TYP", T(30)], ["GV_NAME", T(40)], ["INHAUS", T(1)], ["P_STORNO", T(1)], ["AGENTUR_ID", N()], ["ART_NR", T(50)], ["GTIN", T(50)], ["WARENGR_ID", T(40)], ["WARENGR", T(50)], ["MENGE", N(3)], ["FAKTOR", N(3)], ["EINHEIT", T(50)], ["STK_BR", N(5)]],
  },
  lines_vat: {
    file: "lines_vat.csv",
    description: "Bonpos_USt",
    columns: [...KEY, ["BON_ID", T(40)], ["POS_ZEILE", T(50)], ["UST_SCHLUESSEL", N()], ["POS_BRUTTO", N(5)], ["POS_NETTO", N(5)], ["POS_UST", N(5)]],
  },
  itemamounts: {
    file: "itemamounts.csv",
    description: "Bonpos_Preisfindung",
    columns: [...KEY, ["BON_ID", T(40)], ["POS_ZEILE", T(50)], ["TYP", T(20)], ["UST_SCHLUESSEL", N()], ["PF_BRUTTO", N(5)], ["PF_NETTO", N(5)], ["PF_UST", N(5)]],
  },
  subitems: {
    file: "subitems.csv",
    description: "Bonpos_Zusatzinfo",
    columns: [...KEY, ["BON_ID", T(40)], ["POS_ZEILE", T(50)], ["ZI_ART_NR", T(50)], ["ZI_GTIN", T(50)], ["ZI_NAME", T(60)], ["ZI_WARENGR_ID", T(40)], ["ZI_WARENGR", T(50)], ["ZI_MENGE", N(3)], ["ZI_FAKTOR", N(3)], ["ZI_EINHEIT", T(50)], ["ZI_UST_SCHLUESSEL", N()], ["ZI_BASISPREIS_BRUTTO", N(5)], ["ZI_BASISPREIS_NETTO", N(5)], ["ZI_BASISPREIS_UST", N(5)]],
  },
  // Cash point closing module
  businesscases: {
    file: "businesscases.csv",
    description: "Z_GV_Typ",
    columns: [...KEY, ["GV_TYP", T(30)], ["GV_NAME", T(40)], ["AGENTUR_ID", N()], ["UST_SCHLUESSEL", N()], ["Z_UMS_BRUTTO", N(5)], ["Z_UMS_NETTO", N(5)], ["Z_UST", N(5)]],
  },
  payment: {
    file: "payment.csv",
    description: "Z_Zahlart",
    columns: [...KEY, ["ZAHLART_TYP", T(25)], ["ZAHLART_NAME", T(60)], ["Z_ZAHLART_BETRAG", N(2)]],
  },
  cash_per_currency: {
    file: "cash_per_currency.csv",
    description: "Z_Waehrungen",
    columns: [...KEY, ["ZAHLART_WAEH", T(3)], ["ZAHLART_BETRAG_WAEH", N(2)]],
  },
};

type Cell = string | number | boolean | null | undefined;

function formatCell(value: Cell, type: ColType): string {
  if (value === null || value === undefined || value === "") return type.kind === "text" ? '""' : "";
  if (type.kind === "num") {
    const n = typeof value === "number" ? value : Number(value);
    return n.toFixed(type.accuracy).replace(".", ",");
  }
  if (type.kind === "date") return String(value);
  const s = typeof value === "boolean" ? (value ? "1" : "0") : String(value);
  return `"${s.slice(0, type.max).replace(/"/g, '""')}"`;
}

function toCsv(table: keyof typeof TABLES, rows: Record<string, Cell>[]): string {
  const { columns } = TABLES[table];
  const header = columns.map(([c]) => c).join(";");
  const body = rows.map((r) => columns.map(([c, t]) => formatCell(r[c], t)).join(";"));
  return [header, ...body].join("\r\n") + "\r\n";
}

const euro = (c: Cents) => c / 100;

/** Splits a gross amount into net/tax for a VAT id. */
function nt(gross: Cents, vatId: VatId) {
  const net = netFromGross(gross, VAT_RATES[vatId]);
  return { gross: euro(gross), net: euro(net), tax: euro(gross - net) };
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export interface DsfinvkExport {
  files: Record<string, string>;
}

export function buildDsfinvkExport(closings: DsfinvkClosing[]): DsfinvkExport {
  const rows: Record<keyof typeof TABLES, Record<string, Cell>[]> = Object.fromEntries(
    Object.keys(TABLES).map((k) => [k, []]),
  ) as never;

  for (const z of closings) {
    const key = { Z_KASSE_ID: z.cashRegisterId, Z_ERSTELLUNG: z.createdAt, Z_NR: z.zNr };
    const allPayments = z.transactions.filter((t) => t.bonTyp === "Beleg").flatMap((t) => t.payments);
    const cashTotal = sum(allPayments.filter((p) => p.type === "Bar").map((p) => p.amount));
    const totalPayments = sum(allPayments.map((p) => p.amount));

    rows.cashpointclosing.push({
      ...key,
      Z_BUCHUNGSTAG: z.businessDay,
      TAXONOMIE_VERSION: "2.3",
      Z_START_ID: z.firstBonId,
      Z_ENDE_ID: z.lastBonId,
      NAME: z.company.name,
      STRASSE: z.company.street,
      PLZ: z.company.zip,
      ORT: z.company.city,
      LAND: z.company.country,
      STNR: z.company.taxNumber,
      USTID: z.company.vatId,
      Z_SE_ZAHLUNGEN: euro(totalPayments),
      Z_SE_BARZAHLUNGEN: euro(cashTotal),
    });
    rows.location.push({ ...key, LOC_NAME: z.location.name, LOC_STRASSE: z.location.street, LOC_PLZ: z.location.zip, LOC_ORT: z.location.city, LOC_LAND: z.location.country, LOC_USTID: z.location.vatId });
    rows.cashregister.push({ ...key, KASSE_BRAND: z.cashRegister.brand, KASSE_MODELL: z.cashRegister.model, KASSE_SERIENNR: z.cashRegister.serial, KASSE_SW_BRAND: z.cashRegister.swBrand, KASSE_SW_VERSION: z.cashRegister.swVersion, KASSE_BASISWAEH_CODE: z.cashRegister.currency, KEINE_UST_ZUORDNUNG: "" });
    for (const t of z.terminals) rows.slaves.push({ ...key, TERMINAL_ID: t.id, TERMINAL_BRAND: t.brand, TERMINAL_MODELL: t.model, TERMINAL_SERIENNR: t.serial, TERMINAL_SW_BRAND: t.swBrand, TERMINAL_SW_VERSION: t.swVersion });
    for (const id of [1, 2, 3, 4, 5, 6, 7] as VatId[]) rows.vat.push({ ...key, UST_SCHLUESSEL: id, UST_SATZ: VAT_RATES[id], UST_BESCHR: VAT_LABELS[id] });
    for (const t of z.tse) rows.tse.push({ ...key, TSE_ID: t.id, TSE_SERIAL: t.serial, TSE_SIG_ALGO: t.signatureAlgorithm, TSE_ZEITFORMAT: t.timeFormat, TSE_PD_ENCODING: "UTF-8", TSE_PUBLIC_KEY: t.publicKey, TSE_ZERTIFIKAT_I: (t.certificate ?? "").slice(0, 1000), TSE_ZERTIFIKAT_II: (t.certificate ?? "").slice(1000, 2000) });

    // Business case totals for the Z report
    const gv = new Map<string, { gvTyp: GvTyp; vatId: VatId; gross: Cents }>();
    const addGv = (gvTyp: GvTyp, vatId: VatId, gross: Cents) => {
      const k = `${gvTyp}|${vatId}`;
      const e = gv.get(k) ?? { gvTyp, vatId, gross: 0 };
      e.gross += gross;
      gv.set(k, e);
    };

    for (const t of z.transactions) {
      const bk = { ...key, BON_ID: t.bonId };
      rows.transactions.push({
        ...bk,
        BON_NR: t.bonNr,
        BON_TYP: t.bonTyp,
        BON_NAME: t.bonName,
        TERMINAL_ID: t.terminalId,
        BON_STORNO: t.storno ? "1" : "0",
        BON_START: t.start,
        BON_ENDE: t.end,
        BEDIENER_ID: t.operatorId,
        BEDIENER_NAME: t.operatorName,
        UMS_BRUTTO: euro(t.gross),
        KUNDE_NAME: t.customer?.name,
        KUNDE_ID: t.customer?.id,
        KUNDE_TYP: t.customer?.type,
        KUNDE_STRASSE: t.customer?.street,
        KUNDE_PLZ: t.customer?.zip,
        KUNDE_ORT: t.customer?.city,
        KUNDE_LAND: t.customer?.country,
        KUNDE_USTID: t.customer?.vatId,
        BON_NOTIZ: t.note,
      });
      const byVat = new Map<VatId, Cents>();
      for (const l of t.lines) byVat.set(l.vatId, (byVat.get(l.vatId) ?? 0) + l.gross);
      for (const [vatId, gross] of byVat) {
        const v = nt(gross, vatId);
        rows.transactions_vat.push({ ...bk, UST_SCHLUESSEL: vatId, BON_BRUTTO: v.gross, BON_NETTO: v.net, BON_UST: v.tax });
      }
      if (t.allocationGroup) rows.allocation_groups.push({ ...bk, ABRECHNUNGSKREIS: t.allocationGroup });
      for (const p of t.payments) rows.datapayment.push({ ...bk, ZAHLART_TYP: p.type, ZAHLART_NAME: p.name, ZAHLWAEH_CODE: p.currency, ZAHLWAEH_BETRAG: euro(p.amount), BASISWAEH_BETRAG: p.currency === z.cashRegister.currency ? "" : euro(p.amount) });
      for (const r of t.references ?? []) rows.references.push({ ...bk, POS_ZEILE: r.lineNo ?? "", REF_TYP: r.type, REF_NAME: r.name, REF_DATUM: r.date, REF_KASSE_ID: r.cashRegisterId, REF_Z_NR: r.zNr, REF_BON_ID: r.bonId });
      rows.transactions_tse.push({ ...bk, TSE_ID: t.tse.tseId, TSE_TANR: t.tse.transactionNumber, TSE_TA_START: t.tse.start, TSE_TA_ENDE: t.tse.end, TSE_TA_VORGANGSART: t.tse.processType, TSE_TA_SIGZ: t.tse.signatureCounter, TSE_TA_SIG: t.tse.signature, TSE_TA_FEHLER: t.tse.error, TSE_VORGANGSDATEN: t.tse.processData });

      for (const l of t.lines) {
        rows.lines.push({
          ...bk,
          POS_ZEILE: l.lineNo,
          GUTSCHEIN_NR: l.voucherNo,
          ARTIKELTEXT: l.text,
          POS_TERMINAL_ID: t.terminalId,
          GV_TYP: l.gvTyp,
          GV_NAME: "",
          INHAUS: l.inHouse ? "1" : "0",
          P_STORNO: l.voided ? "1" : "0",
          AGENTUR_ID: 0,
          ART_NR: l.articleNo,
          GTIN: l.gtin,
          WARENGR_ID: l.groupId,
          WARENGR: l.groupName,
          MENGE: l.quantity,
          FAKTOR: 1,
          EINHEIT: l.unit ?? "Stück",
          STK_BR: euro(l.unitPriceGross),
        });
        const v = nt(l.gross, l.vatId);
        rows.lines_vat.push({ ...bk, POS_ZEILE: l.lineNo, UST_SCHLUESSEL: l.vatId, POS_BRUTTO: v.gross, POS_NETTO: v.net, POS_UST: v.tax });
        if (l.basePriceGross != null) {
          const b = nt(l.basePriceGross, l.vatId);
          rows.itemamounts.push({ ...bk, POS_ZEILE: l.lineNo, TYP: "base_amount", UST_SCHLUESSEL: l.vatId, PF_BRUTTO: b.gross, PF_NETTO: b.net, PF_UST: b.tax });
        }
        if (l.discountGross) {
          const d = nt(-l.discountGross, l.vatId);
          rows.itemamounts.push({ ...bk, POS_ZEILE: l.lineNo, TYP: "discount", UST_SCHLUESSEL: l.vatId, PF_BRUTTO: d.gross, PF_NETTO: d.net, PF_UST: d.tax });
        }
        for (const s of l.subItems ?? []) {
          const b = nt(s.priceGross, s.vatId);
          rows.subitems.push({ ...bk, POS_ZEILE: l.lineNo, ZI_ART_NR: s.articleNo, ZI_GTIN: "", ZI_NAME: s.name, ZI_WARENGR_ID: "", ZI_WARENGR: "", ZI_MENGE: s.quantity, ZI_FAKTOR: 1, ZI_EINHEIT: "Stück", ZI_UST_SCHLUESSEL: s.vatId, ZI_BASISPREIS_BRUTTO: b.gross, ZI_BASISPREIS_NETTO: b.net, ZI_BASISPREIS_UST: b.tax });
        }
        if (t.bonTyp === "Beleg") addGv(l.gvTyp, l.vatId, l.gross);
      }
    }
    for (const m of z.cashMovements ?? []) addGv(m.gvTyp, m.vatId, m.amount);
    for (const e of [...gv.values()].sort((a, b) => a.gvTyp.localeCompare(b.gvTyp) || a.vatId - b.vatId)) {
      const v = nt(e.gross, e.vatId);
      rows.businesscases.push({ ...key, GV_TYP: e.gvTyp, GV_NAME: "", AGENTUR_ID: 0, UST_SCHLUESSEL: e.vatId, Z_UMS_BRUTTO: v.gross, Z_UMS_NETTO: v.net, Z_UST: v.tax });
    }
    const byPay = new Map<string, { type: ZahlartTyp; name: string; amount: Cents }>();
    for (const p of allPayments) {
      const k = `${p.type}|${p.name ?? ""}`;
      const e = byPay.get(k) ?? { type: p.type, name: p.name ?? "", amount: 0 };
      e.amount += p.amount;
      byPay.set(k, e);
    }
    for (const p of byPay.values()) rows.payment.push({ ...key, ZAHLART_TYP: p.type, ZAHLART_NAME: p.name, Z_ZAHLART_BETRAG: euro(p.amount) });
    const counted = z.cashCounted ?? [{ currency: z.cashRegister.currency, amount: cashTotal }];
    for (const c of counted) rows.cash_per_currency.push({ ...key, ZAHLART_WAEH: c.currency, ZAHLART_BETRAG_WAEH: euro(c.amount) });
  }

  const files: Record<string, string> = {};
  for (const [name, def] of Object.entries(TABLES)) files[def.file] = toCsv(name as keyof typeof TABLES, rows[name as keyof typeof TABLES]);
  files["index.xml"] = buildIndexXml();
  files["gdpdu-01-09-2004.dtd"] = GDPDU_DTD_NOTE;
  return { files };
}

function buildIndexXml(): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
  const tables = Object.values(TABLES)
    .map((t) => {
      const cols = t.columns
        .map(([name, type], i) => {
          const tag = i < 3 ? "VariablePrimaryKey" : "VariableColumn";
          const typeXml =
            type.kind === "text"
              ? `<AlphaNumeric/><MaxLength>${type.max}</MaxLength>`
              : type.kind === "num"
                ? `<Numeric>${type.accuracy ? `<Accuracy>${type.accuracy}</Accuracy>` : ""}</Numeric>`
                : `<Date><Format>YYYY-MM-DD"T"hh:mm:ss</Format></Date>`;
          return `        <${tag}><Name>${name}</Name>${typeXml}</${tag}>`;
        })
        .join("\n");
      return `    <Table>
      <URL>${t.file}</URL>
      <Name>${esc(t.description)}</Name>
      <Description>${esc(t.description)}</Description>
      <Validity><Range><From>01.01.2020</From></Range></Validity>
      <DecimalSymbol>,</DecimalSymbol>
      <DigitGroupingSymbol>.</DigitGroupingSymbol>
      <VariableLength>
        <ColumnDelimiter>;</ColumnDelimiter>
        <RecordDelimiter>&#13;&#10;</RecordDelimiter>
        <TextEncapsulator>"</TextEncapsulator>
${cols}
      </VariableLength>
    </Table>`;
    })
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE DataSet SYSTEM "gdpdu-01-09-2004.dtd">
<DataSet>
  <Version>1.0</Version>
  <DataSupplier>
    <Name>Payrio</Name>
    <Location>DE</Location>
    <Comment>DSFinV-K 2.3 export</Comment>
  </DataSupplier>
  <Media>
    <Name>DSFinV-K</Name>
${tables}
  </Media>
</DataSet>
`;
}

/** The official GDPdU DTD is published by the tax administration and must be bundled as-is. */
const GDPDU_DTD_NOTE = `<!-- Place the official gdpdu-01-09-2004.dtd (Bundesministerium der Finanzen) here before handing the export to an auditor. -->\n`;
