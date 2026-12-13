import { escapeXml } from "@payrio/core";
import type { Ctx, DomainEvent } from "../context.js";
import { hashSecret, signToken, verifySecret, verifyToken } from "../auth.js";
import { badRequest, conflict, HttpError, notFound } from "../errors.js";
import { getIntegration } from "../integrations/config.js";
import { queueMessage } from "./messaging.js";
import * as orders from "./orders.js";
import { startOnlinePayment } from "./online-payments.js";

/**
 * Headless commerce for the own web shop (or any custom front end): catalogue with
 * stock, carts, checkout with shipping / click & collect / local delivery, customer
 * accounts, pre-orders and subscriptions. The shop front end only talks to this API;
 * marketing content can live in a headless CMS next to it.
 */

export const storefrontLocation = (ctx: Ctx) => {
  const id = getIntegration(ctx.db, "storefront").locationId ?? ctx.db.get<{ id: string }>("SELECT id FROM locations WHERE active = 1 AND kind != 'hospitality' ORDER BY created_at LIMIT 1")?.id ?? ctx.db.get<{ id: string }>("SELECT id FROM locations WHERE active = 1 ORDER BY created_at LIMIT 1")?.id;
  if (!id) throw notFound("shop location");
  return id;
};

export const slugify = (s: string) =>
  s.toLowerCase().replace(/ä/g, "ae").replace(/ö/g, "oe").replace(/ü/g, "ue").replace(/ß/g, "ss").normalize("NFKD").replace(/[^\w\s-]/g, "").trim().replace(/[\s_-]+/g, "-").slice(0, 80);

type ProductRow = { id: string; name: string; slug: string | null; description: string | null; price: number; category_id: string | null; images: string[]; image_url: string | null; sku: string | null; barcode: string | null; brand: string | null; kind: string; parent_id: string | null; track_stock: boolean; available_from: string | null; subscription: boolean; seo_title: string | null; seo_description: string | null; attributes: Record<string, string>; weight_grams: number | null; tags: string[]; vat_takeaway: number; takeaway_price: number | null; vat_in_house: number };

function stockOf(ctx: Ctx, productId: string, locationId: string) {
  return ctx.db.get<{ on_hand: number }>("SELECT on_hand FROM inventory_levels WHERE product_id = ? AND location_id = ?", productId, locationId)?.on_hand ?? 0;
}

function presentProduct(ctx: Ctx, p: ProductRow, locationId: string) {
  const variants = ctx.db.all<ProductRow>("SELECT * FROM products WHERE parent_id = ? AND active = 1 ORDER BY sort, name", p.id);
  const inStock = (x: ProductRow) => !x.track_stock || stockOf(ctx, x.id, locationId) > 0;
  const preorder = !!p.available_from && p.available_from > new Date().toISOString();
  return {
    id: p.id, slug: p.slug ?? slugify(p.name), name: p.name, description: p.description, brand: p.brand, sku: p.sku, gtin: p.barcode,
    price: orders.resolvePrice(ctx.db, p as never, locationId, "shipping"), categoryId: p.category_id,
    images: p.images?.length ? p.images : p.image_url ? [p.image_url] : [], attributes: p.attributes, tags: p.tags, weightGrams: p.weight_grams,
    available: variants.length ? variants.some(inStock) : inStock(p) || preorder, stock: p.track_stock ? stockOf(ctx, p.id, locationId) : null,
    preorder, availableFrom: p.available_from, subscription: p.subscription,
    seo: { title: p.seo_title ?? p.name, description: p.seo_description ?? p.description?.slice(0, 160) ?? null },
    variants: variants.map((v) => ({ id: v.id, name: v.name, sku: v.sku, attributes: v.attributes, price: orders.resolvePrice(ctx.db, v as never, locationId, "shipping"), available: inStock(v), stock: v.track_stock ? stockOf(ctx, v.id, locationId) : null })),
  };
}

