import { applyTaxCountry, setCurrency, TaxCountry, TAX_COUNTRIES } from "@payrio/core";
import type { Db } from "../db/index.js";

/**
 * Integration settings live in the `settings` table, one JSON value per key.
 * Secret fields are masked when sent to the browser and kept when the browser
 * sends the mask back unchanged.
 */
export interface IntegrationSettings {
  locale: { country: TaxCountry; currency: string; language: "de" | "en" | "ka" };
  stripe: { secretKey?: string; publishableKey?: string; webhookSecret?: string };
  btcpay: { url?: string; storeId?: string; apiKey?: string; webhookSecret?: string };
  coinbase: { apiKey?: string; webhookSecret?: string };
  email: { smtpHost?: string; smtpPort?: number; secure?: boolean; user?: string; password?: string; from?: string };
  sms: { provider?: "twilio"; accountSid?: string; authToken?: string; from?: string };
  sumup: { apiKey?: string; merchantCode?: string };
  einvoice: { iban?: string; bic?: string; bankName?: string; contactName?: string; paymentTermsDays?: number; prefix?: string; profile?: "xrechnung" | "en16931" };
  payroll: { consultantNumber?: string; clientNumber?: string; region?: string; wageTypes?: Partial<import("@payrio/core").WageTypes> };
  anthropic: { apiKey?: string };
  /** Open-Meteo weather for forecasts. Without an API key the free (non-commercial) endpoint is used. */
  weather: { apiKey?: string; enabled?: boolean };
  /**
   * Market signals for planning. Without keys the simulator fills in demo data (demoData).
   * Local events: PredictHQ (predicted attendance) or Ticketmaster Discovery; school holidays:
   * OpenHolidays API (free); search trends: SerpApi (Google Trends); food, drink and social
   * trends: Claude with web search (needs the Anthropic key).
   */
  signals: {
    enabled?: boolean;
    demoData?: boolean;
    radiusKm?: number;
    predicthqToken?: string;
    ticketmasterKey?: string;
    serpApiKey?: string;
    schoolHolidays?: boolean;
    aiTrendScan?: boolean;
    /** extra search terms to watch besides the menu (e.g. "Brunch", "Weihnachtsfeier") */
    keywords?: string[];
  };
  /**
   * Social media publishing through the Meta Graph API (Facebook page, Instagram business account).
   * Without a token posts are published in demo mode (nothing leaves the system).
   */
  social: {
    facebookPageId?: string;
    instagramAccountId?: string;
    pageAccessToken?: string;
    apiVersion?: string;
    /** hashtags added to every post */
    hashtags?: string[];
    /** publish scheduled posts automatically when they are due */
    autoPublish?: boolean;
  };
  rsge: { su?: string; sp?: string; locationId?: string; autoBookIncoming?: boolean; pollDays?: number };
  google_reserve: { partnerId?: string; username?: string; password?: string; locationId?: string };
  datev: { consultantNumber?: string; clientNumber?: string; accountLength?: number; revenueAccounts?: Record<string, string>; cashAccount?: string; cardAccount?: string; tipAccount?: string };
  lexoffice: { apiKey?: string };
  shopify: { shop?: string; accessToken?: string; apiVersion?: string; locationGid?: string; webhookSecret?: string; posLocationId?: string };
  woocommerce: { url?: string; consumerKey?: string; consumerSecret?: string; webhookSecret?: string; posLocationId?: string };
  shopware: { url?: string; clientId?: string; clientSecret?: string; salesChannelId?: string; posLocationId?: string };
  meta: { pixelId?: string; accessToken?: string; testEventCode?: string };
  shipping: { provider?: "manual" | "sendcloud" | "shipstation"; publicKey?: string; secretKey?: string; rates?: { name: string; price: number; freeFrom?: number; countries?: string[] }[] };
  storefront: { allowedOrigins?: string[]; locationId?: string; shopUrl?: string; abandonedCartHours?: number };
  reviews: { googleReviewUrl?: string; requestAfterHours?: number; enabled?: boolean };
  /** WhatsApp Business Cloud API (Meta). Templates are needed to start a conversation (24 hour rule). */
  whatsapp: { phoneNumberId?: string; accessToken?: string; appSecret?: string; verifyToken?: string; apiVersion?: string; orderTemplate?: string; notifyTemplate?: string; templateLanguage?: string };
  /** Telegram bot (Bot API). Chats are linked to suppliers and staff with a start code. */
  telegram: { botToken?: string; botUsername?: string; webhookSecret?: string };
  /** Phone agent on a Twilio number (speech recognition + Claude). Uses the SMS account when no own credentials are set. */
  voice: { enabled?: boolean; accountSid?: string; authToken?: string; number?: string; voice?: string; transferNumber?: string; greeting?: string; languages?: string[] };
  /** AI replies on all channels: reservations, supplier replies and team notifications. */
  channels: {
    reservationAgent?: boolean;
    supplierReplies?: boolean;
    /** Locations the agent answers for; the first one is used when a channel has no location */
    locationId?: string;
    /** Share of seats kept free for walk-ins when the forecast expects a busy service (percent) */
    walkInHoldPercent?: number;
    /** Largest party the agent books on its own; bigger groups go to staff */
    maxAgentPartySize?: number;
    /** Order of channels when sending purchase orders to suppliers without an own preference */
    supplierChannels?: ("whatsapp" | "telegram" | "email")[];
    /** Team notifications: new AI reservations, supplier problems, conversations that need staff */
    notifyTeam?: boolean;
    /** Secret in the inbound e-mail webhook URL (Postmark, Mailgun, SendGrid inbound parse) */
    inboundEmailKey?: string;
    /** Extra knowledge for the agent: parking, dogs, menu notes, cancellation policy … */
    houseInfo?: string;
  };
}

