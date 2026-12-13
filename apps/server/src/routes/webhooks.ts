import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { renderReceiptText } from "@payrio/core";
import type { Ctx } from "../context.js";
import { badRequest, HttpError, notFound } from "../errors.js";
import { getIntegration } from "../integrations/config.js";
import { Platform } from "../integrations/delivery.js";
import { header, IntegrationError, safeEqual } from "../integrations/http.js";
import { availableMethods, ProviderName } from "../integrations/payments.js";
import { handleDeliveryWebhook } from "../services/delivery.js";
import * as google from "../services/google-reserve.js";
import { submitReview } from "../services/marketing.js";
import * as online from "../services/online-payments.js";
import * as orders from "../services/orders.js";
import { buildReceiptData } from "../services/printing.js";
import { handleShopWebhook, ShopPlatform } from "../services/shops.js";
import { verifyApiKey } from "../services/webhooks.js";
import { body, param, query } from "./util.js";

declare module "fastify" {
  interface FastifyRequest {
    rawBody?: string;
  }
}

/**
 * Unauthenticated endpoints that are protected otherwise:
 *  - provider/platform webhooks (signature checked per provider)
 *  - Reserve with Google booking server (HTTP Basic)
 *  - guest payments at the table (table QR token) and digital receipts (order id)
 *  - public REST API v1 (API key)
 */
