import { useState } from "react";
import { api, download } from "../../api";
import { CrudPage } from "../../components/CrudPage";
import { Field, Modal, StatusBadge, useToast } from "../../components/ui";
import { useApi } from "../../hooks";
import { date, dateTime, money } from "../../format";
import { useSession } from "../../session";
import { t } from "../../i18n";

type FieldKind = "text" | "secret" | "number" | "bool" | "select" | "list" | "json";
type Def = { key: string; label: string; kind?: FieldKind; options?: string[]; hint?: string };

/** Form definition per integration key. Field names match the server's IntegrationSettings. */
const INTEGRATIONS: { key: string; title: string; group: string; description: string; fields: Def[] }[] = [
  {
    key: "locale", title: "Country & currency", group: "General", description: "Tax rates, currency and receipt language. Georgia disables the German TSE.",
    fields: [
      { key: "country", label: "Country", kind: "select", options: ["DE", "GE"] },
      { key: "currency", label: "Currency", kind: "select", options: ["EUR", "GEL", "USD"] },
      { key: "language", label: "Language", kind: "select", options: ["de", "en", "ka"] },
    ],
  },
  {
    key: "stripe", title: "Stripe (cards, Apple Pay, Google Pay)", group: "Payments", description: "Online payments for table QR, web shop, payment links and QR payments at the register.",
    fields: [{ key: "secretKey", label: "Secret key", kind: "secret" }, { key: "publishableKey", label: "Publishable key" }, { key: "webhookSecret", label: "Webhook signing secret", kind: "secret", hint: "/api/webhooks/payments/stripe" }],
  },
  {
    key: "btcpay", title: "BTCPay Server (Bitcoin, Lightning)", group: "Payments", description: "Self-hosted crypto payments without a middleman.",
    fields: [{ key: "url", label: "Server URL" }, { key: "storeId", label: "Store ID" }, { key: "apiKey", label: "API key", kind: "secret" }, { key: "webhookSecret", label: "Webhook secret", kind: "secret", hint: "/api/webhooks/payments/btcpay" }],
  },
  {
    key: "coinbase", title: "Coinbase Commerce", group: "Payments", description: "Crypto payments (BTC, ETH, USDC and more).",
    fields: [{ key: "apiKey", label: "API key", kind: "secret" }, { key: "webhookSecret", label: "Webhook shared secret", kind: "secret", hint: "/api/webhooks/payments/coinbase" }],
  },
  {
    key: "email", title: "E-mail (SMTP)", group: "Messaging", description: "Digital receipts, payment links, campaigns and reminders.",
    fields: [{ key: "smtpHost", label: "SMTP host" }, { key: "smtpPort", label: "Port", kind: "number" }, { key: "secure", label: "TLS", kind: "bool" }, { key: "user", label: "User" }, { key: "password", label: "Password", kind: "secret" }, { key: "from", label: "Sender address" }],
  },
  {
    key: "sumup", title: "SumUp (Solo card readers)", group: "Payments", description: "Card payments on SumUp Solo readers through the SumUp Cloud API. Choose the reader per register under Registers & terminals.",
    fields: [{ key: "apiKey", label: "API key", kind: "secret" }, { key: "merchantCode", label: "Merchant code", hint: "/api/webhooks/terminals/sumup" }],
  },
  {
    key: "einvoice", title: "E-invoices (XRechnung / ZUGFeRD)", group: "Accounting", description: "Bank details and terms for invoices to business customers. Invoices are issued as XRechnung (CII) and printable PDF.",
    fields: [{ key: "iban", label: "IBAN" }, { key: "bic", label: "BIC" }, { key: "contactName", label: "Contact person" }, { key: "paymentTermsDays", label: "Payment terms (days)", kind: "number" }, { key: "prefix", label: "Number prefix" }, { key: "profile", label: "XML profile", kind: "select", options: ["xrechnung", "en16931"] }],
  },
  {
    key: "payroll", title: "Payroll (DATEV LODAS)", group: "Accounting", description: "Hours, Sunday/holiday/night surcharges, leave and commission per month for the payroll office.",
    fields: [{ key: "consultantNumber", label: "Consultant number" }, { key: "clientNumber", label: "Client number" }, { key: "region", label: "Federal state (holidays)", hint: "DE-BE, DE-BY, DE-NW …" }, { key: "wageTypes", label: "Wage types", kind: "json", hint: '{"hours":"100","night25":"200","sunday50":"202"}' }],
  },
  {
    key: "sms", title: "SMS (Twilio)", group: "Messaging", description: "SMS receipts, reservation reminders and campaigns.",
    fields: [{ key: "accountSid", label: "Account SID" }, { key: "authToken", label: "Auth token", kind: "secret" }, { key: "from", label: "Sender number" }],
  },
  {
    key: "whatsapp", title: "WhatsApp Business (Cloud API)", group: "Messaging", description: "Orders to suppliers, reservations by chat and team notifications. Messages outside the 24-hour window need approved templates.",
    fields: [
      { key: "phoneNumberId", label: "Phone number ID" }, { key: "accessToken", label: "Access token (system user)", kind: "secret" },
      { key: "appSecret", label: "App secret (webhook signature)", kind: "secret" }, { key: "verifyToken", label: "Webhook verify token", hint: "/api/webhooks/whatsapp" },
      { key: "orderTemplate", label: "Template for purchase orders", hint: "{{1}} number, {{2}} company, {{3}} link" }, { key: "notifyTemplate", label: "Template for notifications", hint: "{{1}} text" },
      { key: "templateLanguage", label: "Template language", kind: "select", options: ["de", "en", "ka"] }, { key: "apiVersion", label: "Graph API version" },
    ],
  },
  {
    key: "telegram", title: "Telegram bot", group: "Messaging", description: "Create a bot with @BotFather. Suppliers and staff connect with a code from the inbox, guests can book by chat.",
    fields: [{ key: "botToken", label: "Bot token", kind: "secret" }, { key: "botUsername", label: "Bot username" }, { key: "webhookSecret", label: "Webhook secret", kind: "secret", hint: "/api/webhooks/telegram" }],
  },
  {
    key: "voice", title: "Phone agent (Twilio Voice)", group: "Reservations", description: "Answers calls to your Twilio number with speech recognition and Claude: book, move and cancel tables. Uses the SMS (Twilio) account unless own credentials are set.",
    fields: [
      { key: "enabled", label: "Active", kind: "bool" }, { key: "number", label: "Phone number", hint: "/api/webhooks/twilio/voice" },
      { key: "accountSid", label: "Account SID (optional)" }, { key: "authToken", label: "Auth token (optional)", kind: "secret" },
      { key: "voice", label: "Voice", hint: "Google.de-DE-Neural2-B, Polly.Vicki-Neural …" }, { key: "transferNumber", label: "Forward to staff (number)" },
      { key: "greeting", label: "Greeting (empty = automatic)" },
    ],
  },
  {
    key: "channels", title: "Chat & phone agent", group: "Reservations", description: "AI answers on WhatsApp, Telegram, SMS, phone and the website chat. Plans against table capacity and the forecast.",
    fields: [
      { key: "reservationAgent", label: "AI answers reservation requests", kind: "bool" }, { key: "supplierReplies", label: "AI reads supplier replies", kind: "bool" },
      { key: "notifyTeam", label: "Notify the team", kind: "bool" }, { key: "locationId", label: "Location ID for chats" },
      { key: "walkInHoldPercent", label: "Seats kept for walk-ins on busy days (%)", kind: "number" }, { key: "maxAgentPartySize", label: "Largest group the AI books", kind: "number" },
      { key: "supplierChannels", label: "Channel order for supplier orders", kind: "list", hint: "whatsapp, telegram, email" },
      { key: "inboundEmailKey", label: "Inbound e-mail key", kind: "secret", hint: "/api/webhooks/email/<key>" },
      { key: "houseInfo", label: "House information for the AI", hint: "Parking, dogs, terrace, cancellation policy …" },
    ],
  },
  {
    key: "anthropic", title: "Claude AI", group: "General", description: "Reads supplier invoices and delivery notes, answers questions about your reports.",
    fields: [{ key: "apiKey", label: "Anthropic API key", kind: "secret" }],
  },
  {
    key: "weather", title: "Weather (Open-Meteo)", group: "General", description: "Weather forecast and history for the demand forecast. Commercial use needs an Open-Meteo API key.",
    fields: [{ key: "enabled", label: "Active", kind: "bool" }, { key: "apiKey", label: "Open-Meteo API key", kind: "secret", hint: "optional" }],
  },
  {
    key: "signals", title: "Market signals (events, trends)", group: "General", description: "Events nearby, school holidays, Google Trends and food, drink and social media trends for the forecast, recommendations and social planner. Without keys demo data is shown.",
    fields: [
      { key: "enabled", label: "Active", kind: "bool" }, { key: "demoData", label: "Show demo data where no key is set", kind: "bool" }, { key: "radiusKm", label: "Radius for events (km)", kind: "number" },
      { key: "predicthqToken", label: "PredictHQ access token (events with attendance)", kind: "secret" }, { key: "ticketmasterKey", label: "Ticketmaster API key (alternative)", kind: "secret" },
      { key: "schoolHolidays", label: "School holidays (OpenHolidays, free)", kind: "bool" }, { key: "serpApiKey", label: "SerpApi key (Google Trends)", kind: "secret" },
      { key: "aiTrendScan", label: "Food, drink and social trends via Claude web search", kind: "bool" }, { key: "keywords", label: "Extra search terms", kind: "list", hint: "Brunch, Weihnachtsfeier …" },
    ],
  },
  {
    key: "social", title: "Social media publishing (Facebook, Instagram)", group: "Marketing", description: "Publishes planned posts through the Meta Graph API. Without a token posts run in demo mode.",
    fields: [
      { key: "pageAccessToken", label: "Page access token", kind: "secret" }, { key: "facebookPageId", label: "Facebook page ID" }, { key: "instagramAccountId", label: "Instagram business account ID" },
      { key: "autoPublish", label: "Publish scheduled posts automatically", kind: "bool" }, { key: "hashtags", label: "Standard hashtags", kind: "list" }, { key: "apiVersion", label: "Graph API version" },
    ],
  },
  {
    key: "rsge", title: "RS.ge waybills (Georgia)", group: "Georgia", description: "Imports incoming waybills and books stock, creates outgoing waybills.",
    fields: [{ key: "su", label: "Service user" }, { key: "sp", label: "Service password", kind: "secret" }, { key: "locationId", label: "Receiving location ID" }, { key: "pollDays", label: "Days to look back", kind: "number" }, { key: "autoBookIncoming", label: "Book incoming stock automatically", kind: "bool" }],
  },
  {
    key: "google_reserve", title: "Reserve with Google", group: "Reservations", description: "Bookings from Google Search and Maps (partner programme).",
    fields: [{ key: "partnerId", label: "Partner ID" }, { key: "username", label: "Booking server user" }, { key: "password", label: "Booking server password", kind: "secret" }, { key: "locationId", label: "Location ID" }],
  },
  {
    key: "datev", title: "DATEV", group: "Accounting", description: "Booking batch export (EXTF) for your tax advisor.",
    fields: [
      { key: "consultantNumber", label: "Consultant number" }, { key: "clientNumber", label: "Client number" }, { key: "accountLength", label: "Account length", kind: "number" },
      { key: "cashAccount", label: "Cash account" }, { key: "cardAccount", label: "Card transit account" }, { key: "tipAccount", label: "Tips account" },
      { key: "revenueAccounts", label: "Revenue accounts per VAT ID", kind: "json" },
    ],
  },
  { key: "lexoffice", title: "lexoffice", group: "Accounting", description: "Sends daily revenue as vouchers.", fields: [{ key: "apiKey", label: "API key", kind: "secret" }] },
  {
    key: "shopify", title: "Shopify", group: "Web shop", description: "Syncs products and stock, imports web orders.",
    fields: [{ key: "shop", label: "Shop domain" }, { key: "accessToken", label: "Admin API access token", kind: "secret" }, { key: "apiVersion", label: "API version" }, { key: "locationGid", label: "Shopify location GID" }, { key: "webhookSecret", label: "Webhook secret", kind: "secret", hint: "/api/webhooks/shops/shopify" }, { key: "posLocationId", label: "Payrio location ID" }],
  },
  {
    key: "woocommerce", title: "WooCommerce", group: "Web shop", description: "Syncs products and stock, imports web orders.",
    fields: [{ key: "url", label: "Shop URL" }, { key: "consumerKey", label: "Consumer key" }, { key: "consumerSecret", label: "Consumer secret", kind: "secret" }, { key: "webhookSecret", label: "Webhook secret", kind: "secret", hint: "/api/webhooks/shops/woocommerce" }, { key: "posLocationId", label: "Payrio location ID" }],
  },
  {
    key: "shopware", title: "Shopware 6", group: "Web shop", description: "Syncs products and stock, imports web orders.",
    fields: [{ key: "url", label: "Shop URL" }, { key: "clientId", label: "Integration client ID" }, { key: "clientSecret", label: "Client secret", kind: "secret" }, { key: "salesChannelId", label: "Sales channel ID" }, { key: "posLocationId", label: "Payrio location ID" }],
  },
  {
    key: "storefront", title: "Own web shop (Storefront API)", group: "Web shop", description: "Headless API for your own shop front end (Next.js, Astro, a CMS…).",
    fields: [{ key: "allowedOrigins", label: "Allowed origins (CORS)", kind: "list" }, { key: "locationId", label: "Stock location ID" }, { key: "shopUrl", label: "Shop URL" }, { key: "abandonedCartHours", label: "Abandoned cart reminder after (hours)", kind: "number" }],
  },
  {
    key: "shipping", title: "Shipping", group: "Web shop", description: "Shipping rates and label provider.",
    fields: [{ key: "provider", label: "Provider", kind: "select", options: ["manual", "sendcloud", "shipstation"] }, { key: "publicKey", label: "Public key" }, { key: "secretKey", label: "Secret key", kind: "secret" }, { key: "rates", label: "Rates", kind: "json", hint: '[{"name":"Standard","price":490,"freeFrom":5000}]' }],
  },
  { key: "meta", title: "Meta (Facebook / Instagram)", group: "Marketing", description: "Conversions API for purchases and product catalogue.", fields: [{ key: "pixelId", label: "Pixel ID" }, { key: "accessToken", label: "Access token", kind: "secret" }, { key: "testEventCode", label: "Test event code" }] },
  { key: "reviews", title: "Review requests", group: "Marketing", description: "Asks guests for a rating after their visit; good ratings are sent to Google.", fields: [{ key: "enabled", label: "Active", kind: "bool" }, { key: "requestAfterHours", label: "Send after (hours)", kind: "number" }, { key: "googleReviewUrl", label: "Google review link" }] },
];

