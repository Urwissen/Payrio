import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { parseScan, priceOrder, splitByAmounts, splitBySeat, splitEqual, tipSuggestions } from "@payrio/core";
import type { Ctx } from "../context.js";
import { requirePermission } from "../auth.js";
import { badRequest, notFound } from "../errors.js";
import * as orders from "../services/orders.js";
import * as kitchen from "../services/kitchen.js";
import { buildReceiptData, printInterimBill, printReceipt } from "../services/printing.js";
import { terminalFor } from "../services/terminal.js";
import { body, param, query, user } from "./util.js";
import { renderReceiptText } from "@payrio/core";

const discount = z.union([
  z.object({ type: z.literal("percent"), value: z.number().min(0).max(100), reason: z.string().optional() }),
  z.object({ type: z.literal("amount"), value: z.number().int().min(0), reason: z.string().optional() }),
]);
const orderType = z.enum(["dine_in", "takeaway", "delivery", "retail", "online"]);
const lineInput = z.object({
  productId: z.string(),
  quantity: z.number().positive().optional(),
  modifierIds: z.array(z.string()).optional(),
  note: z.string().nullish(),
  seat: z.number().int().nullish(),
  course: z.number().int().nullish(),
  price: z.number().int().optional(),
  serialNumber: z.string().nullish(),
  giftCardCode: z.string().nullish(),
  hold: z.boolean().optional(),
  discount: discount.nullish(),
  ageVerified: z.boolean().optional(),
});
const paymentMethod = z.enum(["cash", "card", "gift_card", "house_account", "voucher", "mobile", "other"]);