export function registerWebhookRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const pub = { config: { public: true } };
  const raw = (req: FastifyRequest) => req.rawBody ?? JSON.stringify(req.body ?? {});
  const fail = (e: unknown) => {
    if (e instanceof IntegrationError) throw new HttpError(e.status && e.status < 500 ? e.status : 400, e.message);
    throw e;
  };

  // ---- webhooks ----
  app.post("/api/webhooks/payments/:provider", pub, async (req) => {
    const provider = param(req, "provider") as ProviderName;
    if (!["stripe", "btcpay", "coinbase"].includes(provider)) throw notFound("provider");
    return online.handlePaymentWebhook(ctx, provider, raw(req), req.headers).catch(fail);
  });
  app.post("/api/webhooks/delivery/:platform/:connectionId", pub, async (req) =>
    handleDeliveryWebhook(ctx, param(req, "platform") as Platform, param(req, "connectionId"), raw(req), req.headers).catch(fail),
  );
  app.post("/api/webhooks/shops/:platform", pub, async (req) => {
    const p = param(req, "platform") as ShopPlatform;
    if (!["shopify", "woocommerce", "shopware"].includes(p)) throw notFound("shop platform");
    // WooCommerce sends a form-encoded ping when the webhook is created
    if (p === "woocommerce" && !header(req.headers, "x-wc-webhook-signature")) return { ok: true };
    return handleShopWebhook(ctx, p, raw(req), req.headers).catch(fail);
  });

  // ---- Reserve with Google booking server v3 ----
  const googleAuth = (req: FastifyRequest) => {
    const s = getIntegration(db, "google_reserve");
    const expected = `Basic ${Buffer.from(`${s.username ?? ""}:${s.password ?? ""}`).toString("base64")}`;
    if (!s.username || !safeEqual(header(req.headers, "authorization"), expected)) throw new HttpError(401, "Unauthorized");
  };
  app.get("/api/google-reserve/v3/HealthCheck", pub, async (req) => (googleAuth(req), google.healthCheck()));
  const gr: Record<string, (b: never) => unknown> = {
    BatchAvailabilityLookup: (b) => google.batchAvailabilityLookup(ctx, b),
    CreateBooking: (b) => google.createBooking(ctx, b),
    UpdateBooking: (b) => google.updateBooking(ctx, b),
    GetBookingStatus: (b) => google.getBookingStatus(ctx, b),
    ListBookings: (b) => google.listBookings(ctx, b),
  };
  app.post("/api/google-reserve/v3/:method", pub, async (req) => {
    googleAuth(req);
    const fn = gr[param(req, "method")];
    if (!fn) throw notFound("method");
    return fn(req.body as never);
  });

  // ---- guest payments: pay at the table with Split Pay ----
  function tableOrder(token: string) {
    const t = db.get<{ id: string; location_id: string }>("SELECT t.id, f.location_id FROM tables t JOIN floors f ON f.id = t.floor_id WHERE t.qr_token = ? AND t.active = 1", token);
    if (!t) throw notFound("table");
    const o = db.get<{ id: string }>("SELECT id FROM orders WHERE table_id = ? AND status IN ('open', 'parked') ORDER BY opened_at DESC LIMIT 1", t.id);
    return { table: t, orderId: o?.id ?? null };
  }
  app.get("/api/public/payment-methods", pub, async () => availableMethods(db));
  // Locale for guest pages (currency, tax country, language) and which online methods are offered
  app.get("/api/public/config", pub, async () => ({ locale: getIntegration(db, "locale"), payments: availableMethods(db) }));
  app.get("/api/public/table/:token/bill", pub, async (req) => {
    const { orderId } = tableOrder(param(req, "token"));
    if (!orderId) return { order: null, methods: availableMethods(db) };
    return { order: online.splitBill(ctx, orderId), methods: availableMethods(db), tipPresets: db.getSetting<number[]>("tip_presets", [0, 5, 10, 15]) };
  });
  const splitSchema = z.discriminatedUnion("mode", [
    z.object({ mode: z.literal("full") }),
    z.object({ mode: z.literal("items"), items: z.array(z.object({ lineId: z.string(), quantity: z.number().positive() })).min(1) }),
    z.object({ mode: z.literal("equal"), parts: z.number().int().min(2).max(30), count: z.number().int().min(1).max(30) }),
    z.object({ mode: z.literal("amount"), amount: z.number().int().positive() }),
  ]);
  app.post("/api/public/table/:token/pay", pub, async (req) => {
    const { orderId } = tableOrder(param(req, "token"));
    if (!orderId) throw notFound("open bill");
    const b = body(z.object({ split: splitSchema, tip: z.number().int().min(0).max(100_000).default(0), method: z.enum(["online", "crypto"]).default("online"), payerName: z.string().max(60).optional(), email: z.string().email().optional() }), req.body);
    const p = await online.startOnlinePayment(ctx, { orderId, kind: "table", method: b.method, split: b.split, tip: b.tip, payerName: b.payerName, email: b.email, returnUrl: `${ctx.config.publicBaseUrl}/t/${param(req, "token")}` });
    return { id: p.id, amount: p.amount, tip: p.tip, checkoutUrl: p.checkout_url };
  });
  app.post("/api/public/orders/:id/pay", pub, async (req) => {
    const b = body(z.object({ method: z.enum(["online", "crypto"]).default("online"), email: z.string().email().optional(), returnUrl: z.string().url().optional() }), req.body);
    const o = db.byId<{ source: string }>("orders", param(req, "id"));
    if (!o || o.source !== "online") throw notFound("order");
    const p = await online.startOnlinePayment(ctx, { orderId: param(req, "id"), kind: "shop", method: b.method, email: b.email, returnUrl: b.returnUrl ?? `${ctx.config.publicBaseUrl}/order/${param(req, "id")}` });
    return { id: p.id, amount: p.amount, checkoutUrl: p.checkout_url };
  });
  app.get("/api/public/payments/:id", pub, async (req) => {
    const p = db.byId<online.OnlinePaymentRow>("online_payments", param(req, "id"));
    if (!p) throw notFound("payment");
    return { id: p.id, status: p.status, amount: p.amount, tip: p.tip, currency: p.currency, method: p.method, provider: p.provider };
  });
  // Development simulator: confirms or cancels a simulated checkout
  app.post("/api/public/payments/:id/simulate", pub, async (req) => {
    const p = db.byId<online.OnlinePaymentRow>("online_payments", param(req, "id"));
    if (!p || p.provider !== "simulator") throw notFound("payment");
    const { result } = body(z.object({ result: z.enum(["success", "cancel"]) }), req.body);
    return result === "success" ? online.confirmOnlinePayment(ctx, p.id) : online.setOnlinePaymentStatus(ctx, p.id, "cancelled");
  });

  // ---- digital receipt, reviews, unsubscribe ----
  app.get("/api/public/receipts/:orderId", pub, async (req, reply) => {
    const o = db.byId<{ status: string }>("orders", param(req, "orderId"));
    if (!o || o.status === "open") throw notFound("receipt");
    const text = renderReceiptText(buildReceiptData(ctx, param(req, "orderId")), 42);
    if (query(req).format === "text") return reply.type("text/plain; charset=utf-8").send(text);
    return { text, qr: db.get<{ qr_code: string | null }>("SELECT qr_code FROM fiscal_transactions WHERE order_id = ? AND process_type = 'Kassenbeleg-V1' ORDER BY created_at DESC LIMIT 1", param(req, "orderId"))?.qr_code ?? null };
  });
  app.get("/api/public/reviews/:token", pub, async (req) => {
    const r = db.get<{ status: string; location_name: string }>("SELECT r.status, l.name AS location_name FROM reviews r LEFT JOIN locations l ON l.id = r.location_id WHERE r.token = ?", param(req, "token"));
    if (!r) throw notFound("review");
    return r;
  });
  app.post("/api/public/reviews/:token", pub, async (req) => {
    const b = body(z.object({ rating: z.number().int().min(1).max(5), comment: z.string().max(2000).optional() }), req.body);
    return submitReview(ctx, param(req, "token"), b.rating, b.comment);
  });
  app.post("/api/public/unsubscribe/:customerId", pub, async (req) => {
    db.run("UPDATE customers SET marketing_opt_in = 0 WHERE id = ?", param(req, "customerId"));
    return { ok: true };
  });

  // ---- public REST API v1 (API keys) ----
  const apiAuth = (permission: string) => async (req: FastifyRequest, _reply: FastifyReply) => {
    const auth = header(req.headers, "authorization");
    const key = auth?.startsWith("Bearer ") ? auth.slice(7) : header(req.headers, "x-api-key");
    const k = verifyApiKey(ctx, key);
    if (!k) throw new HttpError(401, "Invalid API key");
    if (!k.permissions.includes(permission)) throw new HttpError(403, `API key lacks ${permission}`);
    (req as FastifyRequest & { apiKey?: typeof k }).apiKey = k;
  };
  const api = (permission: string) => ({ config: { public: true }, preHandler: apiAuth(permission) });
  const keyLocation = (req: FastifyRequest) => (req as FastifyRequest & { apiKey?: { location_id: string | null } }).apiKey?.location_id ?? undefined;

  app.get("/api/v1/products", api("products.read"), async (req) => {
    const q = query(req);
    return db.all(
      `SELECT id, name, sku, barcode, price, takeaway_price, category_id, kind, parent_id, attributes_json, images_json, active, available_online, sold_out FROM products ${q.sku ? "WHERE sku = ?" : ""} ORDER BY name LIMIT 5000`,
      ...(q.sku ? [q.sku] : []),
    );
  });
  app.get("/api/v1/stock", api("stock.read"), async (req) => {
    const loc = keyLocation(req) ?? query(req).location_id;
    return db.all(`SELECT i.product_id, p.sku, i.location_id, i.on_hand FROM inventory_levels i JOIN products p ON p.id = i.product_id ${loc ? "WHERE i.location_id = ?" : ""}`, ...(loc ? [loc] : []));
  });
  app.get("/api/v1/orders", api("orders.read"), async (req) => {
    const q = query(req);
    return orders.listOrders(ctx, { locationId: keyLocation(req) ?? q.location_id, status: q.status, from: q.from, to: q.to, source: q.source, limit: Number(q.limit ?? 200) });
  });
  app.get("/api/v1/orders/:id", api("orders.read"), async (req) => orders.getOrder(ctx, param(req, "id")));
  app.post("/api/v1/orders", api("orders.write"), async (req, reply) => {
    // Orders from an external system (own shop back end, kiosk, partner): booked as paid when `paid` is true
    const b = body(z.object({
      locationId: z.string().optional(), externalId: z.string().min(1), type: z.enum(["takeaway", "delivery", "shipping", "retail"]).default("shipping"),
      name: z.string().optional(), email: z.string().email().optional(), phone: z.string().optional(), address: z.string().optional(), note: z.string().optional(), pickupAt: z.string().optional(),
      lines: z.array(z.object({ productId: z.string().optional(), sku: z.string().optional(), quantity: z.number().positive(), price: z.number().int().positive().optional(), modifierIds: z.array(z.string()).optional(), note: z.string().optional() })).min(1),
      paid: z.boolean().default(false), sendToKitchen: z.boolean().default(false),
    }), req.body);
    const locationId = keyLocation(req) ?? b.locationId;
    if (!locationId) throw badRequest("locationId required");
    const existing = db.get<{ id: string }>("SELECT id FROM orders WHERE source = 'api' AND external_ref = ?", b.externalId);
    if (existing) return orders.getOrder(ctx, existing.id);
    const reg = db.get<{ id: string }>("SELECT id FROM registers WHERE location_id = ? AND active = 1 AND training_mode = 0 ORDER BY name LIMIT 1", locationId)?.id;
    const u = { sub: "api", perms: ["pos.sell", "pos.price_override"], reg };
    const order = orders.createOrder(ctx, { locationId, registerId: reg ?? null, type: b.type, source: "api", externalRef: b.externalId, name: b.name ?? null, customerEmail: b.email ?? null, customerPhone: b.phone ?? null, deliveryAddress: b.address ?? null, note: b.note ?? null, pickupAt: b.pickupAt ?? null }, null);
    const items = b.lines.map((l) => {
      const productId = l.productId ?? (l.sku ? db.get<{ id: string }>("SELECT id FROM products WHERE sku = ?", l.sku)?.id : undefined);
      if (!productId) throw badRequest(`Unknown product ${l.sku ?? ""}`);
      return { productId, quantity: l.quantity, price: l.price, modifierIds: l.modifierIds, note: l.note ?? null };
    });
    await orders.addLines(ctx, order.id, items, u);
    if (b.sendToKitchen) await orders.sendToKitchen(ctx, order.id);
    if (b.paid) await orders.addPayment(ctx, order.id, { method: "online", provider: "api", reference: b.externalId, printReceipt: false, openDrawer: false }, u);
    reply.code(201);
    return orders.getOrder(ctx, order.id);
  });
  app.get("/api/v1/customers", api("customers.read"), async (req) => {
    const q = query(req);
    return db.all(`SELECT id, customer_number, first_name, last_name, company, email, phone, loyalty_points, lifetime_spend, visit_count, tags_json, created_at FROM customers ${q.email ? "WHERE lower(email) = lower(?)" : ""} ORDER BY created_at DESC LIMIT 1000`, ...(q.email ? [q.email] : []));
  });
  app.post("/api/v1/customers", api("customers.write"), async (req, reply) => {
    const b = body(z.object({ firstName: z.string().optional(), lastName: z.string().optional(), email: z.string().email().optional(), phone: z.string().optional(), marketingOptIn: z.boolean().default(false), tags: z.array(z.string()).default([]) }), req.body);
    const c = db.insert<{ id: string }>("customers", { first_name: b.firstName ?? null, last_name: b.lastName ?? null, email: b.email ?? null, phone: b.phone ?? null, marketing_opt_in: b.marketingOptIn, tags: b.tags, customer_number: String(db.nextNumber("customer")) });
    ctx.events.domain("customer.created", { id: c.id, email: b.email, source: "api" });
    reply.code(201);
    return c;
  });
}