type Status = Record<string, { configured: boolean; settings: Record<string, unknown> }>;

/** Settings for every external connection, with status, job overview and log. */
export function Integrations() {
  const { data: status, reload } = useApi<Status>("/api/integrations");
  const [open, setOpen] = useState<string | null>(null);
  const groups = [...new Set(INTEGRATIONS.map((i) => i.group))];
  return (
    <div>
      <div className="topbar"><h1 style={{ margin: 0 }}>{t("Integrations")}</h1></div>
      {groups.map((g) => (
        <div key={g} style={{ marginBottom: "1.2rem" }}>
          <h2>{t(g)}</h2>
          <div className="grid cols-3">
            {INTEGRATIONS.filter((i) => i.group === g).map((i) => (
              <button key={i.key} className="panel card-button" onClick={() => setOpen(i.key)}>
                <div className="row" style={{ justifyContent: "space-between" }}>
                  <strong>{t(i.title)}</strong>
                  {status?.[i.key]?.configured ? <span className="badge green">{t("Connected")}</span> : <span className="badge">{t("Not set up")}</span>}
                </div>
                <div className="small muted" style={{ textAlign: "left" }}>{t(i.description)}</div>
              </button>
            ))}
          </div>
        </div>
      ))}
      <JobsPanel />
      <IntegrationLog />
      {open && status && <IntegrationDialog def={INTEGRATIONS.find((i) => i.key === open)!} current={status[open]?.settings ?? {}} onClose={() => setOpen(null)} onSaved={() => { setOpen(null); void reload(); }} />}
    </div>
  );
}