export function registerPosRoutes(app: FastifyInstance, ctx: Ctx) {
  const sell = { preHandler: requirePermission("pos.sell") };
  const { db } = ctx;

  // ---- Catalog for the POS (one call, cached client side for offline use) ----
  app.get("/api/pos/catalog", async (req) => {
    const locationId = query(req).location_id ?? req.user?.loc;
    const products = db.all<{ id: string; price: number }>("SELECT * FROM products WHERE active = 1 AND kind != 'ingredient' ORDER BY sort, name");
    const prices = locationId ? db.all<{ product_id: string; price: number; available: boolean }>("SELECT * FROM product_location_prices WHERE location_id = ?", locationId) : [];
    const stock = locationId ? db.all<{ product_id: string; on_hand: number }>("SELECT product_id, on_hand FROM inventory_levels WHERE location_id = ?", locationId) : [];
    return {
      categories: db.all("SELECT * FROM categories WHERE visible_pos = 1 ORDER BY sort, name"),
      products: products
        .map((p) => {
          const lp = prices.find((x) => x.product_id === p.id);
          return { ...p, price: lp?.price ?? p.price, available_here: lp ? lp.available : true, on_hand: stock.find((s) => s.product_id === p.id)?.on_hand ?? null };
        })
        .filter((p) => p.available_here),
      modifierGroups: db.all("SELECT * FROM modifier_groups ORDER BY sort, name"),
      modifiers: db.all("SELECT * FROM modifiers WHERE active = 1 ORDER BY sort, name"),
      productModifierGroups: db.all("SELECT * FROM product_modifier_groups ORDER BY sort"),
      discounts: db.all("SELECT * FROM preset_discounts WHERE active = 1"),
      generatedAt: new Date().toISOString(),
    };
  });

  /** Barcode / PLU lookup including variable weight/price labels and gift cards. */
  app.get("/api/pos/scan/:code", async (req) => {
    const code = param(req, "code");
    const parsed = parseScan(code);
    if (parsed.kind === "giftcard") return { kind: "gift_card", card: db.get("SELECT code, balance, status, expires_at FROM gift_cards WHERE code = ?", parsed.code) ?? null };
    if (parsed.kind === "variable_weight" || parsed.kind === "variable_price") {
      const product = db.get("SELECT * FROM products WHERE plu = ? AND active = 1", parsed.plu);
      if (!product) throw notFound("product");
      return parsed.kind === "variable_weight" ? { kind: "product", product, quantity: parsed.grams / 1000 } : { kind: "product", product, price: parsed.priceCents };
    }
    const product = db.get("SELECT * FROM products WHERE (barcode = ? OR sku = ? OR plu = ?) AND active = 1", code, code, code);
    if (product) return { kind: "product", product };
    const serial = db.get<{ product_id: string; serial: string; status: string }>("SELECT * FROM serial_numbers WHERE serial = ? AND status IN ('in_stock', 'returned')", code);
    if (serial) return { kind: "product", product: db.byId("products", serial.product_id), serialNumber: serial.serial };
    throw notFound("product");
  });

  // ---- Orders ----
  app.get("/api/orders", async (req) => {
    const q = query(req);
    return orders.listOrders(ctx, { locationId: q.location_id, status: q.status, tableId: q.table_id, from: q.from, to: q.to, customerId: q.customer_id, q: q.q, limit: q.limit ? Number(q.limit) : undefined, source: q.source });
  });
  app.get("/api/orders/:id", async (req) => orders.getOrder(ctx, param(req, "id")));

  app.post("/api/orders", sell, async (req, reply) => {
    const b = body(
      z.object({
        id: z.uuid().optional(), locationId: z.string().optional(), registerId: z.string().nullish(), type: orderType.optional(), tableId: z.string().nullish(), guests: z.number().int().min(0).optional(),
        name: z.string().nullish(), customerId: z.string().nullish(), note: z.string().nullish(), reservationId: z.string().nullish(), pickupAt: z.string().nullish(),
        lines: z.array(lineInput).optional(),
        // self-service kiosk and phone orders entered at the register
        source: z.enum(["pos", "kiosk", "phone"]).optional(),
      }),
      req.body,
    );
    const u = user(req);
    const locationId = b.locationId ?? u.loc;
    if (!locationId) throw badRequest("locationId required");
    const order = orders.createOrder(ctx, { ...b, locationId, registerId: b.registerId ?? u.reg ?? null }, u.sub);
    reply.code(201);
    if (b.lines?.length) return orders.addLines(ctx, order.id, b.lines, u);
    return orders.getOrder(ctx, order.id);
  });

  app.patch("/api/orders/:id", sell, async (req) => {
    const b = body(
      z.object({ guests: z.number().int().min(0).optional(), name: z.string().nullish(), note: z.string().nullish(), type: orderType.optional(), customerId: z.string().nullish(), serviceChargePercent: z.number().min(0).max(100).optional(), discount: discount.nullish(), managerPin: z.string().optional() }),
      req.body,
    );
    return orders.updateOrder(ctx, param(req, "id"), b, user(req));
  });

  app.post("/api/orders/:id/lines", sell, async (req) => orders.addLines(ctx, param(req, "id"), body(z.array(lineInput).min(1), req.body), user(req)));

  app.patch("/api/orders/:id/lines/:lineId", sell, async (req) => {
    const b = body(z.object({ quantity: z.number().positive().optional(), note: z.string().nullish(), seat: z.number().int().nullish(), course: z.number().int().nullish(), discount: discount.nullish(), hold: z.boolean().optional() }), req.body);
    return orders.updateLine(ctx, param(req, "id"), param(req, "lineId"), b, user(req));
  });

  app.post("/api/orders/:id/lines/:lineId/void", sell, async (req) => {
    const b = body(z.object({ reason: z.string().min(1), managerPin: z.string().optional() }), req.body);
    return orders.voidLine(ctx, param(req, "id"), param(req, "lineId"), b.reason, user(req), b.managerPin);
  });

  app.post("/api/orders/:id/send", sell, async (req) => {
    const b = body(z.object({ courses: z.array(z.number().int()).optional(), rush: z.boolean().optional() }), req.body);
    return orders.sendToKitchen(ctx, param(req, "id"), b);
  });
  app.post("/api/orders/:id/fire/:course", sell, async (req) => orders.fireCourse(ctx, param(req, "id"), Number(param(req, "course"))));

  app.post("/api/orders/:id/transfer", { preHandler: requirePermission("pos.transfer_table") }, async (req) => {
    const b = body(z.object({ tableId: z.string() }), req.body);
    return orders.transferTable(ctx, param(req, "id"), b.tableId, user(req));
  });
  app.post("/api/orders/:id/merge", sell, async (req) => {
    const b = body(z.object({ sourceOrderId: z.string() }), req.body);
    return orders.mergeOrders(ctx, param(req, "id"), b.sourceOrderId, user(req));
  });
  app.post("/api/orders/:id/split", sell, async (req) => {
    const b = body(z.object({ items: z.array(z.object({ lineId: z.string(), quantity: z.number().positive() })).min(1) }), req.body);
    return orders.moveLinesToNewCheck(ctx, param(req, "id"), b.items, user(req));
  });

  /** Preview of split variants (equal, by seat, by amounts) for the payment screen. */
  app.post("/api/orders/:id/split-preview", sell, async (req) => {
    const b = body(z.object({ mode: z.enum(["equal", "seat", "amounts"]), guests: z.number().int().min(1).optional(), amounts: z.array(z.number().int()).optional() }), req.body);
    const o = orders.getOrder(ctx, param(req, "id"));
    const lines = o.lines.filter((l) => l.status !== "voided").map((l) => ({ id: l.id, total: l.total, quantity: l.quantity, seat: l.seat }));
    if (b.mode === "equal") return splitEqual(lines, b.guests ?? o.guests ?? 2);
    if (b.mode === "seat") return splitBySeat(lines);
    return splitByAmounts(o.due, b.amounts ?? []);
  });

  app.post("/api/orders/:id/park", sell, async (req) => orders.parkOrder(ctx, param(req, "id"), true));
  app.post("/api/orders/:id/resume", sell, async (req) => orders.parkOrder(ctx, param(req, "id"), false));

  app.post("/api/orders/:id/loyalty", sell, async (req) => {
    const b = body(z.object({ points: z.number().int().min(0) }), req.body);
    return orders.redeemLoyalty(ctx, param(req, "id"), b.points);
  });

  app.get("/api/orders/:id/tip-suggestions", async (req) => {
    const o = orders.getOrder(ctx, param(req, "id"));
    return tipSuggestions(o.due);
  });

  app.post("/api/orders/:id/payments", sell, async (req) => {
    const b = body(
      z.object({
        method: paymentMethod, amount: z.number().int().optional(), tip: z.number().int().min(0).optional(), tendered: z.number().int().optional(),
        reference: z.string().nullish(), giftCardCode: z.string().optional(), cardBrand: z.string().nullish(), cardLast4: z.string().nullish(),
        terminalId: z.string().nullish(), splitIndex: z.number().int().nullish(), printReceipt: z.boolean().optional(), openDrawer: z.boolean().optional(),
        useTerminal: z.boolean().optional(),
      }),
      req.body,
    );
    const u = user(req);
    if (b.method === "card" && b.useTerminal) {
      const o = orders.getOrder(ctx, param(req, "id"));
      const registerId = o.register_id ?? u.reg;
      if (!registerId) throw badRequest("No register for terminal payment");
      const amount = (b.amount ?? o.due) + (b.tip ?? 0);
      const r = await terminalFor(ctx, registerId).pay(amount);
      if (!r.approved) throw badRequest(r.message ?? "Card payment declined");
      return orders.addPayment(ctx, o.id, { ...b, reference: r.reference, cardBrand: r.cardBrand, cardLast4: r.cardLast4, terminalId: registerId }, u);
    }
    return orders.addPayment(ctx, param(req, "id"), b, u);
  });

  app.post("/api/orders/:id/cancel", sell, async (req) => {
    const b = body(z.object({ reason: z.string().min(1), managerPin: z.string().optional() }), req.body);
    return orders.cancelOrder(ctx, param(req, "id"), b.reason, user(req), b.managerPin);
  });

  app.post("/api/orders/:id/refund", sell, async (req) => {
    const b = body(
      z.object({
        lines: z.array(z.object({ lineId: z.string(), quantity: z.number().positive() })).optional(), method: paymentMethod, restock: z.boolean().optional(),
        reason: z.string().min(1), registerId: z.string().optional(), managerPin: z.string().optional(), giftCardCode: z.string().optional(),
      }),
      req.body,
    );
    return orders.refundOrder(ctx, param(req, "id"), b, user(req));
  });

  app.get("/api/orders/:id/receipt", async (req, reply) => {
    const data = buildReceiptData(ctx, param(req, "id"));
    if (query(req).format === "text") return reply.type("text/plain; charset=utf-8").send(renderReceiptText(data, Number(query(req).width ?? 42)));
    return data;
  });
  app.post("/api/orders/:id/print", sell, async (req) => {
    const b = body(z.object({ kind: z.enum(["receipt", "bill"]).default("receipt"), printerId: z.string().optional() }), req.body);
    if (b.kind === "bill") return printInterimBill(ctx, param(req, "id"));
    // A receipt printed again after payment is a copy and must be marked as such.
    const status = db.byId<{ status: string }>("orders", param(req, "id"))?.status;
    const isCopy = status === "paid" || status === "refunded" || status === "partially_refunded";
    return printReceipt(ctx, param(req, "id"), { printerId: b.printerId, title: isCopy ? "KOPIE" : undefined });
  });

  /** Price preview without persisting (used offline-first by the client to cross check). */
  app.post("/api/pos/price-preview", async (req) => {
    const b = body(z.object({ lines: z.array(z.any()), orderDiscount: discount.nullish(), serviceChargePercent: z.number().optional() }), req.body);
    return priceOrder(b.lines, { orderDiscount: b.orderDiscount ?? null, serviceChargePercent: b.serviceChargePercent });
  });

  // ---- Floor plan with live table status ----
  app.get("/api/floor", async (req) => {
    const locationId = query(req).location_id ?? req.user?.loc;
    if (!locationId) throw badRequest("location_id required");
    const floors = db.all<{ id: string }>("SELECT * FROM floors WHERE location_id = ? ORDER BY sort, name", locationId);
    const tables = db.all<{ id: string; floor_id: string }>(
      `SELECT t.* FROM tables t JOIN floors f ON f.id = t.floor_id WHERE f.location_id = ? AND t.active = 1 ORDER BY t.name`,
      locationId,
    );
    const open = db.all<{ id: string; table_id: string; total: number; paid: number; guests: number; opened_at: string; employee_name: string; number: number }>(
      "SELECT o.id, o.table_id, o.total, o.paid, o.guests, o.opened_at, o.number, e.first_name AS employee_name FROM orders o LEFT JOIN employees e ON e.id = o.employee_id WHERE o.location_id = ? AND o.status = 'open' AND o.table_id IS NOT NULL",
      locationId,
    );
    const ready = new Set(
      db.all<{ order_id: string }>("SELECT DISTINCT l.order_id FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE o.location_id = ? AND o.status = 'open' AND l.status = 'ready'", locationId).map((r) => r.order_id),
    );
    const soon = new Date(Date.now() + 60 * 60_000).toISOString();
    const reservations = db.all<{ id: string; name: string; starts_at: string; party_size: number; table_ids: string[]; status: string }>(
      `SELECT id, name, starts_at, party_size, table_ids_json, status FROM reservations WHERE location_id = ? AND status IN ('booked', 'confirmed', 'arrived') AND starts_at <= ? AND starts_at >= ?`,
      locationId,
      soon,
      new Date(Date.now() - 30 * 60_000).toISOString(),
    );
    return floors.map((f) => ({
      ...f,
      tables: tables
        .filter((t) => t.floor_id === f.id)
        .map((t) => {
          const orders = open.filter((o) => o.table_id === t.id);
          const reservation = reservations.find((r) => r.table_ids.includes(t.id));
          const status = orders.length ? (orders.some((o) => ready.has(o.id)) ? "ready" : "occupied") : reservation ? "reserved" : "free";
          return { ...t, status, orders, reservation: reservation ?? null };
        }),
    }));
  });

  // ---- Kitchen display ----
  const kds = { preHandler: requirePermission("kitchen.view") };
  app.get("/api/kitchen/tickets", kds, async (req) => {
    const q = query(req);
    return kitchen.listTickets(ctx, { locationId: q.location_id ?? req.user?.loc, stationId: q.station_id, status: q.status });
  });
  app.post("/api/kitchen/tickets/:id/status", kds, async (req) => {
    const b = body(z.object({ status: z.enum(["new", "in_progress", "ready", "served", "recalled"]) }), req.body);
    return kitchen.updateTicket(ctx, param(req, "id"), b.status);
  });
  app.post("/api/kitchen/lines/:id/bump", kds, async (req) => kitchen.bumpLine(ctx, param(req, "id")));
  app.post("/api/products/:id/sold-out", async (req) => {
    const b = body(z.object({ soldOut: z.boolean() }), req.body);
    return kitchen.setSoldOut(ctx, param(req, "id"), b.soldOut);
  });

  // ---- Print jobs (for the local print agent) ----
  app.get("/api/print-jobs", async (req) => {
    const q = query(req);
    return db.all(`SELECT * FROM print_jobs WHERE status = ? ${q.printer_id ? "AND printer_id = ?" : ""} ORDER BY created_at LIMIT 100`, q.status ?? "queued", ...(q.printer_id ? [q.printer_id] : []));
  });
  app.post("/api/print-jobs/:id/ack", async (req) => {
    const b = body(z.object({ status: z.enum(["printed", "failed"]), error: z.string().optional() }), req.body);
    return db.update("print_jobs", param(req, "id"), { status: b.status, error: b.error });
  });
}
