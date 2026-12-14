import type { Ctx } from "../context.js";
import { badRequest, conflict, notFound } from "../errors.js";

export interface ReservationInput {
  locationId: string;
  name: string;
  phone?: string | null;
  email?: string | null;
  partySize: number;
  startsAt: string;
  durationMinutes?: number;
  tableIds?: string[];
  notes?: string | null;
  customerId?: string | null;
  source?: "pos" | "online" | "phone" | "walk_in" | "google";
  externalRef?: string | null;
  status?: string;
  deposit?: number;
  tags?: string[];
}

interface TableRow {
  id: string;
  name: string;
  seats: number;
  floor_id: string;
}

const ACTIVE = "('booked', 'confirmed', 'arrived', 'seated')";

function overlapping(ctx: Ctx, locationId: string, start: Date, minutes: number, excludeId?: string) {
  const end = new Date(start.getTime() + minutes * 60_000);
  return ctx.db
    .all<{ id: string; starts_at: string; duration_minutes: number; table_ids: string[] }>(
      `SELECT id, starts_at, duration_minutes, table_ids_json FROM reservations WHERE location_id = ? AND status IN ${ACTIVE} AND id != ?`,
      locationId,
      excludeId ?? "",
    )
    .filter((r) => {
      const s = new Date(r.starts_at);
      const e = new Date(s.getTime() + r.duration_minutes * 60_000);
      return s < end && e > start;
    });
}

function reservableTables(ctx: Ctx, locationId: string): TableRow[] {
  return ctx.db.all<TableRow>(
    "SELECT t.id, t.name, t.seats, t.floor_id FROM tables t JOIN floors f ON f.id = t.floor_id WHERE f.location_id = ? AND t.active = 1 AND t.reservable = 1 ORDER BY t.seats",
    locationId,
  );
}

/**
 * Finds the best table (or a combination of two tables on the same floor) for a party.
 * Picks the smallest fitting option to keep large tables free.
 */
export function suggestTables(ctx: Ctx, locationId: string, partySize: number, startsAt: string, durationMinutes = 120, excludeId?: string): string[] | null {
  const busy = new Set(overlapping(ctx, locationId, new Date(startsAt), durationMinutes, excludeId).flatMap((r) => r.table_ids));
  const free = reservableTables(ctx, locationId).filter((t) => !busy.has(t.id));
  const single = free.find((t) => t.seats >= partySize);
  if (single) return [single.id];
  let best: [TableRow, TableRow] | null = null;
  for (let i = 0; i < free.length; i++)
    for (let j = i + 1; j < free.length; j++) {
      const a = free[i], b = free[j];
      if (a.floor_id !== b.floor_id || a.seats + b.seats < partySize) continue;
      if (!best || a.seats + b.seats < best[0].seats + best[1].seats) best = [a, b];
    }
  return best ? best.map((t) => t.id) : null;
}