export function listProducts(ctx: Ctx, f: { q?: string; category?: string; tag?: string; page?: number; perPage?: number }) {
  const locationId = storefrontLocation(ctx);
  const where = ["p.active = 1", "p.available_online = 1", "p.serial_tracking = 0", "p.parent_id IS NULL", "p.kind NOT IN ('ingredient', 'variant')", "COALESCE(plp.available, 1) = 1"];
  const params: unknown[] = [locationId];
  if (f.q) (where.push("(p.name LIKE ? OR p.sku = ? OR p.barcode = ?)"), params.push(`%${f.q}%`, f.q, f.q));
  if (f.category) (where.push("p.category_id = ?"), params.push(f.category));
  if (f.tag) (where.push("EXISTS (SELECT 1 FROM json_each(p.tags_json) WHERE value = ?)"), params.push(f.tag));
  const perPage = Math.min(f.perPage ?? 24, 100);
  const page = Math.max(f.page ?? 1, 1);
  const sql = `FROM products p LEFT JOIN product_location_prices plp ON plp.product_id = p.id AND plp.location_id = ? WHERE ${where.join(" AND ")}`;
  const total = ctx.db.get<{ n: number }>(`SELECT COUNT(*) AS n ${sql}`, ...params)!.n;
  const rows = ctx.db.all<ProductRow>(`SELECT p.* ${sql} ORDER BY p.sort, p.name LIMIT ? OFFSET ?`, ...params, perPage, (page - 1) * perPage);
  return { total, page, perPage, products: rows.map((p) => presentProduct(ctx, p, locationId)) };
}

export function getProduct(ctx: Ctx, slugOrId: string) {
  const p = ctx.db.get<ProductRow>("SELECT * FROM products WHERE (id = ? OR slug = ?) AND active = 1 AND available_online = 1", slugOrId, slugOrId);
  if (!p) throw notFound("product");
  return presentProduct(ctx, p, storefrontLocation(ctx));
}

// ---- carts ----

type CartItem = { productId: string; quantity: number; modifierIds?: string[] };
type CartRow = { id: string; location_id: string; customer_id: string | null; email: string | null; items: CartItem[]; total: number; order_id: string | null };

export function priceCart(ctx: Ctx, items: CartItem[], locationId: string) {
  const lines = items.map((i) => {
    const p = ctx.db.byId<ProductRow & { active: boolean; available_online: boolean }>("products", i.productId);
    if (!p || !p.active || !p.available_online) throw notFound(`product ${i.productId}`);
    const mods = (i.modifierIds ?? []).map((id) => ctx.db.byId<{ name: string; price: number }>("modifiers", id)).filter(Boolean) as { name: string; price: number }[];
    const unit = orders.resolvePrice(ctx.db, p as never, locationId, "shipping") + mods.reduce((s, m) => s + m.price, 0);
    const stock = p.track_stock ? stockOf(ctx, p.id, locationId) : null;
    const preorder = !!p.available_from && p.available_from > new Date().toISOString();
    return { productId: p.id, name: p.name, image: p.images?.[0] ?? p.image_url, quantity: i.quantity, unitPrice: unit, total: unit * i.quantity, modifiers: mods.map((m) => m.name), modifierIds: i.modifierIds ?? [], weightGrams: (p.weight_grams ?? 0) * i.quantity, inStock: stock == null || stock >= i.quantity || preorder, preorder };
  });
  return { lines, subtotal: lines.reduce((s, l) => s + l.total, 0), weightGrams: lines.reduce((s, l) => s + l.weightGrams, 0) };
}

export function getCart(ctx: Ctx, id: string) {
  const c = ctx.db.byId<CartRow>("carts", id);
  if (!c) throw notFound("cart");
  return { id: c.id, email: c.email, orderId: c.order_id, ...priceCart(ctx, c.items, c.location_id) };
}

export function saveCart(ctx: Ctx, id: string | null, data: { items: CartItem[]; email?: string | null; customerId?: string | null }) {
  const locationId = storefrontLocation(ctx);
  const priced = priceCart(ctx, data.items, locationId);
  if (!id) {
    const c = ctx.db.insert<CartRow>("carts", { location_id: locationId, items: data.items, email: data.email ?? null, customer_id: data.customerId ?? null, total: priced.subtotal });
    return getCart(ctx, c.id);
  }
  const c = ctx.db.byId<CartRow>("carts", id);
  if (!c) throw notFound("cart");
  if (c.order_id) throw conflict("Cart is already checked out");
  ctx.db.update("carts", id, { items: data.items, email: data.email ?? c.email, customer_id: data.customerId ?? c.customer_id, total: priced.subtotal, updated_at: new Date().toISOString(), reminded_at: null });
  return getCart(ctx, id);
}

