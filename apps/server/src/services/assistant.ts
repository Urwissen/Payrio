import type Anthropic from "@anthropic-ai/sdk";
import { z } from "zod/v4";
import { calendarBetween } from "@payrio/core";
import type { Ctx } from "../context.js";
import { HttpError, notFound } from "../errors.js";
import { AI_MODEL, aiClient } from "../integrations/ai.js";
import { getIntegration, isConfigured } from "../integrations/config.js";
import { storedWeather, weatherText } from "../integrations/weather.js";
import { briefing } from "./briefing.js";
import { defaultTasks, eventPlan, EventKind, upcomingEvents } from "./event-planning.js";
import { forecastAccuracy, forecastRange, locationProfile, productDemandFor, staffingForDay, todayLocal } from "./forecast.js";
import { stockLevels } from "./inventory.js";
import * as reports from "./reports.js";
import { timesheet } from "./timeclock.js";
import { ensureSignals, listSignals, productTrends } from "./market.js";
import { recommendations } from "./recommendations.js";
import { listPosts, socialSuggestions } from "./social.js";

/**
 * The business assistant: Claude with tools over Payrio's data (sales, forecast, staff, stock,
 * events, reservations, read-only SQL) and web search for market and trend research.
 * Conversations are stored per employee exactly as exchanged with the API, so follow-up
 * questions keep their context.
 */

type MessageParam = Anthropic.Beta.Messages.BetaMessageParam;
type ContentBlock = Anthropic.Beta.Messages.BetaContentBlock;

export interface AssistantContext {
  ctx: Ctx;
  employeeId: string;
  /** default location for tools */
  locationId: string;
  /** permissions of the employee; write tools check them */
  perms: string[];
}

interface ToolDef<S extends z.ZodType = z.ZodType> {
  name: string;
  label: string;
  description: string;
  schema: S;
  run: (input: z.infer<S>, a: AssistantContext) => unknown | Promise<unknown>;
}

const tool = <S extends z.ZodType>(t: ToolDef<S>) => t as unknown as ToolDef;

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).describe("YYYY-MM-DD");
const locationId = z.string().optional().describe("Location ID; defaults to the user's location");
const DAY = 86_400_000;
const filter = (from: string, to: string, loc?: string) => ({ from: new Date(`${from}T00:00:00`).toISOString(), to: new Date(new Date(`${to}T00:00:00`).getTime() + DAY).toISOString(), locationId: loc });
const cap = <T>(rows: T[], n = 150) => (rows.length > n ? { rows: rows.slice(0, n), truncated: rows.length - n } : rows);

// ---------------------------------------------------------------------------- read-only SQL

const BLOCKED_TABLES = ["settings", "api_keys", "webhook_endpoints", "webhook_deliveries", "idempotency_keys", "customer_accounts", "delivery_connections", "tse_devices", "integration_log", "assistant_conversations", "job_runs"];
const BLOCKED_COLUMNS = /\b(pin_hash|password_hash|\w*secret\w*|\w*token\w*|credentials_json|api_key)\b/i;

/** Runs one SELECT statement with the connection switched to query-only. */
export function readOnlyQuery(ctx: Ctx, sql: string, limit = 200) {
  const s = sql.trim().replace(/;\s*$/, "");
  if (!/^(select|with)\b/i.test(s)) throw new HttpError(400, "Only SELECT queries are allowed");
  if (s.includes(";")) throw new HttpError(400, "Only one statement is allowed");
  const lower = s.toLowerCase();
  const blocked = BLOCKED_TABLES.find((t) => new RegExp(`\\b${t}\\b`).test(lower));
  if (blocked) throw new HttpError(403, `Table ${blocked} is not available to the assistant`);
  if (BLOCKED_COLUMNS.test(s)) throw new HttpError(403, "Secret columns are not available to the assistant");
  if (/\b(pragma|attach|detach|load_extension|sqlite_master|sqlite_schema)\b/i.test(s)) throw new HttpError(403, "Not allowed");
  ctx.db.raw.exec("PRAGMA query_only = ON");
  try {
    const rows = ctx.db.raw.prepare(`SELECT * FROM (${s}) LIMIT ${limit + 1}`).all() as Record<string, unknown>[];
    for (const r of rows) for (const k of Object.keys(r)) if (BLOCKED_COLUMNS.test(k)) delete r[k];
    return { rows: rows.slice(0, limit), truncated: rows.length > limit };
  } finally {
    ctx.db.raw.exec("PRAGMA query_only = OFF");
  }
}