/** Time slots for online booking on a given day. */
export function availability(ctx: Ctx, locationId: string, date: string, partySize: number) {
  const settings = ctx.db.getSetting<{ slotMinutes: number; durationMinutes: number; from: string; to: string; maxPartySize: number }>("reservations", {
    slotMinutes: 30,
    durationMinutes: 120,
    from: "11:30",
    to: "21:30",
    maxPartySize: 12,
  });
  if (partySize > settings.maxPartySize) return [];
  const slots: { time: string; available: boolean }[] = [];
  const [fh, fm] = settings.from.split(":").map(Number);
  const [th, tm] = settings.to.split(":").map(Number);
  for (let m = fh * 60 + fm; m <= th * 60 + tm; m += settings.slotMinutes) {
    const time = `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;
    const startsAt = localToIso(date, time);
    const ok = new Date(startsAt) > new Date() && pacingAllows(ctx, locationId, startsAt, partySize) && !!suggestTables(ctx, locationId, partySize, startsAt, settings.durationMinutes);
    slots.push({ time, available: ok });
  }
  return slots;
}

/**
 * Table pacing: at most `pacing_covers` guests may start in the same 15 minute slot,
 * so the kitchen is not hit by all tables at once (0 = unlimited).
 */
export function pacingAllows(ctx: Ctx, locationId: string, startsAt: string, partySize: number, excludeId?: string): boolean {
  const loc = ctx.db.byId<{ pacing_covers: number }>("locations", locationId);
  if (!loc?.pacing_covers) return true;
  const t = new Date(startsAt).getTime();
  const slotStart = new Date(t - (t % (15 * 60_000))).toISOString();
  const slotEnd = new Date(t - (t % (15 * 60_000)) + 15 * 60_000).toISOString();
  const covers = ctx.db.get<{ n: number }>(
    `SELECT COALESCE(SUM(party_size), 0) AS n FROM reservations WHERE location_id = ? AND status IN ${ACTIVE} AND starts_at >= ? AND starts_at < ? AND id != ?`,
    locationId, slotStart, slotEnd, excludeId ?? "",
  )!.n;
  return covers + partySize <= loc.pacing_covers;
}

/** Interprets date + time as Europe/Berlin wall clock time. */
export function localToIso(date: string, time: string, timeZone = "Europe/Berlin"): string {
  const guess = new Date(`${date}T${time}:00Z`);
  const local = new Date(guess.toLocaleString("en-US", { timeZone }));
  const offset = local.getTime() - new Date(guess.toLocaleString("en-US", { timeZone: "UTC" })).getTime();
  return new Date(guess.getTime() - offset).toISOString();
}

export function createReservation(ctx: Ctx, input: ReservationInput) {
  if (input.partySize < 1) throw badRequest("Party size must be at least 1");
  const duration = input.durationMinutes ?? 120;
  let tableIds = input.tableIds ?? [];
  if ((input.source === "online" || input.source === "google") && !pacingAllows(ctx, input.locationId, input.startsAt, input.partySize)) throw conflict("This time is fully booked");
  if (!tableIds.length && input.status !== "waitlist") {
    tableIds = suggestTables(ctx, input.locationId, input.partySize, input.startsAt, duration) ?? [];
    if (!tableIds.length && (input.source === "online" || input.source === "google")) throw conflict("No table available at this time");
  } else if (tableIds.length) {
    const busy = new Set(overlapping(ctx, input.locationId, new Date(input.startsAt), duration).flatMap((r) => r.table_ids));
    if (tableIds.some((t) => busy.has(t))) throw conflict("Table is already reserved at this time");
  }
  let customerId = input.customerId ?? null;
  if (!customerId && (input.email || input.phone)) {
    customerId = ctx.db.get<{ id: string }>("SELECT id FROM customers WHERE (email = ? AND email IS NOT NULL) OR (phone = ? AND phone IS NOT NULL) LIMIT 1", input.email ?? null, input.phone ?? null)?.id ?? null;
  }
  const r = ctx.db.insert<{ id: string }>("reservations", {
    location_id: input.locationId, customer_id: customerId, name: input.name, phone: input.phone, email: input.email,
    party_size: input.partySize, starts_at: input.startsAt, duration_minutes: duration, table_ids: tableIds,
    status: input.status ?? "booked", source: input.source ?? "pos", external_ref: input.externalRef ?? null, deposit: input.deposit ?? 0, notes: input.notes, tags: input.tags ?? [],
  });
  ctx.events.publish({ type: "reservation.updated", locationId: input.locationId, reservationId: r.id });
  ctx.events.domain("reservation.created", { id: r.id, locationId: input.locationId, partySize: input.partySize, startsAt: input.startsAt, source: input.source ?? "pos" });
  return ctx.db.byId("reservations", r.id);
}

export function updateReservation(ctx: Ctx, id: string, patch: Partial<ReservationInput> & { status?: string }) {
  const r = ctx.db.byId<{ location_id: string; starts_at: string; duration_minutes: number; party_size: number }>("reservations", id);
  if (!r) throw notFound("reservation");
  if (patch.tableIds?.length) {
    const busy = new Set(overlapping(ctx, r.location_id, new Date(patch.startsAt ?? r.starts_at), patch.durationMinutes ?? r.duration_minutes, id).flatMap((x) => x.table_ids));
    if (patch.tableIds.some((t) => busy.has(t))) throw conflict("Table is already reserved at this time");
  }
  ctx.db.update("reservations", id, {
    name: patch.name, phone: patch.phone, email: patch.email, party_size: patch.partySize, starts_at: patch.startsAt,
    duration_minutes: patch.durationMinutes, table_ids: patch.tableIds, notes: patch.notes, status: patch.status, tags: patch.tags, deposit: patch.deposit,
  });
  ctx.events.publish({ type: "reservation.updated", locationId: r.location_id, reservationId: id });
  ctx.events.domain("reservation.updated", { id, locationId: r.location_id, status: patch.status });
  return ctx.db.byId("reservations", id);
}

export function listReservations(ctx: Ctx, locationId: string, from: string, to: string) {
  return ctx.db.all(
    `SELECT r.*, c.visit_count, c.allergies, c.notes AS customer_notes FROM reservations r LEFT JOIN customers c ON c.id = r.customer_id
      WHERE r.location_id = ? AND r.starts_at >= ? AND r.starts_at < ? ORDER BY r.starts_at`,
    locationId,
    from,
    to,
  );
}