function IntegrationDialog({ def, current, onClose, onSaved }: { def: (typeof INTEGRATIONS)[number]; current: Record<string, unknown>; onClose: () => void; onSaved: () => void }) {
  const [v, setV] = useState<Record<string, unknown>>(current);
  const [jsonText, setJsonText] = useState<Record<string, string>>(() => Object.fromEntries(def.fields.filter((f) => f.kind === "json").map((f) => [f.key, JSON.stringify(current[f.key] ?? (f.key === "rates" ? [] : {}), null, 1)])));
  const { fail, notify } = useToast();
  const save = async () => {
    try {
      const payload = { ...v };
      for (const [k, text] of Object.entries(jsonText)) payload[k] = JSON.parse(text || "null");
      await api.put(`/api/integrations/${def.key}`, payload);
      notify(t("Saved"));
      onSaved();
    } catch (e) {
      fail(e);
    }
  };
  const check = () => api.post("/api/integrations/rsge/check", {}).then((r) => notify(JSON.stringify(r))).catch(fail);
  const base = location.origin;
  return (
    <Modal title={t(def.title)} onClose={onClose} wide footer={<>{def.key === "rsge" && <button className="btn" onClick={check}>{t("Test connection")}</button>}<button className="btn primary" onClick={save}>{t("Save")}</button></>}>
      <p className="muted">{t(def.description)}</p>
      <div className="grid cols-2">
        {def.fields.map((f) => {
          const val = v[f.key];
          const set = (x: unknown) => setV({ ...v, [f.key]: x });
          if (f.kind === "bool") return <label key={f.key} className="check"><input type="checkbox" checked={!!val} onChange={(e) => set(e.target.checked)} /> {t(f.label)}</label>;
          let input;
          if (f.kind === "select") input = <select value={String(val ?? "")} onChange={(e) => set(e.target.value)}>{f.options!.map((o) => <option key={o}>{o}</option>)}</select>;
          else if (f.kind === "number") input = <input type="number" value={val == null ? "" : String(val)} onChange={(e) => set(e.target.value === "" ? undefined : Number(e.target.value))} />;
          else if (f.kind === "list") input = <input value={((val as string[]) ?? []).join(", ")} placeholder="https://shop.example.com" onChange={(e) => set(e.target.value.split(",").map((s) => s.trim()).filter(Boolean))} />;
          else if (f.kind === "json") input = <textarea rows={4} className="mono" value={jsonText[f.key]} onChange={(e) => setJsonText({ ...jsonText, [f.key]: e.target.value })} />;
          else input = <input type={f.kind === "secret" ? "password" : "text"} autoComplete="off" value={String(val ?? "")} onChange={(e) => set(e.target.value)} />;
          return (
            <Field key={f.key} label={t(f.label)}>
              {input}
              {f.hint && <div className="small muted mono">{f.hint.startsWith("/") ? base + f.hint : f.hint}</div>}
            </Field>
          );
        })}
      </div>
    </Modal>
  );
}