/** Table and column names the SQL tool may use. */
export function schemaOverview(ctx: Ctx, tables?: string[]) {
  const all = (ctx.db.raw.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name).filter((t) => !BLOCKED_TABLES.includes(t));
  const pick = tables?.length ? all.filter((t) => tables.includes(t)) : all;
  return Object.fromEntries(pick.map((t) => [t, [...ctx.db.columns(t)].filter((c) => !BLOCKED_COLUMNS.test(c)).join(", ")]));
}

// ---------------------------------------------------------------------------- tools

const REPORT_NAMES = ["summary", "period", "products", "categories", "employees", "payments", "types", "channels", "exceptions", "kitchen", "labour", "abc", "customers", "reservations", "inventory"] as const;

export const TOOLS: ToolDef[] = [
  tool({
    name: "business_overview",
    label: "Kennzahlen",
    description: "Headline KPIs for a period: gross/net revenue, orders, guests, average ticket, cost of goods, gross profit, tips, discounts, refunds, labour cost and labour %, sales per channel. Money is integer cents.",
    schema: z.object({ from: date, to: date, location_id: locationId }),
    run: (i, a) => {
      const f = filter(i.from, i.to, i.location_id ?? a.locationId);
      return { summary: reports.salesSummary(a.ctx, f), labour: reports.labourReport(a.ctx, f), channels: reports.salesByChannel(a.ctx, f) };
    },
  }),
  tool({
    name: "sales_report",
    label: "Bericht",
    description:
      "Runs a standard report for a period. Reports: summary, period (with granularity hour|day|week|month|weekday; weekday 0 = Sunday), products (top sellers with quantity, revenue, cost), categories, employees, payments, types, channels, exceptions (voids, discounts, refunds), kitchen (ticket times), labour, abc (ABC analysis), customers (top customers), reservations, inventory (stock value). Money is integer cents.",
    schema: z.object({ report: z.enum(REPORT_NAMES), from: date, to: date, location_id: locationId, granularity: z.enum(["hour", "day", "week", "month", "weekday"]).optional() }),
    run: (i, a) => {
      const data = reports.REPORTS[i.report](a.ctx, filter(i.from, i.to, i.location_id ?? a.locationId), { granularity: i.granularity });
      return Array.isArray(data) ? cap(data) : data;
    },
  }),
  tool({
    name: "forecast",
    label: "Prognose",
    description:
      "Demand forecast per day (up to 31 days): expected revenue (cents) with 80% range, orders and guests, the weekday baseline, and the factors applied (holidays, occasions, weather, local events, reservations) with how many past days each factor was learned from. Also returns learned factors and data quality notes.",
    schema: z.object({ location_id: locationId, from: date.optional().describe("first day, default today"), days: z.number().int().min(1).max(31).default(7) }),
    run: async (i, a) => {
      const f = await forecastRange(a.ctx, { locationId: i.location_id ?? a.locationId, from: i.from, days: i.days });
      return {
        location: f.location, history_days: f.history_days, notes: f.notes, learned_factors: f.learned.slice(0, 20),
        days: f.days.map((d) => ({ date: d.date, weekday: d.weekday, closed: d.closed, revenue: d.revenue, low: d.low, high: d.high, orders: d.orders, guests: d.guests, confidence: d.confidence, baseline: d.baseline, factors: d.factors.map((x) => `${x.label} ×${x.factor}${x.samples ? ` (${x.samples} Tage gelernt)` : ""}`), extra: d.extra, weather: d.weather ? `${d.weather.text}, ${d.weather.temp_min ?? "?"}–${d.weather.temp_max ?? "?"} °C, ${d.weather.precipitation_mm ?? 0} mm` : null, calendar: d.calendar, events: d.events, reservations: d.reservations })),
      };
    },
  }),
  tool({
    name: "staffing_plan",
    label: "Personalbedarf",
    description: "Staff needed per hour (service, bar, kitchen) from the forecast, compared with published shifts, for up to 7 days. Returns gaps (negative = understaffed), staff hours and estimated labour cost.",
    schema: z.object({ location_id: locationId, from: date.optional(), days: z.number().int().min(1).max(7).default(1) }),
    run: async (i, a) => {
      const loc = i.location_id ?? a.locationId;
      const f = await forecastRange(a.ctx, { locationId: loc, from: i.from, days: i.days });
      return { ratios: locationProfile(a.ctx, loc).staffing, days: f.days.map((d) => staffingForDay(a.ctx, loc, d, f.hourly)) };
    },
  }),
  tool({
    name: "product_demand",
    label: "Waren- und Zutatenbedarf",
    description: "Expected quantities per product for the forecast days and the ingredients needed (via recipes), compared with stock on hand, with shortfalls, supplier and lead time. Use for purchasing and prep lists.",
    schema: z.object({ location_id: locationId, from: date.optional(), days: z.number().int().min(1).max(14).default(3) }),
    run: async (i, a) => {
      const loc = i.location_id ?? a.locationId;
      const f = await forecastRange(a.ctx, { locationId: loc, from: i.from, days: i.days });
      const d = productDemandFor(a.ctx, loc, f.days);
      return { from: f.days[0]?.date, to: f.days.at(-1)?.date, products: cap(d.products, 60), ingredients: cap(d.ingredients, 80) };
    },
  }),
  tool({
    name: "market_signals",
    label: "Markt & Trends",
    description:
      "External signals for the location: local events nearby with attendance, distance and expected demand impact (%), school holidays, Google search trends, food/drink trends and social media trends (change in % vs. previous period), plus menu items affected by a trend. Entries with simulated=1 are demo data until API keys are set; say so.",
    schema: z.object({ location_id: locationId, kinds: z.array(z.enum(["local_event", "school_holiday", "search_trend", "food_trend", "drink_trend", "social_trend"])).optional() }),
    run: async (i, a) => {
      const loc = i.location_id ?? a.locationId;
      await ensureSignals(a.ctx, loc);
      return {
        signals: cap(listSignals(a.ctx, loc, { kinds: i.kinds }).map((s) => ({ id: s.id, kind: s.kind, title: s.title, category: s.category, from: s.starts_on, to: s.ends_on, attendance: s.attendance, distance_km: s.distance_km, impact_percent: s.impact_percent, score: s.score, change_percent: s.change_percent, simulated: s.simulated, source: s.source })), 80),
        menu_items_affected: productTrends(a.ctx, loc).slice(0, 20).map((t) => ({ name: t.name, demand_factor: t.factor, trend: t.signal.title })),
      };
    },
  }),
  tool({
    name: "recommendations",
    label: "Handlungsempfehlungen",
    description: "Prioritised actions for the next days derived from forecast, events nearby, holidays, weather and trends: staff, purchasing, menu, marketing, operations, with steps, reasons and revenue effect (cents).",
    schema: z.object({ location_id: locationId, days: z.number().int().min(3).max(21).default(14) }),
    run: async (i, a) => {
      const loc = i.location_id ?? a.locationId;
      await ensureSignals(a.ctx, loc);
      return cap((await recommendations(a.ctx, loc, { days: i.days, lang: "de" })).recommendations.filter((r) => r.status === "open"), 25);
    },
  }),
  tool({
    name: "social_plan",
    label: "Social-Media-Plan",
    description: "Planned social media posts and fresh post suggestions (date, time, channels, format, caption, hashtags, reason) matching events, holidays, weather and trends. Use to advise what to post when.",
    schema: z.object({ location_id: locationId }),
    run: async (i, a) => {
      const loc = i.location_id ?? a.locationId;
      await ensureSignals(a.ctx, loc);
      return {
        planned: listPosts(a.ctx, loc, { from: todayLocal() }).map((p) => ({ id: p.id, status: p.status, scheduled_at: p.scheduled_at, channels: p.channels, caption: p.caption })),
        suggestions: cap((await socialSuggestions(a.ctx, loc, { lang: "de" })).filter((s) => !s.planned), 20),
      };
    },
  }),
  tool({
    name: "stock_status",
    label: "Lagerbestand",
    description: "Stock levels of tracked products with reorder point, open purchase orders, stock value and suggested order quantity.",
    schema: z.object({ location_id: locationId, low_only: z.boolean().default(false), search: z.string().optional() }),
    run: (i, a) => cap(stockLevels(a.ctx, i.location_id ?? a.locationId, { lowOnly: i.low_only, q: i.search }).map((r) => ({ name: r.name, unit: r.unit, on_hand: r.on_hand, reorder_point: r.reorder_point, on_order: r.on_order, avg_cost: r.avg_cost, value: r.value, suggested_order: r.suggested_order, low: r.low }))),
  }),
  tool({
    name: "events",
    label: "Events",
    description: "Lists upcoming events (own events, private parties, local events like matches or festivals) with open and overdue tasks.",
    schema: z.object({ days_ahead: z.number().int().min(1).max(365).default(60), location_id: locationId }),
    run: (i, a) => upcomingEvents(a.ctx, i.days_ahead, i.location_id ?? a.locationId),
  }),
  tool({
    name: "event_plan",
    label: "Eventplan",
    description: "Full plan for one event: forecast for the day, extra staff and labour cost, menu quantities, purchase list from recipes vs. stock, revenue/cost/margin and break-even guests, task list with due dates, and the actual result after the event.",
    schema: z.object({ event_id: z.string() }),
    run: (i, a) => eventPlan(a.ctx, i.event_id),
  }),
  tool({
    name: "create_event",
    label: "Event anlegen",
    description:
      "Creates an event draft (status 'idea') with a default task list. Use when the user asks to plan an event or to record a local event that will affect demand (impact_percent, e.g. 20 for +20%). Times are local ISO date-times (YYYY-MM-DDTHH:MM). Money in cents. Tell the user that it was created as a draft.",
    schema: z.object({
      name: z.string().min(2),
      kind: z.enum(["own_event", "private_party", "catering", "local_event", "sports", "festival", "fair", "promotion", "closure"]),
      starts_at: z.string(),
      ends_at: z.string(),
      expected_guests: z.number().int().min(0).optional(),
      impact_percent: z.number().min(-100).max(300).optional(),
      ticket_price: z.number().int().min(0).optional(),
      budget: z.number().int().min(0).optional(),
      notes: z.string().optional(),
      location_id: locationId,
    }),
    run: (i, a) => {
      if (!a.perms.includes("reports.view")) throw new HttpError(403, "Missing permission to create events");
      const e = a.ctx.db.insert<{ id: string }>("business_events", {
        location_id: i.location_id ?? a.locationId, name: i.name, kind: i.kind, status: "idea", starts_at: i.starts_at, ends_at: i.ends_at,
        expected_guests: i.expected_guests ?? null, impact_percent: i.impact_percent ?? null, ticket_price: i.ticket_price ?? 0, budget: i.budget ?? 0,
        notes: i.notes ?? null, tasks: defaultTasks(i.kind as EventKind), menu: [], created_by: a.employeeId,
      });
      return { created: true, id: e.id, link: `/admin/events/${e.id}` };
    },
  }),
  tool({
    name: "calendar",
    label: "Feiertage",
    description: "Public holidays, bridge days and demand-relevant occasions (Valentine's Day, Mother's Day, New Year's Eve ...) between two dates for the location's country and state.",
    schema: z.object({ from: date, to: date, location_id: locationId }),
    run: (i, a) => {
      const p = locationProfile(a.ctx, i.location_id ?? a.locationId);
      return { country: p.country, region: p.region, days: calendarBetween(i.from, i.to, p.country, p.region) };
    },
  }),
  tool({
    name: "weather",
    label: "Wetter",
    description: "Daily weather (forecast for the next 16 days, observed for past days) for the location.",
    schema: z.object({ from: date, to: date, location_id: locationId }),
    run: async (i, a) => {
      const loc = i.location_id ?? a.locationId;
      await forecastRange(a.ctx, { locationId: loc, days: 1 }); // refreshes the weather cache
      return storedWeather(a.ctx.db, loc, i.from, i.to).map((w) => ({ ...w, text: weatherText(w.weather_code) }));
    },
  }),
  tool({
    name: "reservations",
    label: "Reservierungen",
    description: "Reservations per day with count, covers and status (booked, confirmed, no_show, cancelled ...).",
    schema: z.object({ from: date, to: date, location_id: locationId }),
    run: (i, a) => {
      const f = filter(i.from, i.to, i.location_id ?? a.locationId);
      return a.ctx.db.all(
        `SELECT strftime('%Y-%m-%d', starts_at, 'localtime') AS date, status, source, COUNT(*) AS count, SUM(party_size) AS covers FROM reservations
          WHERE location_id = ? AND starts_at >= ? AND starts_at < ? GROUP BY 1, 2, 3 ORDER BY 1`,
        f.locationId, f.from, f.to,
      );
    },
  }),
  tool({
    name: "staff",
    label: "Personal",
    description: "Employees (name, role, hourly wage in cents), planned shifts and worked hours with labour cost for a period.",
    schema: z.object({ from: date, to: date, location_id: locationId }),
    run: (i, a) => {
      const f = filter(i.from, i.to, i.location_id ?? a.locationId);
      const employees = a.ctx.db.all("SELECT e.id, e.first_name, e.last_name, r.name AS role, e.hourly_wage, e.active FROM employees e JOIN roles r ON r.id = e.role_id WHERE e.active = 1 ORDER BY e.first_name");
      const shifts = a.ctx.db.all("SELECT s.starts_at, s.ends_at, s.position, s.published, e.first_name FROM shifts s JOIN employees e ON e.id = s.employee_id WHERE s.location_id = ? AND s.starts_at >= ? AND s.starts_at < ? ORDER BY s.starts_at", f.locationId, f.from, f.to);
      const worked = timesheet(a.ctx, f.from, f.to).summary;
      return { employees, shifts: cap(shifts), worked };
    },
  }),
  tool({
    name: "forecast_accuracy",
    label: "Prognosegüte",
    description: "How accurate past forecasts were: forecast vs. actual revenue per day, mean absolute percentage error (MAPE) and bias.",
    schema: z.object({ location_id: locationId, days: z.number().int().min(7).max(90).default(28) }),
    run: (i, a) => forecastAccuracy(a.ctx, i.location_id ?? a.locationId, i.days),
  }),
  tool({
    name: "briefing",
    label: "Tagesbriefing",
    description: "Today's rule-based briefing: forecast today and this week, staffing gaps, ingredient shortfalls, busy/quiet days, holidays, weather and overdue event tasks.",
    schema: z.object({ location_id: locationId }),
    run: (i, a) => briefing(a.ctx, i.location_id ?? a.locationId),
  }),
  tool({
    name: "database_schema",
    label: "Datenmodell",
    description: "Columns of database tables for query_database. Without tables: all table names with columns.",
    schema: z.object({ tables: z.array(z.string()).optional() }),
    run: (i, a) => schemaOverview(a.ctx, i.tables),
  }),
  tool({
    name: "query_database",
    label: "Datenbankabfrage",
    description:
      "Runs one read-only SQLite SELECT over the POS database for questions the other tools cannot answer. Money columns are integer cents, timestamps ISO 8601 UTC (use strftime(..., 'localtime') for local dates). Key tables: orders (status paid/refunded, total, guests, closed_at, location_id, type, source, employee_id, training=0 for real orders), order_lines (order_id, product_id, name, quantity, total, status != 'voided'), products (name, price, cost, category_id, kind), categories, payments, customers, reservations, employees, shifts, time_entries, inventory_levels, stock_movements, suppliers, purchase_orders, purchase_order_lines, product_components (recipes), reviews, business_events. Max 200 rows.",
    schema: z.object({ sql: z.string().min(6) }),
    run: (i, a) => readOnlyQuery(a.ctx, i.sql),
  }),
];