export type IntegrationKey = keyof IntegrationSettings;

export const INTEGRATION_DEFAULTS: { [K in IntegrationKey]: IntegrationSettings[K] } = {
  locale: { country: "DE", currency: "EUR", language: "de" },
  stripe: {},
  btcpay: {},
  coinbase: {},
  email: {},
  sms: {},
  sumup: {},
  einvoice: { paymentTermsDays: 14, prefix: "RE", profile: "xrechnung" },
  payroll: { region: "DE-BE" },
  anthropic: {},
  weather: { enabled: true },
  signals: { enabled: true, demoData: true, radiusKm: 5, schoolHolidays: true, aiTrendScan: false, keywords: [] },
  social: { apiVersion: "v23.0", hashtags: [], autoPublish: true },
  rsge: { pollDays: 3, autoBookIncoming: false },
  google_reserve: {},
  datev: { accountLength: 4, cashAccount: "1000", cardAccount: "1360", tipAccount: "1590", revenueAccounts: { "1": "8400", "2": "8300", "5": "8200", "6": "8120" } },
  lexoffice: {},
  shopify: { apiVersion: "2025-10" },
  woocommerce: {},
  shopware: {},
  meta: {},
  shipping: { provider: "manual", rates: [{ name: "Standard", price: 490, freeFrom: 5000 }] },
  storefront: { allowedOrigins: [], abandonedCartHours: 4 },
  reviews: { enabled: false, requestAfterHours: 3 },
  whatsapp: { apiVersion: "v23.0", templateLanguage: "de" },
  telegram: {},
  voice: { enabled: false, voice: "Google.de-DE-Neural2-B", languages: ["de", "en", "ka"] },
  channels: { reservationAgent: true, supplierReplies: true, walkInHoldPercent: 15, maxAgentPartySize: 10, supplierChannels: ["whatsapp", "telegram", "email"], notifyTeam: true },
};

const SECRET_FIELDS = new Set(["secretKey", "webhookSecret", "apiKey", "password", "authToken", "sp", "accessToken", "consumerSecret", "clientSecret", "appSecret", "botToken", "inboundEmailKey", "predicthqToken", "ticketmasterKey", "serpApiKey", "pageAccessToken"]);
const MASK = "••••";

export function getIntegration<K extends IntegrationKey>(db: Db, key: K): IntegrationSettings[K] {
  return { ...INTEGRATION_DEFAULTS[key], ...(db.getSetting<IntegrationSettings[K]>(`integration.${key}`, {} as IntegrationSettings[K]) ?? {}) };
}

export function maskSecrets<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, SECRET_FIELDS.has(k) && typeof v === "string" && v ? `${MASK}${v.slice(-4)}` : v])) as T;
}

/** Saves settings, keeping existing secrets the browser sent back masked. */
export function saveIntegration<K extends IntegrationKey>(db: Db, key: K, value: IntegrationSettings[K]) {
  const old = getIntegration(db, key) as Record<string, unknown>;
  const merged = Object.fromEntries(Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, typeof v === "string" && v.startsWith(MASK) ? old[k] : v]));
  db.setSetting(`integration.${key}`, merged);
  if (key === "locale") applyLocale(db);
}

/** Whether an integration has the fields it needs to run. */
export function isConfigured(db: Db, key: IntegrationKey): boolean {
  const s = getIntegration(db, key) as Record<string, unknown>;
  const required: Partial<Record<IntegrationKey, string[]>> = {
    stripe: ["secretKey"], btcpay: ["url", "storeId", "apiKey"], coinbase: ["apiKey"], email: ["smtpHost", "from"], sms: ["accountSid", "authToken", "from"], sumup: ["apiKey", "merchantCode"],
    anthropic: ["apiKey"], rsge: ["su", "sp"], lexoffice: ["apiKey"], shopify: ["shop", "accessToken"], woocommerce: ["url", "consumerKey", "consumerSecret"],
    shopware: ["url", "clientId", "clientSecret"], meta: ["pixelId", "accessToken"], google_reserve: ["partnerId"],
    whatsapp: ["phoneNumberId", "accessToken"], social: ["pageAccessToken"], telegram: ["botToken"], voice: ["enabled"],
  };
  return (required[key] ?? []).every((f) => !!s[f]);
}

/** Applies country tax rates and currency for the whole process. */
export function applyLocale(db: Db) {
  const l = getIntegration(db, "locale");
  applyTaxCountry(l.country);
  setCurrency(l.currency || TAX_COUNTRIES[l.country]?.currency || "EUR");
}

/** KassenSichV (TSE) applies in Germany only. */
export function fiscalCountryEnabled(db: Db): boolean {
  return (TAX_COUNTRIES[getIntegration(db, "locale").country]?.fiscal ?? "kassensichv") === "kassensichv";
}

/** Writes a line to the integration log shown in the back office. */
export function logIntegration(db: Db, integration: string, direction: "in" | "out", action: string, status: "ok" | "error", message?: string) {
  db.insert("integration_log", { integration, direction, action, status, message: message?.slice(0, 2000) ?? null });
}