export function shippingRates(ctx: Ctx, subtotal: number, country = "DE") {
  const rates = getIntegration(ctx.db, "shipping").rates ?? [];
  return rates
    .filter((r) => !r.countries?.length || r.countries.includes(country))
    .map((r) => ({ name: r.name, price: r.freeFrom != null && subtotal >= r.freeFrom ? 0 : r.price }));
}

function serviceProduct(ctx: Ctx, sku: string, name: string) {
  const p = ctx.db.get<{ id: string }>("SELECT id FROM products WHERE sku = ?", sku);
  if (p) return p.id;
  return ctx.db.insert<{ id: string }>("products", { name, sku, kind: "service", open_price: true, available_online: false, vat_in_house: 1, vat_takeaway: 1 }).id;
}

export interface CheckoutInput {
  cartId: string;
  fulfillment: "shipping" | "pickup" | "delivery";
  email: string;
  phone?: string;
  name: string;
  address?: { street: string; zip: string; city: string; country?: string };
  pickupAt?: string;
  shippingRate?: string;
  paymentMethod: "online" | "crypto";
  returnUrl: string;
  note?: string;
  customerId?: string | null;
  subscription?: "week" | "month" | "quarter";
}

export async function checkout(ctx: Ctx, input: CheckoutInput) {
  const cart = ctx.db.byId<CartRow>("carts", input.cartId);
  if (!cart) throw notFound("cart");
  if (cart.order_id) {
    const o = ctx.db.byId<{ status: string }>("orders", cart.order_id);
    if (o?.status !== "open") throw conflict("Cart is already checked out");
    await orders.cancelOrder(ctx, cart.order_id, "Checkout restarted", { sub: "guest", perms: ["pos.sell", "pos.void"] });
  }
  if (!cart.items.length) throw badRequest("Cart is empty");
  const priced = priceCart(ctx, cart.items, cart.location_id);
  const missing = priced.lines.filter((l) => !l.inStock);
  if (missing.length) throw conflict(`Not enough stock: ${missing.map((l) => l.name).join(", ")}`);
  if (input.fulfillment !== "pickup" && !input.address) throw badRequest("Address required");
  const country = input.address?.country ?? "DE";
  let shippingCost = 0;
  if (input.fulfillment === "shipping") {
    const rate = shippingRates(ctx, priced.subtotal, country).find((r) => r.name === input.shippingRate) ?? shippingRates(ctx, priced.subtotal, country)[0];
    if (!rate) throw badRequest(`No shipping to ${country}`);
    shippingCost = rate.price;
  }
  const customer = input.customerId ?? cart.customer_id ?? ctx.db.get<{ id: string }>("SELECT id FROM customers WHERE lower(email) = lower(?)", input.email)?.id ?? null;
  const address = input.address ? `${input.address.street}, ${input.address.zip} ${input.address.city}${country !== "DE" ? `, ${country}` : ""}` : null;
  const order = orders.createOrder(ctx, {
    locationId: cart.location_id, registerId: ctx.db.get<{ id: string }>("SELECT id FROM registers WHERE location_id = ? AND active = 1 AND training_mode = 0 ORDER BY name LIMIT 1", cart.location_id)?.id ?? null,
    type: input.fulfillment === "shipping" ? "shipping" : input.fulfillment === "delivery" ? "delivery" : "takeaway", source: "online",
    name: input.name, note: input.note ?? null, pickupAt: input.pickupAt ?? null, deliveryAddress: address, customerId: customer,
    customerEmail: input.email, customerPhone: input.phone ?? null, preorder: priced.lines.some((l) => l.preorder),
  }, null);
  const guest = { sub: "guest", perms: ["pos.sell", "pos.price_override"] };
  await orders.addLines(ctx, order.id, cart.items.map((i) => ({ productId: i.productId, quantity: i.quantity, modifierIds: i.modifierIds })), guest);
  if (shippingCost > 0) await orders.addLines(ctx, order.id, [{ productId: serviceProduct(ctx, "SHIPPING", "Versand"), quantity: 1, price: shippingCost }], guest);
  ctx.db.update("carts", cart.id, { order_id: order.id, email: input.email });
  if (input.subscription && customer) {
    const next = new Date();
    next.setUTCDate(next.getUTCDate() + (input.subscription === "week" ? 7 : input.subscription === "month" ? 30 : 91));
    ctx.db.insert("subscriptions", { customer_id: customer, location_id: cart.location_id, items: cart.items, interval: input.subscription, fulfillment: input.fulfillment === "pickup" ? "pickup" : "shipping", address: input.address ?? null, next_date: next.toISOString().slice(0, 10) });
  }
  const payment = await startOnlinePayment(ctx, { orderId: order.id, kind: "shop", method: input.paymentMethod, email: input.email, payerName: input.name, returnUrl: input.returnUrl });
  return { orderId: order.id, number: order.number, total: orders.getOrder(ctx, order.id).total, paymentId: payment.id, checkoutUrl: payment.checkout_url };
}