const TOOL_BY_NAME = new Map(TOOLS.map((t) => [t.name, t]));
export const toolLabel = (name: string) => (name === "web_search" ? "Websuche" : name === "web_fetch" ? "Webseite lesen" : (TOOL_BY_NAME.get(name)?.label ?? name));

const SYSTEM = `You are the Payrio business assistant for a restaurant, café or bar. You help the owner and managers run the business: plan events, forecast sales and guests, plan staff and purchasing, spot market and menu trends, and answer any question about their own data with concrete recommendations.

How to work:
- Use the tools to get facts before answering. Prefer the specific tools; use query_database only for questions they cannot answer. Combine several tools when a question needs it (for example forecast + staffing_plan + product_demand for "How should we prepare for Saturday?").
- For market, trend, competitor, price or local event research use web search, and say where information comes from. Distinguish clearly between the business's own data and outside information.
- Money values from tools are integer cents: always show them as euros (e.g. 1.234,50 €). Dates for the user in German format.
- Be concrete: give numbers, dates, quantities and a short prioritised list of actions. Name the assumption behind each estimate and say how confident the forecast is (it has a range and a confidence level). If data is missing, say what is missing and what the user can enter in Payrio to improve it.
- Keep answers compact and easy to read on a phone: short paragraphs, bullet points, at most one small table.
- Answer in the language of the user's message (German by default).
- Trends and local events: call market_signals first (the system tracks events nearby, school holidays, Google/food/drink/social trends), then recommendations and social_plan for what to do and what to post. Use web search only for what these tools do not cover.
- You can create event drafts with create_event when the user asks you to plan or record an event. Never claim to have changed anything else (shifts, orders, prices); instead tell the user where in Payrio to do it.`;

