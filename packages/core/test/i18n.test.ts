import { describe, expect, it } from "bun:test";
import {
  docTexts, DOC_TEXTS, formatMoneyIn, kitchenTicketToEscPos, LANGUAGES, languageForCountry, pickLang, profileFor, PROFILE_IDS, receiptToEscPos,
  renderReceiptText, ReceiptData, setCurrency, startPath, transliterateGeorgian, WORKSPACES, workspaceFor, PERMISSIONS, DEFAULT_ROLES,
} from "../src/index.js";

const receipt = (lang?: "de" | "en" | "ka"): ReceiptData => ({
  lang,
  header: { name: "Payrio Bistro", address: ["Torstraße 1", "10119 Berlin"] },
  receiptNumber: "42",
  operator: "Nino",
  table: "5",
  startedAt: "2026-12-14T11:00:00Z",
  finishedAt: "2026-12-14T11:30:00Z",
  lines: [{ quantity: 2, name: "ხაჭაპური", total: 2400, vatId: 1 }],
  total: 2400,
  taxes: [{ vatId: 1, gross: 2400, net: 2017, tax: 383 }],
  payments: [{ method: "Bar", amount: 2400 }],
});

describe("languages and locales", () => {
  it("picks the first supported language", () => {
    expect(pickLang(["ka-GE,ka;q=0.9,en;q=0.8"])).toBe("ka");
    expect(pickLang([null, "fr-FR,en-US;q=0.5"])).toBe("en");
    expect(pickLang(["fr"], "de")).toBe("de");
    expect(languageForCountry("GE")).toBe("ka");
    expect(languageForCountry("DEU")).toBe("de");
  });

  it("formats GEL and EUR per language", () => {
    const plain = (s: string) => s.replace(/\s/g, " ");
    expect(plain(formatMoneyIn("ka", 1250, "GEL"))).toBe("12,50 ₾");
    expect(plain(formatMoneyIn("de", 1250, "EUR"))).toBe("12,50 €");
    expect(formatMoneyIn("en", 1250, "EUR")).toBe("€12.50");
  });

  it("has every document text in every language", () => {
    const keys = Object.keys(DOC_TEXTS.de).sort();
    for (const l of LANGUAGES) expect(Object.keys(DOC_TEXTS[l]).sort()).toEqual(keys);
    expect(docTexts("xx").receipt).toBe("Beleg");
  });

  it("transliterates Georgian for thermal printers", () => {
    expect(transliterateGeorgian("ხაჭაპური")).toBe("khachapuri");
    expect(transliterateGeorgian("მწვადი 12 ₾")).toBe("mtsvadi 12 GEL");
    expect(transliterateGeorgian("Cola")).toBe("Cola");
  });
});

describe("localized receipts", () => {
  it("renders German by default and English or Georgian on request", () => {
    expect(renderReceiptText(receipt())).toContain("Bedient von: Nino");
    const en = renderReceiptText(receipt("en"));
    expect(en).toContain("Served by: Nino");
    expect(en).toContain("Table: 5");
    const ka = renderReceiptText(receipt("ka"));
    expect(ka).toContain("მოგემსახურათ: Nino");
    expect(ka).toContain("მაგიდა: 5");
  });

  it("prints Georgian receipts readable on ESC/POS printers (no ? for letters or spaces)", () => {
    setCurrency("GEL");
    try {
      const text = new TextDecoder("latin1").decode(receiptToEscPos(receipt("ka")));
      expect(text).toContain("khachapuri");
      expect(text).toContain("magida: 5");
      expect(text).not.toMatch(/[a-z]\?[a-z]/);
      expect(text).toContain("24,00 GEL");
    } finally {
      setCurrency("EUR");
    }
    const ticket = new TextDecoder("latin1").decode(kitchenTicketToEscPos({ station: "Küche", orderNumber: "7", table: "3", server: "Nino", createdAt: "2026-12-14T11:00:00Z", items: [{ quantity: 1, name: "ხინკალი", seat: 2 }], rush: true, lang: "ka" }));
    expect(ticket).toContain("khinkali");
    expect(ticket).toContain("magida 3");
  });
});

describe("role workspaces", () => {
  it("defines a workspace for every default role", () => {
    for (const r of Object.values(DEFAULT_ROLES)) expect(PROFILE_IDS).toContain(r.profile as never);
    expect(PERMISSIONS).toContain("accounting.export");
  });

  it("derives the profile from role setting, default id or permissions", () => {
    expect(profileFor({ id: "role_custom", profile: "bartender" }, [])).toBe("bartender");
    expect(profileFor({ id: "role_kitchen" }, ["kitchen.view"])).toBe("kitchen");
    expect(profileFor({ id: "x" }, ["pos.sell", "reservations.manage"])).toBe("server");
    expect(profileFor({ id: "x" }, ["pos.sell", "pos.cash_management"])).toBe("cashier");
    expect(profileFor({ id: "x" }, ["inventory.manage", "purchasing.manage"])).toBe("stock");
    expect(profileFor({ id: "x" }, ["reports.view", "accounting.export"])).toBe("accountant");
    expect(profileFor(null, [...PERMISSIONS])).toBe("owner");
  });

  it("only shows links the employee may open, with at most 4 phone tabs", () => {
    for (const w of Object.values(WORKSPACES)) expect(w.tabs.length).toBeLessThanOrEqual(4);
    const kitchen = workspaceFor("kitchen", DEFAULT_ROLES.kitchen.permissions);
    expect(kitchen.tiles.map((t) => t.to)).toContain("/kds");
    const accountant = workspaceFor("accountant", DEFAULT_ROLES.accountant.permissions);
    expect(accountant.tiles.map((t) => t.to)).toEqual(expect.arrayContaining(["/admin/accounting", "/admin/invoices", "/admin/payroll"]));
    const waiterWithoutReservations = workspaceFor("server", ["pos.sell"]);
    expect(waiterWithoutReservations.tiles.map((t) => t.to)).not.toContain("/reservations");
  });

  it("starts shared devices at the POS or KDS and personal devices by role", () => {
    const can = (perms: string[]) => (p: string) => perms.includes(p);
    expect(startPath(WORKSPACES.owner, { registerId: "r1" }, can(["pos.sell"]))).toBe("/pos");
    expect(startPath(WORKSPACES.kitchen, { stationId: "k1" }, can(["kitchen.view"]))).toBe("/kds");
    expect(startPath(WORKSPACES.kitchen, {}, can(["kitchen.view"]))).toBe("/kds");
    expect(startPath(WORKSPACES.server, {}, can(["pos.sell"]))).toBe("/home");
    expect(startPath(WORKSPACES.accountant, {}, can(["reports.view"]))).toBe("/home");
  });
});
