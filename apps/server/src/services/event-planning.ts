import type { Ctx } from "../context.js";
import { notFound } from "../errors.js";
import { forecastRange, locationProfile, productDemandFor, todayLocal } from "./forecast.js";

/**
 * Event planning: own events (live music, tastings, private parties, catering) and local
 * events that change demand (match days, city festivals, fairs). For an event the plan shows
 * staff per hour, a purchase list from the menu and recipes, a cost/margin estimate, the
 * to-do list with due dates and, afterwards, the actual result from the POS.
 */

export type EventKind = "own_event" | "private_party" | "catering" | "local_event" | "sports" | "festival" | "fair" | "promotion" | "closure";

export interface EventTask {
  id: string;
  text: string;
  /** days before the start of the event */
  dueDays: number;
  done?: boolean;
}

export interface BusinessEvent {
  id: string;
  location_id: string | null;
  name: string;
  kind: EventKind;
  status: "idea" | "planned" | "confirmed" | "done" | "cancelled";
  starts_at: string;
  ends_at: string;
  expected_guests: number | null;
  impact_percent: number | null;
  ticket_price: number;
  budget: number;
  menu: { productId: string; perGuest: number }[];
  tasks: EventTask[];
  notes: string | null;
}

const task = (text: string, dueDays: number): EventTask => ({ id: crypto.randomUUID(), text, dueDays });

/** Default to-do list per event type (editable afterwards). */
export function defaultTasks(kind: EventKind): EventTask[] {
  switch (kind) {
    case "own_event":
      return [
        task("Konzept, Zielgruppe und Preis festlegen", 28), task("Künstler/Partner buchen und Vertrag", 21), task("Ankündigung: Social Media, Newsletter, Aushang", 14),
        task("Menü/Getränkekarte für das Event festlegen", 10), task("Personal einplanen und Schichten veröffentlichen", 7), task("Ware bestellen (Einkaufsliste)", 5),
        task("GEMA/Genehmigungen prüfen", 7), task("Mise en place und Vorbereitung", 1), task("Aufbau, Deko, Technik-Check", 0), task("Nachbereitung: Ergebnis prüfen, Feedback", -1),
      ];
    case "private_party":
    case "catering":
      return [
        task("Angebot erstellen und Anzahlung vereinbaren", 21), task("Menü und Getränkepauschale abstimmen", 14), task("Allergien und Sonderwünsche erfassen", 7),
        task("Personal einplanen", 7), task("Ware bestellen (Einkaufsliste)", 4), task("Finale Gästezahl bestätigen lassen", 3), task("Vorbereitung und Aufbau", 0), task("Schlussrechnung stellen", -1),
      ];
    case "sports":
    case "festival":
    case "fair":
    case "local_event":
      return [task("Zusatzpersonal einplanen", 7), task("Mehrbedarf bestellen (Getränke, Snacks)", 4), task("Aktion/Angebot für den Tag festlegen", 5), task("Reservierungen und Tischplan prüfen", 1)];
    case "promotion":
      return [task("Aktion im Kassensystem anlegen", 7), task("Bewerben (Social Media, Aushang)", 5), task("Ware für Mehrbedarf bestellen", 3)];
    default:
      return [];
  }
}

/** Status of each task: overdue / due / later. */
export function taskSchedule(e: Pick<BusinessEvent, "starts_at" | "tasks">, today = todayLocal()) {
  return e.tasks.map((t) => {
    const due = new Date(new Date(`${e.starts_at.slice(0, 10)}T00:00:00Z`).getTime() - t.dueDays * 86_400_000).toISOString().slice(0, 10);
    return { ...t, due_date: due, state: t.done ? "done" : due < today ? "overdue" : due === today ? "due" : "open" };
  });
}

export function getEvent(ctx: Ctx, id: string): BusinessEvent {
  const e = ctx.db.byId<BusinessEvent>("business_events", id);
  if (!e) throw notFound("event");
  return e;
}

const hoursBetween = (a: string, b: string) => Math.max(1, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 3600_000));