// ---------------------------------------------------------------------------- conversation loop

export interface ChatProgress {
  (e: { type: "tool"; name: string; label: string } | { type: "text"; text: string }): void;
}

export interface ConversationRow {
  id: string;
  employee_id: string;
  location_id: string | null;
  title: string;
  messages: MessageParam[];
  created_at: string;
  updated_at: string;
}

/** Client factory; tests replace it with a fake. */
export let assistantClient: (ctx: Ctx) => Pick<Anthropic, "beta"> = (ctx) => aiClient(ctx.db);
export function setAssistantClient(f: typeof assistantClient) {
  assistantClient = f;
}

export function assistantAvailable(ctx: Ctx) {
  return isConfigured(ctx.db, "anthropic") || !!process.env.ANTHROPIC_API_KEY || !!process.env.ANTHROPIC_AUTH_TOKEN;
}

function webSearchTool(ctx: Ctx, locationId: string): Anthropic.Beta.Messages.BetaToolUnion {
  const loc = ctx.db.get<{ city: string | null }>("SELECT city FROM locations WHERE id = ?", locationId);
  const p = locationProfile(ctx, locationId);
  return {
    type: "web_search_20260318",
    name: "web_search",
    max_uses: 5,
    user_location: { type: "approximate", city: loc?.city ?? undefined, country: p.country, timezone: "Europe/Berlin" },
  } as Anthropic.Beta.Messages.BetaToolUnion;
}

