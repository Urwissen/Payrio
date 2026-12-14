import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Ctx } from "../context.js";
import { conflict } from "../errors.js";
import { getIntegration } from "../integrations/config.js";
import { availableMethods } from "../integrations/payments.js";
import { onlineOrderSlotFree } from "../services/gastro.js";
import * as sf from "../services/storefront.js";
import { body, param, query } from "./util.js";

/**
 * Storefront API for the own web shop (headless): catalogue, carts, checkout,
 * customer accounts, order status, sitemap and product feed. All routes are public;
 * customer routes need the customer token from /customers/login.
 */
export function registerStorefrontRoutes(app: FastifyInstance, ctx: Ctx) {
  const pub = { config: { public: true } };
  const { db } = ctx;

  app.get("/api/storefront/config", pub, async () => {
    const company = db.getSetting<{ name?: string }>("company", {});
    const loc = sf.storefrontLocation(ctx);
    return {
      shopName: company.name ?? "Shop", locationId: loc, locale: getIntegration(db, "locale"), payments: availableMethods(db),
      shippingRates: getIntegration(db, "shipping").rates ?? [], pickup: true,
      categories: db.all("SELECT id, name, parent_id, color, sort FROM categories WHERE visible_online = 1 ORDER BY sort, name"),
    };
  });
  app.get("/api/storefront/products", pub, async (req) => {
    const q = query(req);
    return sf.listProducts(ctx, { q: q.q, category: q.category, tag: q.tag, page: q.page ? Number(q.page) : undefined, perPage: q.per_page ? Number(q.per_page) : undefined });
  });
  app.get("/api/storefront/products/:slug", pub, async (req) => sf.getProduct(ctx, param(req, "slug")));

  const items = z.array(z.object({ productId: z.string(), quantity: z.number().int().min(1).max(999), modifierIds: z.array(z.string()).optional() })).max(200);
  app.post("/api/storefront/carts", pub, async (req, reply) => {
    const b = body(z.object({ items: items.default([]), email: z.string().email().optional() }), req.body);
    reply.code(201);
    return sf.saveCart(ctx, null, b);
  });
  app.get("/api/storefront/carts/:id", pub, async (req) => sf.getCart(ctx, param(req, "id")));
  app.put("/api/storefront/carts/:id", pub, async (req) => sf.saveCart(ctx, param(req, "id"), body(z.object({ items, email: z.string().email().nullish() }), req.body)));
  app.get("/api/storefront/carts/:id/shipping-rates", pub, async (req) => sf.shippingRates(ctx, sf.getCart(ctx, param(req, "id")).subtotal, query(req).country ?? "DE"));
  app.post("/api/storefront/checkout", pub, async (req) => {
    const b = body(z.object({
      cartId: z.string(), fulfillment: z.enum(["shipping", "pickup", "delivery"]), email: z.string().email(), phone: z.string().max(30).optional(), name: z.string().min(1).max(100),
      address: z.object({ street: z.string().min(1), zip: z.string().min(3), city: z.string().min(1), country: z.string().length(2).optional() }).optional(),
      pickupAt: z.string().optional(), shippingRate: z.string().optional(), paymentMethod: z.enum(["online", "crypto"]).default("online"), returnUrl: z.string().url(), note: z.string().max(500).optional(),
      subscription: z.enum(["week", "month", "quarter"]).optional(),
    }), req.body);
    let customerId: string | null = null;
    try {
      customerId = req.headers.authorization ? sf.customerFromToken(ctx, req.headers.authorization) : null;
    } catch {
      customerId = null;
    }
    if (b.fulfillment !== "shipping" && !onlineOrderSlotFree(ctx, sf.storefrontLocation(ctx), b.pickupAt)) throw conflict("This time slot is fully booked. Please choose a later time.");
    return sf.checkout(ctx, { ...b, customerId });
  });
  app.get("/api/storefront/orders/:id", pub, async (req) => sf.orderStatus(ctx, param(req, "id"), query(req).email ?? ""));

  app.post("/api/storefront/customers/register", pub, async (req, reply) => {
    const b = body(z.object({ email: z.string().email(), password: z.string().min(8).max(200), firstName: z.string().max(60).optional(), lastName: z.string().max(60).optional(), marketingOptIn: z.boolean().optional() }), req.body);
    reply.code(201);
    return sf.registerCustomer(ctx, b);
  });
  app.post("/api/storefront/customers/login", pub, async (req) => {
    const b = body(z.object({ email: z.string().email(), password: z.string() }), req.body);
    return sf.loginCustomer(ctx, b.email, b.password);
  });
  app.get("/api/storefront/customers/me", pub, async (req) => sf.customerProfile(ctx, sf.customerFromToken(ctx, req.headers.authorization)));
  app.put("/api/storefront/customers/me", pub, async (req) => {
    const id = sf.customerFromToken(ctx, req.headers.authorization);
    const b = body(z.object({ firstName: z.string().max(60).optional(), lastName: z.string().max(60).optional(), phone: z.string().max(30).optional(), street: z.string().max(120).optional(), zip: z.string().max(12).optional(), city: z.string().max(80).optional(), country: z.string().max(3).optional(), marketingOptIn: z.boolean().optional() }), req.body);
    db.update("customers", id, { first_name: b.firstName, last_name: b.lastName, phone: b.phone, street: b.street, zip: b.zip, city: b.city, country: b.country, marketing_opt_in: b.marketingOptIn });
    return sf.customerProfile(ctx, id);
  });
  app.put("/api/storefront/customers/me/subscriptions/:id", pub, async (req) => {
    const id = sf.customerFromToken(ctx, req.headers.authorization);
    const b = body(z.object({ status: z.enum(["active", "paused", "cancelled"]) }), req.body);
    db.run("UPDATE subscriptions SET status = ? WHERE id = ? AND customer_id = ?", b.status, param(req, "id"), id);
    return sf.customerProfile(ctx, id);
  });

  app.get("/api/storefront/sitemap.xml", pub, async (_req, reply) => reply.type("application/xml").send(sf.sitemap(ctx)));
  app.get("/api/storefront/feed.xml", pub, async (_req, reply) => reply.type("application/xml").send(sf.productFeed(ctx)));
}