// ---- customer accounts ----

export const customerSecret = (ctx: Ctx) => `${ctx.config.jwtSecret}:customer`;

export function registerCustomer(ctx: Ctx, data: { email: string; password: string; firstName?: string; lastName?: string; marketingOptIn?: boolean }) {
  if (data.password.length < 8) throw badRequest("Password must have at least 8 characters");
  if (ctx.db.get("SELECT 1 FROM customer_accounts WHERE lower(email) = lower(?)", data.email)) throw conflict("An account with this e-mail already exists");
  const id = ctx.db.tx(() => {
    const existing = ctx.db.get<{ id: string }>("SELECT id FROM customers WHERE lower(email) = lower(?)", data.email);
    const c = existing ?? ctx.db.insert<{ id: string }>("customers", { email: data.email, first_name: data.firstName ?? null, last_name: data.lastName ?? null, marketing_opt_in: !!data.marketingOptIn, customer_number: String(ctx.db.nextNumber("customer")) });
    ctx.db.insert("customer_accounts", { customer_id: c.id, email: data.email.toLowerCase(), password_hash: hashSecret(data.password) });
    return c.id;
  });
  ctx.events.domain("customer.created", { id, email: data.email, source: "shop" });
  return { token: signToken({ sub: id, role: "customer", perms: [] }, customerSecret(ctx), 60 * 60 * 24 * 30), customerId: id };
}

export function loginCustomer(ctx: Ctx, email: string, password: string) {
  const acc = ctx.db.get<{ customer_id: string; password_hash: string }>("SELECT * FROM customer_accounts WHERE email = lower(?)", email);
  if (!acc || !verifySecret(password, acc.password_hash)) throw new HttpError(401, "E-mail or password is wrong");
  ctx.db.run("UPDATE customer_accounts SET last_login_at = ? WHERE customer_id = ?", new Date().toISOString(), acc.customer_id);
  return { token: signToken({ sub: acc.customer_id, role: "customer", perms: [] }, customerSecret(ctx), 60 * 60 * 24 * 30), customerId: acc.customer_id };
}

export function customerFromToken(ctx: Ctx, authorization?: string) {
  const token = authorization?.startsWith("Bearer ") ? authorization.slice(7) : undefined;
  const claims = token ? verifyToken(token, customerSecret(ctx)) : null;
  if (!claims || claims.role !== "customer") throw new HttpError(401, "Customer login required");
  return claims.sub;
}

export function customerProfile(ctx: Ctx, customerId: string) {
  const c = ctx.db.byId<Record<string, unknown>>("customers", customerId);
  if (!c) throw notFound("customer");
  return {
    id: c.id, email: c.email, firstName: c.first_name, lastName: c.last_name, phone: c.phone, street: c.street, zip: c.zip, city: c.city, country: c.country,
    loyaltyPoints: c.loyalty_points, marketingOptIn: c.marketing_opt_in,
    orders: ctx.db.all("SELECT id, number, receipt_number, status, type, total, opened_at, closed_at FROM orders WHERE customer_id = ? AND refund_of IS NULL ORDER BY opened_at DESC LIMIT 50", customerId),
    subscriptions: ctx.db.all("SELECT id, items_json, interval, next_date, status FROM subscriptions WHERE customer_id = ?", customerId),
    giftCards: ctx.db.all("SELECT code, balance, expires_at FROM gift_cards WHERE customer_id = ? AND status = 'active'", customerId),
  };
}