function apiTools(ctx: Ctx, locationId: string): Anthropic.Beta.Messages.BetaToolUnion[] {
  const own = TOOLS.map((t) => {
    const { $schema: _, ...schema } = z.toJSONSchema(t.schema, { target: "draft-2020-12", io: "input" }) as Record<string, unknown>;
    return { name: t.name, description: t.description, input_schema: schema as Anthropic.Beta.Messages.BetaTool.InputSchema };
  });
  return [...own, webSearchTool(ctx, locationId)];
}

async function runTool(name: string, input: unknown, a: AssistantContext): Promise<{ content: string; is_error?: boolean }> {
  const t = TOOL_BY_NAME.get(name);
  if (!t) return { content: `Unknown tool ${name}`, is_error: true };
  const parsed = t.schema.safeParse(input ?? {});
  if (!parsed.success) return { content: `Invalid input: ${JSON.stringify(parsed.error.issues)}`, is_error: true };
  try {
    const out = await t.run(parsed.data, a);
    const text = JSON.stringify(out);
    return { content: text.length > 60_000 ? `${text.slice(0, 60_000)}… (gekürzt)` : text };
  } catch (e) {
    return { content: `Error: ${(e as Error).message}`, is_error: true };
  }
}

/** Plain text of assistant content blocks. */
const textOf = (content: ContentBlock[]) => content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();

