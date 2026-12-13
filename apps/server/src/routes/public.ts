import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context.js";
import { badRequest, conflict, notFound } from "../errors.js";
import { onlineOrderSlotFree } from "../services/gastro.js";
import * as orders from "../services/orders.js";
import * as reservations from "../services/reservations.js";
import { body, param, query } from "./util.js";

/**
 * Public, unauthenticated endpoints for guests:
 *  - QR code ordering at the table (/api/public/table/:token)
 *  - online ordering for pickup/delivery (/api/public/locations/:id/...)
 *  - online table reservations
 * Guest actions run as a virtual "guest" user with only the permission to sell.
 */
const GUEST = { sub: "guest", perms: ["pos.sell"] };

export function registerPublicRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const pub = { config: { public: true } };

  function menu(locationId: string, type: orders.OrderType) {
    const products = db.all<{ id: string; price: number; takeaway_price: number | null; vat_in_house: number; vat_takeaway: number }>(
      `SELECT p.id, p.name, p.description, p.category_id, p.price, p.takeaway_price, p.image_url, p.allergens_json, p.tags_json, p.sold_out, p.kind, p.vat_in_house, p.vat_takeaway, p.parent_id
         FROM products p LEFT JOIN product_location_prices plp ON plp.product_id = p.id AND plp.location_id = ?
        WHERE p.active = 1 AND p.available_online = 1 AND p.kind NOT IN ('ingredient', 'gift_card') AND COALESCE(plp.available, 1) = 1 ORDER BY p.sort, p.name`,
      locationId,
    );
    return {
      categories: db.all("SELECT id, name, parent_id, color, sort FROM categories WHERE visible_online = 1 ORDER BY sort, name"),
      products: products.map((p) => ({ ...p, price: orders.resolvePrice(db, p as never, locationId, type) })),
      modifierGroups: db.all("SELECT * FROM modifier_groups ORDER BY sort"),
      modifiers: db.all("SELECT id, group_id, name, price, is_default, sort FROM modifiers WHERE active = 1 ORDER BY sort"),
      productModifierGroups: db.all("SELECT * FROM product_modifier_groups ORDER BY sort"),
    };
  }

  /** Guest orders are booked on the location's first live register so the TSE transaction starts with the order. */
  function guestRegister(locationId: string) {
    return db.get<{ id: string }>("SELECT id FROM registers WHERE location_id = ? AND active = 1 AND training_mode = 0 ORDER BY name LIMIT 1", locationId)?.id ?? null;
  }

  function tableByToken(token: string) {
    const t = db.get<{ id: string; name: string; location_id: string; location_name: string }>(
      "SELECT t.id, t.name, f.location_id, l.name AS location_name FROM tables t JOIN floors f ON f.id = t.floor_id JOIN locations l ON l.id = f.location_id WHERE t.qr_token = ? AND t.active = 1",
      token,
    );
    if (!t) throw notFound("table");
    return t;
  }

  const guestLines = z
    .array(z.object({ productId: z.string(), quantity: z.number().int().min(1).max(50), modifierIds: z.array(z.string()).optional(), note: z.string().max(200).nullish() }))
    .min(1)
    .max(100);

  // ---- QR table ordering ----
  app.get("/api/public/table/:token", pub, async (req) => {
    const t = tableByToken(param(req, "token"));
    const open = db.get<{ id: string }>("SELECT id FROM orders WHERE table_id = ? AND status = 'open'", t.id);
    const settings = db.getSetting<{ autoSend?: boolean; allowPayAtTable?: boolean }>("online_ordering", {});
    return { table: { name: t.name, location: t.location_name }, menu: menu(t.location_id, "dine_in"), order: open ? publicOrder(open.id) : null, settings };
  });

  app.post("/api/public/table/:token/order", pub, async (req) => {
    const t = tableByToken(param(req, "token"));
    const b = body(z.object({ lines: guestLines, guestName: z.string().max(60).optional() }), req.body);
    const settings = db.getSetting<{ autoSend?: boolean }>("online_ordering", { autoSend: true });
    let open = db.get<{ id: string }>("SELECT id FROM orders WHERE table_id = ? AND status = 'open'", t.id);
    if (!open) open = orders.createOrder(ctx, { locationId: t.location_id, registerId: guestRegister(t.location_id), tableId: t.id, type: "dine_in", source: "qr", name: b.guestName ?? null }, null);
    await orders.addLines(ctx, open.id, b.lines, GUEST);
    if (settings.autoSend !== false) await orders.sendToKitchen(ctx, open.id);
    return publicOrder(open.id);
  });

  app.post("/api/public/table/:token/call", pub, async (req) => {
    const t = tableByToken(param(req, "token"));
    const b = body(z.object({ reason: z.enum(["waiter", "bill", "water"]).default("waiter") }), req.body);
    ctx.events.publish({ type: "table.call_waiter", locationId: t.location_id, tableId: t.id, tableName: t.name, reason: b.reason });
    return { ok: true };
  });

  // ---- Online ordering (pickup / delivery) ----
  app.get("/api/public/locations", pub, async () => db.all("SELECT id, name, street, zip, city, phone, opening_hours_json FROM locations WHERE active = 1"));
  app.get("/api/public/locations/:id/menu", pub, async (req) => {
    const type = (query(req).type as orders.OrderType) ?? "takeaway";
    return menu(param(req, "id"), type);
  });
  app.post("/api/public/locations/:id/orders", pub, async (req, reply) => {
    const b = body(
      z.object({
        type: z.enum(["takeaway", "delivery"]),
        name: z.string().min(1).max(80),
        phone: z.string().min(5).max(30),
        email: z.string().email().optional(),
        pickupAt: z.string().optional(),
        deliveryAddress: z.string().max(300).optional(),
        note: z.string().max(500).optional(),
        lines: guestLines,
      }),
      req.body,
    );
    if (b.type === "delivery" && !b.deliveryAddress) throw badRequest("Delivery address required");
    const locationId = param(req, "id");
    if (!db.byId("locations", locationId)) throw notFound("location");
    if (!onlineOrderSlotFree(ctx, locationId, b.pickupAt)) throw conflict("This time slot is fully booked. Please choose a later time.");
    const customer = db.get<{ id: string }>("SELECT id FROM customers WHERE phone = ? OR (email = ? AND email IS NOT NULL)", b.phone, b.email ?? null);
    const order = orders.createOrder(ctx, { locationId, registerId: guestRegister(locationId), type: b.type, source: "online", name: b.name, customerEmail: b.email ?? null, customerPhone: b.phone, note: [b.phone, b.note].filter(Boolean).join(" | "), pickupAt: b.pickupAt ?? null, deliveryAddress: b.deliveryAddress ?? null, customerId: customer?.id ?? null }, null);
    await orders.addLines(ctx, order.id, b.lines, GUEST);
    await orders.sendToKitchen(ctx, order.id);
    reply.code(201);
    return publicOrder(order.id);
  });
  app.get("/api/public/orders/:id", pub, async (req) => publicOrder(param(req, "id")));

  // ---- Online reservations ----
  app.get("/api/public/locations/:id/availability", pub, async (req) => {
    const q = query(req);
    if (!q.date) throw badRequest("date required");
    return reservations.availability(ctx, param(req, "id"), q.date, Number(q.party_size ?? 2));
  });
  app.post("/api/public/locations/:id/reservations", pub, async (req, reply) => {
    const b = body(z.object({ name: z.string().min(1).max(80), phone: z.string().min(5).max(30), email: z.string().email().optional(), partySize: z.number().int().min(1).max(30), date: z.string(), time: z.string().regex(/^\d{2}:\d{2}$/), notes: z.string().max(500).optional() }), req.body);
    const r = reservations.createReservation(ctx, {
      locationId: param(req, "id"), name: b.name, phone: b.phone, email: b.email, partySize: b.partySize,
      startsAt: reservations.localToIso(b.date, b.time), notes: b.notes, source: "online",
    }) as { id: string; starts_at: string; party_size: number; status: string };
    reply.code(201);
    return { id: r.id, startsAt: r.starts_at, partySize: r.party_size, status: r.status };
  });

  function publicOrder(id: string) {
    const o = orders.getOrder(ctx, id);
    return {
      id: o.id,
      number: o.number,
      status: o.status,
      total: o.total,
      due: o.due,
      lines: o.lines.filter((l) => l.status !== "voided").map((l) => ({ name: l.name, quantity: l.quantity, total: l.total, status: l.status, modifiers: l.modifiers.map((m) => m.name) })),
    };
  }
}