export function orderStatus(ctx: Ctx, orderId: string, email: string) {
  const o = ctx.db.get<{ id: string; customer_email: string | null }>("SELECT * FROM orders WHERE id = ?", orderId);
  if (!o || (o.customer_email ?? "").toLowerCase() !== email.toLowerCase()) throw notFound("order");
  const full = orders.getOrder(ctx, orderId);
  return {
    id: full.id, number: full.number, status: full.status, total: full.total, type: full.type,
    lines: full.lines.filter((l) => l.status !== "voided").map((l) => ({ name: l.name, quantity: l.quantity, total: l.total })),
    shipments: ctx.db.all("SELECT carrier, tracking_number, tracking_url, status, shipped_at FROM shipments WHERE order_id = ?", orderId),
  };
}

// ---- SEO: sitemap and product feed (Google Merchant Center) ----

export function sitemap(ctx: Ctx) {
  const base = (getIntegration(ctx.db, "storefront").shopUrl ?? ctx.config.publicBaseUrl).replace(/\/$/, "");
  const products = ctx.db.all<{ id: string; slug: string | null; name: string }>("SELECT id, slug, name FROM products WHERE active = 1 AND available_online = 1 AND parent_id IS NULL AND kind NOT IN ('ingredient', 'variant')");
  const urls = [`${base}/`, ...products.map((p) => `${base}/products/${p.slug ?? slugify(p.name)}`)];
  return `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.map((u) => `<url><loc>${escapeXml(u)}</loc></url>`).join("")}</urlset>`;
}

export function productFeed(ctx: Ctx) {
  const base = (getIntegration(ctx.db, "storefront").shopUrl ?? ctx.config.publicBaseUrl).replace(/\/$/, "");
  const company = ctx.db.getSetting<{ name?: string }>("company", {});
  const { products } = listProducts(ctx, { perPage: 100000 });
  const items = products.map((p) =>
    `<item><g:id>${escapeXml(p.sku ?? p.id)}</g:id><title>${escapeXml(p.name)}</title><description>${escapeXml(p.description ?? p.name)}</description>` +
    `<link>${escapeXml(`${base}/products/${p.slug}`)}</link>${p.images[0] ? `<g:image_link>${escapeXml(p.images[0])}</g:image_link>` : ""}` +
    `<g:availability>${p.preorder ? "preorder" : p.available ? "in_stock" : "out_of_stock"}</g:availability><g:price>${(p.price / 100).toFixed(2)} ${getIntegration(ctx.db, "locale").currency}</g:price>` +
    `${p.gtin ? `<g:gtin>${escapeXml(p.gtin)}</g:gtin>` : ""}${p.brand ? `<g:brand>${escapeXml(p.brand)}</g:brand>` : ""}<g:condition>new</g:condition></item>`,
  );
  return `<?xml version="1.0"?><rss version="2.0" xmlns:g="http://base.google.com/ns/1.0"><channel><title>${escapeXml(company.name ?? "Shop")}</title><link>${escapeXml(base)}</link>${items.join("")}</channel></rss>`;
}

// ---- automations (job runner) ----

/** Reminds shoppers of carts they left without ordering. */
export function remindAbandonedCarts(ctx: Ctx) {
  const hours = getIntegration(ctx.db, "storefront").abandonedCartHours ?? 4;
  const cutoff = new Date(Date.now() - hours * 3600_000).toISOString();
  const notBefore = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const carts = ctx.db.all<CartRow>("SELECT * FROM carts WHERE order_id IS NULL AND email IS NOT NULL AND reminded_at IS NULL AND updated_at < ? AND updated_at > ? AND total > 0", cutoff, notBefore);
  const shop = (getIntegration(ctx.db, "storefront").shopUrl ?? ctx.config.publicBaseUrl).replace(/\/$/, "");
  for (const c of carts) {
    const priced = priceCart(ctx, c.items, c.location_id);
    queueMessage(ctx, {
      channel: "email", recipient: c.email!, subject: "Ihr Warenkorb wartet auf Sie", purpose: "abandoned_cart", referenceId: c.id,
      body: `Hallo,\n\nSie haben noch Artikel im Warenkorb:\n${priced.lines.map((l) => `- ${l.quantity} x ${l.name}`).join("\n")}\n\nHier geht es weiter: ${shop}/cart/${c.id}\n`,
    });
    ctx.db.update("carts", c.id, { reminded_at: new Date().toISOString() });
  }
  return carts.length;
}