function contextNote(ctx: Ctx, locationId: string) {
  const loc = ctx.db.get<{ name: string; city: string | null; kind: string }>("SELECT name, city, kind FROM locations WHERE id = ?", locationId);
  const others = ctx.db.all<{ id: string; name: string; kind: string }>("SELECT id, name, kind FROM locations WHERE active = 1");
  const now = new Date();
  return `[Context] Today is ${new Intl.DateTimeFormat("de-DE", { weekday: "long", year: "numeric", month: "2-digit", day: "2-digit" }).format(now)} (${todayLocal()}), ${now.toTimeString().slice(0, 5)} local time. Current location: ${loc?.name} (${loc?.kind}, ${loc?.city ?? "?"}, id ${locationId}). Locations: ${others.map((o) => `${o.name} (${o.kind}, id ${o.id})`).join("; ")}. Currency: ${getIntegration(ctx.db, "locale").currency}.`;
}

/**
 * Sends one user message and runs the tool loop until Claude answers.
 * Returns the conversation (stored) and the answer text.
 */
export async function chat(a: AssistantContext, input: { conversationId?: string; message: string }, progress?: ChatProgress) {
  const { ctx } = a;
  if (!assistantAvailable(ctx)) throw new HttpError(409, "Claude AI is not configured. Add the Anthropic API key under Integrations.");
  let conv: ConversationRow | undefined;
  if (input.conversationId) {
    conv = ctx.db.get<ConversationRow>("SELECT * FROM assistant_conversations WHERE id = ? AND employee_id = ?", input.conversationId, a.employeeId);
    if (!conv) throw notFound("conversation");
  }
  const messages: MessageParam[] = [...(conv?.messages ?? [])];
  messages.push({ role: "user", content: [{ type: "text", text: contextNote(ctx, a.locationId) }, { type: "text", text: input.message }] });

  const client = assistantClient(ctx);
  const tools = apiTools(ctx, a.locationId);
  const toolsUsed: string[] = [];
  let answer = "";
  for (let i = 0; i < 16; i++) {
    const res = await client.beta.messages.create({
      model: AI_MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      output_config: { effort: "medium" },
      cache_control: { type: "ephemeral" },
      system: SYSTEM,
      tools,
      messages,
    } as Anthropic.Beta.Messages.MessageCreateParamsNonStreaming);
    messages.push({ role: "assistant", content: res.content as Anthropic.Beta.Messages.BetaContentBlockParam[] });
    for (const b of res.content) if (b.type === "server_tool_use") (toolsUsed.push(b.name), progress?.({ type: "tool", name: b.name, label: toolLabel(b.name) }));
    if (res.stop_reason === "refusal") {
      answer = textOf(res.content) || "Diese Anfrage kann ich leider nicht beantworten.";
      break;
    }
    if (res.stop_reason === "pause_turn") continue;
    const calls = res.content.filter((b): b is Anthropic.Beta.Messages.BetaToolUseBlock => b.type === "tool_use");
    if (res.stop_reason !== "tool_use" || !calls.length) {
      answer = textOf(res.content);
      if (res.stop_reason === "max_tokens") answer += "\n\n(Antwort gekürzt)";
      break;
    }
    const text = textOf(res.content);
    if (text) progress?.({ type: "text", text });
    const results = await Promise.all(
      calls.map(async (c) => {
        toolsUsed.push(c.name);
        progress?.({ type: "tool", name: c.name, label: toolLabel(c.name) });
        const r = await runTool(c.name, c.input, a);
        return { type: "tool_result" as const, tool_use_id: c.id, content: r.content, ...(r.is_error ? { is_error: true } : {}) };
      }),
    );
    messages.push({ role: "user", content: results });
    if (i === 15) answer = "Ich habe zu viele Schritte gebraucht. Bitte stelle die Frage genauer.";
  }

  const now = new Date().toISOString();
  const title = conv?.title ?? input.message.replace(/\s+/g, " ").slice(0, 80);
  if (conv) ctx.db.run("UPDATE assistant_conversations SET messages_json = ?, updated_at = ? WHERE id = ?", JSON.stringify(messages), now, conv.id);
  else conv = ctx.db.insert<ConversationRow>("assistant_conversations", { employee_id: a.employeeId, location_id: a.locationId, title, messages, created_at: now, updated_at: now });
  return { conversationId: conv!.id, title, answer, tools: [...new Set(toolsUsed)].map((n) => ({ name: n, label: toolLabel(n) })) };
}