/** Full plan for an event. */
export async function eventPlan(ctx: Ctx, id: string) {
  const e = getEvent(ctx, id);
  const locationId = e.location_id ?? ctx.db.get<{ id: string }>("SELECT id FROM locations WHERE active = 1 ORDER BY kind = 'retail', name LIMIT 1")?.id;
  if (!locationId) throw notFound("location");
  const date = e.starts_at.slice(0, 10);
  const days = Math.min(31, Math.max(1, Math.round((new Date(`${e.ends_at.slice(0, 10)}T00:00:00Z`).getTime() - new Date(`${date}T00:00:00Z`).getTime()) / 86_400_000) + 1));
  const forecast = await forecastRange(ctx, { locationId, from: date, days });
  const profile = locationProfile(ctx, locationId);
  const guests = e.expected_guests ?? 0;
  const duration = hoursBetween(e.starts_at, e.ends_at);

  // staff for the event's own guests, on top of normal service
  const ratios = profile.staffing;
  const staff = guests
    ? { service: Math.max(1, Math.ceil(guests / (ratios.guestsPerServer * 1.5))), bar: Math.ceil(guests / (ratios.ordersPerBartender * 1.2)), kitchen: e.menu.length ? Math.max(1, Math.ceil(guests / (ratios.ordersPerCook * 2))) : 0 }
    : { service: 0, bar: 0, kitchen: 0 };
  const staffTotal = staff.service + staff.bar + staff.kitchen;
  const wage = ctx.db.get<{ w: number | null }>("SELECT AVG(hourly_wage) AS w FROM employees WHERE active = 1 AND hourly_wage > 0")?.w ?? 1400;
  // one hour set-up and one hour clean-up per person
  const staffHours = staffTotal * (duration + 2);
  const labourCost = Math.round(staffHours * wage);

  // purchasing: menu quantities (+ normal demand of the day for context)
  const menuQty = e.menu.map((m) => ({ productId: m.productId, quantity: Math.ceil(m.perGuest * guests * 10) / 10 }));
  const menuOnly = productDemandFor(ctx, locationId, [], menuQty);
  const withNormal = productDemandFor(ctx, locationId, forecast.days, menuQty);
  const menuLines = menuQty.map((m) => {
    const p = ctx.db.get<{ name: string; price: number; cost: number; unit: string }>("SELECT name, price, cost, unit FROM products WHERE id = ?", m.productId);
    return { product_id: m.productId, name: p?.name ?? "?", unit: p?.unit ?? "", quantity: m.quantity, price: p?.price ?? 0, revenue: Math.round((p?.price ?? 0) * m.quantity), cost: Math.round((p?.cost ?? 0) * m.quantity) };
  });
  const recipeCost = menuOnly.ingredients.reduce((a, i) => a + i.quantity * i.unit_cost, 0);
  const menuCost = Math.max(Math.round(recipeCost), menuLines.reduce((a, l) => a + l.cost, 0));
  const ticketRevenue = (e.ticket_price ?? 0) * guests;
  const menuRevenue = menuLines.reduce((a, l) => a + l.revenue, 0);
  const revenue = ticketRevenue + menuRevenue;
  const costs = menuCost + labourCost + (e.budget ?? 0);

  // actual result once the event has started
  const actual = new Date(e.starts_at) <= new Date()
    ? ctx.db.get<{ orders: number; revenue: number; guests: number }>(
        `SELECT COUNT(*) AS orders, COALESCE(SUM(total), 0) AS revenue, COALESCE(SUM(guests), 0) AS guests FROM orders
          WHERE location_id = ? AND status IN ('paid', 'partially_refunded') AND training = 0 AND closed_at >= ? AND closed_at < ?`,
        locationId, new Date(e.starts_at).toISOString(), new Date(new Date(e.ends_at).getTime() + 3600_000).toISOString(),
      )
    : null;

  return {
    event: { ...e, location_id: locationId },
    duration_hours: duration,
    forecast: forecast.days.map((d) => ({ date: d.date, revenue: d.revenue, low: d.low, high: d.high, guests: d.guests, weather: d.weather, calendar: d.calendar, factors: d.factors, reservations: d.reservations })),
    staffing: { ...staff, total: staffTotal, staff_hours: staffHours, labour_cost: labourCost, note: "Zusätzlich zur normalen Besetzung; je 1 Std. Auf- und Abbau eingerechnet." },
    menu: menuLines,
    purchasing: { event_only: menuOnly.ingredients, including_normal_demand: withNormal.ingredients.filter((i) => i.shortfall > 0) },
    economics: { ticket_revenue: ticketRevenue, menu_revenue: menuRevenue, revenue, menu_cost: menuCost, labour_cost: labourCost, other_costs: e.budget ?? 0, costs, margin: revenue - costs, margin_percent: revenue ? Math.round(((revenue - costs) / revenue) * 1000) / 10 : null, break_even_guests: guests && revenue ? Math.ceil(costs / (revenue / guests)) : null },
    tasks: taskSchedule(e),
    actual,
  };
}

/** Upcoming events with open/overdue task counts (briefing, assistant). */
export function upcomingEvents(ctx: Ctx, days = 30, locationId?: string) {
  const today = todayLocal();
  const until = new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const rows = ctx.db.all<BusinessEvent>(
    `SELECT * FROM business_events WHERE status NOT IN ('cancelled', 'done') AND ends_at >= ? AND starts_at <= ? ${locationId ? "AND (location_id IS NULL OR location_id = ?)" : ""} ORDER BY starts_at`,
    today, `${until}T23:59:59`, ...(locationId ? [locationId] : []),
  );
  return rows.map((e) => {
    const tasks = taskSchedule(e, today);
    return { id: e.id, name: e.name, kind: e.kind, status: e.status, starts_at: e.starts_at, ends_at: e.ends_at, expected_guests: e.expected_guests, impact_percent: e.impact_percent, location_id: e.location_id, open_tasks: tasks.filter((t) => t.state !== "done").length, overdue_tasks: tasks.filter((t) => t.state === "overdue").map((t) => t.text) };
  });
}