function JobsPanel() {
  const { data, reload } = useApi<{ name: string; everyMinutes: number; last_run_at?: string; last_error?: string | null }[]>("/api/jobs");
  const { fail, notify } = useToast();
  return (
    <div className="panel" style={{ marginBottom: "1rem" }}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h3>{t("Background jobs")}</h3>
        <button className="btn" onClick={() => api.post("/api/jobs/run", {}).then(() => { notify(t("Jobs started")); void reload(); }).catch(fail)}>▶ {t("Run all now")}</button>
      </div>
      <table className="data">
        <tbody>
          {data?.map((j) => (
            <tr key={j.name}><td className="mono">{j.name}</td><td className="small muted">{t("every {n} min", { n: j.everyMinutes })}</td><td>{dateTime(j.last_run_at)}</td><td className="error small">{j.last_error}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function IntegrationLog() {
  const { data } = useApi<any[]>("/api/integration-log");
  return (
    <div className="panel" style={{ padding: 0, maxHeight: 360, overflow: "auto" }}>
      <h3 style={{ padding: "0.6rem 0.8rem 0" }}>{t("Log")}</h3>
      <table className="data">
        <tbody>
          {data?.map((l) => (
            <tr key={l.id}><td className="nowrap">{dateTime(l.created_at)}</td><td>{l.integration}</td><td>{l.direction === "in" ? "⬅" : "➡"} {l.action}</td><td><StatusBadge status={l.status} /></td><td className="small muted">{l.message}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

const PLATFORM_CREDENTIALS: Record<string, string[]> = {
  wolt: ["apiToken", "webhookSecret"],
  glovo: ["chainId", "clientId", "clientSecret", "webhookSecret", "sandbox"],
  bolt: ["integratorId", "secret", "webhookUser", "webhookPassword"],
  uber_eats: ["clientId", "clientSecret"],
  lieferando: ["apiKey", "webhookSecret"],
};

/** Wolt, Glovo, Bolt Food, Uber Eats and Lieferando stores per location. */
export function DeliveryConnections() {
  const { fail, notify } = useToast();
  return (
    <CrudPage
      title={t("Delivery platforms")}
      path="delivery/connections"
      search={false}
      fields={[
        { key: "platform", label: t("Platform"), type: "select", required: true, list: true, options: Object.keys(PLATFORM_CREDENTIALS).map((p) => ({ value: p, label: p })) },
        { key: "location_id", label: t("Location"), type: "select", source: ["/api/locations", "name"], required: true, list: true },
        { key: "external_store_id", label: t("Store ID at the platform"), required: true, list: true },
        { key: "prep_minutes", label: t("Default preparation time (min)"), type: "number" },
        { key: "auto_accept", label: t("Accept orders automatically"), type: "bool", list: true },
        { key: "active", label: t("Active"), type: "bool", list: true },
        { key: "menu_synced_at", label: t("Menu synced"), type: "datetime", list: true, hideInForm: true },
        { key: "last_error", label: t("Last error"), list: true, hideInForm: true },
      ]}
      defaults={{ platform: "wolt", auto_accept: true, active: true, prep_minutes: 20, credentials: {} }}
      extraKeys={["credentials"]}
      extraForm={(row, setRow) => (
        <div className="stack" style={{ marginTop: "0.8rem" }}>
          <h3>{t("Credentials")}</h3>
          <div className="grid cols-2">
            {(PLATFORM_CREDENTIALS[row.platform] ?? []).map((k) => (
              <Field key={k} label={k}>
                <input autoComplete="off" type={/secret|token|key|password/i.test(k) ? "password" : "text"} value={row.credentials?.[k] ?? ""} onChange={(e) => setRow({ ...row, credentials: { ...(row.credentials ?? {}), [k]: e.target.value } })} />
              </Field>
            ))}
          </div>
          {row.webhook_url && <Field label={t("Webhook URL for the platform")}><input readOnly className="mono" value={row.webhook_url} onFocus={(e) => e.target.select()} /></Field>}
          <p className="small muted">{t("The platforms grant API access to partners only. Ask your account manager for integration credentials.")}</p>
        </div>
      )}
      rowActions={(row, reload) => (
        <>
          <button className="btn ghost" title={t("Sync menu")} onClick={() => api.post(`/api/delivery/connections/${row.id}/sync-menu`, {}).then(() => { notify(t("Menu synced")); reload(); }).catch(fail)}>⟳</button>
          <button className="btn ghost" title={t("Send a test order")} onClick={() => api.post(`/api/delivery/connections/${row.id}/test-order`, {}).then(() => notify(t("Test order created"))).catch(fail)}>🧪</button>
        </>
      )}
    />
  );
}

/** API keys and outgoing webhooks for third-party systems. */
export function Developer() {
  const { data: keys, reload } = useApi<any[]>("/api/api-keys");
  const { data: deliveries } = useApi<any[]>("/api/webhook-deliveries");
  const [creating, setCreating] = useState(false);
  const [created, setCreated] = useState<string | null>(null);
  const [form, setForm] = useState<{ name: string; permissions: string[] }>({ name: "", permissions: ["products.read", "stock.read", "orders.read"] });
  const { fail } = useToast();
  const PERMS = ["products.read", "stock.read", "orders.read", "orders.write", "customers.read", "customers.write", "reports.read"];
  const create = () =>
    api.post<{ key: string }>("/api/api-keys", form).then((r) => { setCreated(r.key); setCreating(false); void reload(); }).catch(fail);
  return (
    <div className="stack">
      <div className="topbar">
        <h1 style={{ margin: 0 }}>{t("API & webhooks")}</h1>
        <div className="spacer" />
        <button className="btn primary" onClick={() => setCreating(true)}>+ {t("New API key")}</button>
      </div>
      <div className="panel" style={{ padding: 0 }}>
        <table className="data">
          <thead><tr><th>{t("Name")}</th><th>{t("Key")}</th><th>{t("Permissions")}</th><th>{t("Last used")}</th><th /></tr></thead>
          <tbody>
            {keys?.map((k) => (
              <tr key={k.id}>
                <td>{k.name}</td><td className="mono">{k.prefix}…</td><td className="small">{(k.permissions ?? []).join(", ")}</td><td>{dateTime(k.last_used_at)}</td>
                <td className="right"><button className="btn ghost" onClick={() => confirm(t("Revoke this key?")) && api.del(`/api/api-keys/${k.id}`).then(reload).catch(fail)}>🗑</button></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small muted">{t("REST API: {url}/api/v1 with the header Authorization: Bearer <key>. Storefront API for your own shop: {url}/api/storefront.", { url: location.origin })}</p>
      <CrudPage
        title={t("Webhook endpoints")}
        path="webhook-endpoints"
        search={false}
        fields={[
          { key: "url", label: "URL", required: true, list: true },
          { key: "events", label: t("Events (* for all)"), type: "tags", list: true },
          { key: "secret", label: t("Signing secret"), list: false, placeholder: t("generated automatically") },
          { key: "active", label: t("Active"), type: "bool", list: true },
        ]}
        defaults={{ events: ["*"], active: true }}
      />
      <div className="panel" style={{ padding: 0, maxHeight: 320, overflow: "auto" }}>
        <h3 style={{ padding: "0.6rem 0.8rem 0" }}>{t("Webhook deliveries")}</h3>
        <table className="data">
          <tbody>{deliveries?.map((d) => <tr key={d.id}><td>{dateTime(d.created_at)}</td><td className="mono">{d.event}</td><td className="small">{d.url}</td><td><StatusBadge status={d.status} /></td><td>{d.attempts}×</td><td className="small error">{d.error ?? d.response_status}</td></tr>)}</tbody>
        </table>
      </div>
      {creating && (
        <Modal title={t("New API key")} onClose={() => setCreating(false)} footer={<button className="btn primary" disabled={!form.name} onClick={create}>{t("Create")}</button>}>
          <Field label={t("Name")}><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
          {PERMS.map((p) => (
            <label key={p} className="check"><input type="checkbox" checked={form.permissions.includes(p)} onChange={(e) => setForm({ ...form, permissions: e.target.checked ? [...form.permissions, p] : form.permissions.filter((x) => x !== p) })} /> {p}</label>
          ))}
        </Modal>
      )}
      {created && (
        <Modal title={t("API key created")} onClose={() => setCreated(null)}>
          <p>{t("Copy the key now. It is shown only once.")}</p>
          <input readOnly className="mono" value={created} onFocus={(e) => e.target.select()} />
        </Modal>
      )}
    </div>
  );
}

/** DATEV export and lexoffice transfer. */
export function Accounting() {
  const [from, setFrom] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth() - 1, 1).toISOString().slice(0, 10));
  const [to, setTo] = useState(() => new Date(new Date().getFullYear(), new Date().getMonth(), 0).toISOString().slice(0, 10));
  const qs = `from=${from}&to=${to}`;
  const { data } = useApi<{ day: string; vat_id: number; method: string; gross: number }[]>(`/api/accounting/daily-revenue?${qs}`, [qs]);
  const { fail, notify } = useToast();
  const { canAny } = useSession();
  const [busy, setBusy] = useState(false);
  const days = new Map<string, { gross: number; cash: number; byMethod: Record<string, number> }>();
  for (const r of data ?? []) {
    const d = days.get(r.day) ?? { gross: 0, cash: 0, byMethod: {} };
    d.gross += r.gross;
    if (r.method === "cash") d.cash += r.gross;
    d.byMethod[r.method] = (d.byMethod[r.method] ?? 0) + r.gross;
    days.set(r.day, d);
  }
  return (
    <div className="stack">
      <div className="topbar">
        <h1 style={{ margin: 0 }}>{t("Accounting")}</h1>
        <div className="spacer" />
        <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
        <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      <div className="row">
        <button className="btn primary" onClick={() => download(`/api/accounting/datev?${qs}`, `EXTF_Buchungsstapel_${from}_${to}.csv`).catch(fail)}>⬇ {t("DATEV export")}</button>
        <button className="btn" disabled={busy} onClick={() => { setBusy(true); api.post<{ vouchers: string[] }>(`/api/accounting/lexoffice?${qs}`, {}).then((r) => notify(t("{n} vouchers sent to lexoffice", { n: r.vouchers.length }))).catch(fail).finally(() => setBusy(false)); }}>{t("Send to lexoffice")}</button>
        {canAny(["fiscal.manage", "accounting.export"]) && (
          <button className="btn" onClick={() => download(`/api/fiscal/dsfinvk?${qs}`, `dsfinvk_${from}_${to}.zip`).catch(fail)}>⬇ {t("DSFinV-K export (tax audit)")}</button>
        )}
      </div>
      <div className="panel" style={{ padding: 0 }}>
        <table className="data">
          <thead><tr><th>{t("Date")}</th><th className="right">{t("Gross")}</th><th className="right">{t("Cash")}</th><th>{t("Payment methods")}</th></tr></thead>
          <tbody>
            {[...days.entries()].map(([day, d]) => (
              <tr key={day}><td>{date(day)}</td><td className="right">{money(d.gross)}</td><td className="right">{money(d.cash)}</td><td className="small">{Object.entries(d.byMethod).map(([m, v]) => `${t(m)} ${money(v)}`).join(" · ")}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