/** Conversation as shown in the app: user questions and assistant answers with the tools used. */
export function conversationTranscript(ctx: Ctx, id: string, employeeId: string) {
  const conv = ctx.db.get<ConversationRow>("SELECT * FROM assistant_conversations WHERE id = ? AND employee_id = ?", id, employeeId);
  if (!conv) throw notFound("conversation");
  const turns: { role: "user" | "assistant"; text: string; tools?: string[] }[] = [];
  for (const m of conv.messages) {
    const blocks = typeof m.content === "string" ? [{ type: "text", text: m.content }] : (m.content as { type: string; text?: string; name?: string }[]);
    if (m.role === "user") {
      const texts = blocks.filter((b) => b.type === "text").map((b) => b.text ?? "");
      if (texts.length) turns.push({ role: "user", text: texts.filter((t) => !t.startsWith("[Context]")).join("\n") });
    } else {
      const last = turns.at(-1);
      const cur = last?.role === "assistant" ? last : (turns.push({ role: "assistant", text: "", tools: [] }), turns.at(-1)!);
      for (const b of blocks) {
        if (b.type === "tool_use" || b.type === "server_tool_use") cur.tools!.push(toolLabel(b.name ?? ""));
      }
      // the final text of a turn is what the user sees
      const text = blocks.filter((b) => b.type === "text").map((b) => b.text ?? "").join("\n").trim();
      if (text) cur.text = text;
    }
  }
  for (const t of turns) if (t.tools) t.tools = [...new Set(t.tools)];
  return { id: conv.id, title: conv.title, updated_at: conv.updated_at, turns };
}

/** Suggested questions for the start screen. */
export function suggestions(ctx: Ctx, locationId: string) {
  const ev = upcomingEvents(ctx, 30, locationId)[0];
  const base = [
    "Wie bereiten wir uns optimal auf das kommende Wochenende vor (Personal, Einkauf, Prep)?",
    "Welche Gerichte und Getränke haben die beste und die schlechteste Marge, und was sollten wir an der Karte ändern?",
    "Plane ein Live-Musik-Event an einem ruhigen Wochentag im nächsten Monat inklusive Kalkulation.",
    "Welche Gastro-Trends und lokalen Events in unserer Stadt sollten wir in den nächsten Wochen nutzen?",
    "Wie entwickeln sich Umsatz, Gäste und Durchschnittsbon im Vergleich zum Vormonat?",
    "An welchen Tagen und Uhrzeiten sind wir über- oder unterbesetzt?",
  ];
  if (ev) base.unshift(`Was müssen wir für „${ev.name}" noch erledigen, und rechnet sich das Event?`);
  return base.slice(0, 6);
}