/** Creates the next order of each due subscription and e-mails a payment link. */
export async function runSubscriptions(ctx: Ctx) {
  const today = new Date().toISOString().slice(0, 10);
  const due = ctx.db.all<{ id: string; customer_id: string; location_id: string; items: CartItem[]; interval: string; fulfillment: string; address: { street: string; zip: string; city: string; country?: string } | null; next_date: string }>(
    "SELECT * FROM subscriptions WHERE status = 'active' AND next_date <= ?", today,
  );
  for (const s of due) {
    const c = ctx.db.byId<{ email: string | null; first_name: string | null; last_name: string | null; phone: string | null }>("customers", s.customer_id);
    if (!c?.email) continue;
    const cart = saveCart(ctx, null, { items: s.items, email: c.email, customerId: s.customer_id });
    const res = await checkout(ctx, {
      cartId: cart.id, fulfillment: s.fulfillment === "pickup" ? "pickup" : "shipping", email: c.email, name: [c.first_name, c.last_name].filter(Boolean).join(" ") || c.email,
      address: s.address ?? undefined, paymentMethod: "online", returnUrl: `${ctx.config.publicBaseUrl}/shop`, customerId: s.customer_id,
    });
    const next = new Date(`${s.next_date}T00:00:00Z`);
    next.setUTCDate(next.getUTCDate() + (s.interval === "week" ? 7 : s.interval === "month" ? 30 : 91));
    ctx.db.update("subscriptions", s.id, { next_date: next.toISOString().slice(0, 10), last_order_id: res.orderId });
    queueMessage(ctx, { channel: "email", recipient: c.email, subject: `Ihre Abo-Bestellung ${res.number}`, purpose: "subscription", referenceId: res.orderId, body: `Ihre nächste Lieferung ist bereit. Bitte bezahlen Sie hier: ${res.checkoutUrl}` });
  }
  return due.length;
}

/** Shipping orders get a shipment record once paid; customers get an order confirmation. */
export function registerStorefrontListeners(ctx: Ctx) {
  ctx.events.on("domain", (e: DomainEvent) => {
    if (e.type !== "order.paid" || e.data.refundOf) return;
    const o = ctx.db.byId<{ id: string; number: number; type: string; source: string; customer_email: string | null; delivery_address: string | null; total: number }>("orders", String(e.data.id));
    if (!o || o.source !== "online") return;
    if (o.type === "shipping" && !ctx.db.get("SELECT 1 FROM shipments WHERE order_id = ?", o.id)) {
      ctx.db.insert("shipments", { order_id: o.id, address: { text: o.delivery_address }, status: "pending" });
      ctx.events.domain("shipment.created", { orderId: o.id });
    }
    if (o.customer_email) {
      queueMessage(ctx, { channel: "email", recipient: o.customer_email, subject: `Bestellbestätigung ${o.number}`, purpose: "order_confirmation", referenceId: o.id, body: `Vielen Dank für Ihre Bestellung ${o.number}. Wir melden uns, sobald sie unterwegs oder abholbereit ist.` });
    }
  });
}

/** Marks a shipment as shipped and sends the tracking link. */
export function shipShipment(ctx: Ctx, id: string, data: { carrier: string; trackingNumber: string; trackingUrl?: string }) {
  const s = ctx.db.byId<{ id: string; order_id: string }>("shipments", id);
  if (!s) throw notFound("shipment");
  ctx.db.update("shipments", id, { carrier: data.carrier, tracking_number: data.trackingNumber, tracking_url: data.trackingUrl ?? null, status: "shipped", shipped_at: new Date().toISOString() });
  const o = ctx.db.byId<{ number: number; customer_email: string | null }>("orders", s.order_id);
  if (o?.customer_email) queueMessage(ctx, { channel: "email", recipient: o.customer_email, subject: `Ihre Bestellung ${o.number} ist unterwegs`, purpose: "shipping", referenceId: s.order_id, body: `Ihre Bestellung wurde mit ${data.carrier} verschickt. Sendungsnummer: ${data.trackingNumber}${data.trackingUrl ? `\n${data.trackingUrl}` : ""}` });
  return ctx.db.byId("shipments", id);
}
