import type { Ctx } from "../context.js";
import { getIntegration } from "../integrations/config.js";
import { availability, createReservation, localToIso, pacingAllows, suggestTables, updateReservation } from "./reservations.js";

/**
 * Reserve with Google: booking server (API v3) and data feeds. Google calls these
 * endpoints with HTTP Basic auth; merchant_id is our location id, the only service is
 * "table". Activation requires onboarding in the Actions Center.
 */

type Slot = { merchant_id: string; service_id: string; start_sec: number | string; duration_sec: number | string; resources?: { party_size?: number } };
type UserInfo = { user_id?: string; given_name?: string; family_name?: string; telephone?: string; email?: string };

const DURATION = 120 * 60;

function bookingFrom(r: { id: string; location_id: string; starts_at: string; duration_minutes: number; party_size: number; status: string; name: string; phone: string | null; email: string | null; external_ref: string | null }) {
  const [given, ...family] = r.name.split(" ");
  return {
    booking_id: r.id,
    slot: { merchant_id: r.location_id, service_id: "table", start_sec: Math.floor(new Date(r.starts_at).getTime() / 1000), duration_sec: r.duration_minutes * 60, resources: { party_size: r.party_size } },
    user_information: { user_id: r.external_ref ?? undefined, given_name: given, family_name: family.join(" "), telephone: r.phone ?? undefined, email: r.email ?? undefined },
    status: r.status === "cancelled" ? "CANCELED" : r.status === "no_show" ? "NO_SHOW" : "CONFIRMED",
    payment_information: { prepayment_status: "PREPAYMENT_NOT_PROVIDED" },
  };
}

export function healthCheck() {
  return { status: "ok" };
}

export function batchAvailabilityLookup(ctx: Ctx, body: { merchant_id: string; slot_time: { service_id: string; start_sec: string | number; duration_sec?: string | number; resource_ids?: { party_size?: number } }[] }) {
  return {
    slot_time_availability: (body.slot_time ?? []).map((st) => {
      const startsAt = new Date(Number(st.start_sec) * 1000).toISOString();
      const party = st.resource_ids?.party_size ?? 2;
      const ok = new Date(startsAt) > new Date() && pacingAllows(ctx, body.merchant_id, startsAt, party) && !!suggestTables(ctx, body.merchant_id, party, startsAt, Number(st.duration_sec ?? DURATION) / 60);
      return { slot_time: st, available: ok };
    }),
  };
}

export function createBooking(ctx: Ctx, body: { slot: Slot; user_information?: UserInfo; idempotency_token?: string; additional_request?: string }) {
  if (body.idempotency_token) {
    const existing = ctx.db.get<Parameters<typeof bookingFrom>[0]>("SELECT * FROM reservations WHERE source = 'google' AND notes LIKE ?", `%[g:${body.idempotency_token}]%`);
    if (existing) return { booking: bookingFrom(existing) };
  }
  const u = body.user_information ?? {};
  try {
    const r = createReservation(ctx, {
      locationId: body.slot.merchant_id, source: "google", externalRef: u.user_id ?? null,
      name: [u.given_name, u.family_name].filter(Boolean).join(" ") || "Google", phone: u.telephone ?? null, email: u.email ?? null,
      partySize: body.slot.resources?.party_size ?? 2, startsAt: new Date(Number(body.slot.start_sec) * 1000).toISOString(),
      durationMinutes: Math.round(Number(body.slot.duration_sec ?? DURATION) / 60),
      notes: [body.additional_request, body.idempotency_token ? `[g:${body.idempotency_token}]` : null].filter(Boolean).join(" ") || null,
    }) as Parameters<typeof bookingFrom>[0];
    return { booking: bookingFrom(r) };
  } catch {
    return { booking_failure: { cause: "SLOT_UNAVAILABLE" } };
  }
}

export function updateBooking(ctx: Ctx, body: { booking: { booking_id: string; status?: string; slot?: Partial<Slot> } }) {
  const b = body.booking;
  const r = ctx.db.get<Parameters<typeof bookingFrom>[0]>("SELECT * FROM reservations WHERE id = ? AND source = 'google'", b.booking_id);
  if (!r) return { booking_failure: { cause: "BOOKING_NOT_FOUND" } };
  try {
    const patch: Parameters<typeof updateReservation>[2] = {};
    if (b.status === "CANCELED") patch.status = "cancelled";
    if (b.slot?.start_sec) patch.startsAt = new Date(Number(b.slot.start_sec) * 1000).toISOString();
    if (b.slot?.resources?.party_size) patch.partySize = b.slot.resources.party_size;
    const updated = updateReservation(ctx, r.id, patch) as Parameters<typeof bookingFrom>[0];
    return { booking: bookingFrom(updated) };
  } catch {
    return { booking_failure: { cause: "SLOT_UNAVAILABLE" } };
  }
}

export function getBookingStatus(ctx: Ctx, body: { booking_id: string }) {
  const r = ctx.db.get<Parameters<typeof bookingFrom>[0]>("SELECT * FROM reservations WHERE id = ? AND source = 'google'", body.booking_id);
  if (!r) return { booking_failure: { cause: "BOOKING_NOT_FOUND" } };
  return { booking_id: r.id, booking_status: bookingFrom(r).status, prepayment_status: "PREPAYMENT_NOT_PROVIDED" };
}

export function listBookings(ctx: Ctx, body: { user_id: string }) {
  return { bookings: ctx.db.all<Parameters<typeof bookingFrom>[0]>("SELECT * FROM reservations WHERE source = 'google' AND external_ref = ? ORDER BY starts_at DESC LIMIT 100", body.user_id).map(bookingFrom) };
}

/** Merchant, service and availability feeds for the Actions Center (uploaded via SFTP or fetched). */
export function feeds(ctx: Ctx, days = 30) {
  const now = Math.floor(Date.now() / 1000);
  const locations = ctx.db.all<{ id: string; name: string; street: string | null; zip: string | null; city: string | null; country: string | null; phone: string | null; kind: string }>("SELECT * FROM locations WHERE active = 1 AND kind != 'retail'");
  const merchants = locations.map((l) => ({ merchant_id: l.id, name: l.name, telephone: l.phone ?? undefined, category: "restaurant", geo: { address: { street_address: l.street, postal_code: l.zip, locality: l.city, country: l.country === "DEU" ? "DE" : l.country } } }));
  const services = locations.map((l) => ({ merchant_id: l.id, service_id: "table", name: "Tischreservierung", localized_service_name: { value: "Tischreservierung" }, prepayment_type: "NOT_SUPPORTED" }));
  const availabilityFeed: unknown[] = [];
  for (const l of locations) {
    for (let d = 0; d < days; d++) {
      const date = new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);
      for (const party of [2, 4, 6]) {
        for (const slot of availability(ctx, l.id, date, party).filter((s) => s.available)) {
          availabilityFeed.push({ merchant_id: l.id, service_id: "table", start_sec: Math.floor(new Date(localToIso(date, slot.time)).getTime() / 1000), duration_sec: DURATION, spots_open: 1, spots_total: 1, resources: { party_size: party } });
        }
      }
    }
  }
  const metadata = (n: number) => ({ processing_instruction: "PROCESS_AS_COMPLETE", shard_number: 0, total_shards: 1, nonce: now, generation_timestamp: now, count: n });
  return {
    merchants: { metadata: metadata(merchants.length), merchant: merchants },
    services: { metadata: metadata(services.length), service: services },
    availability: { metadata: metadata(availabilityFeed.length), service_availability: [{ availability: availabilityFeed }] },
    partner: getIntegration(ctx.db, "google_reserve").partnerId ?? null,
  };
}
