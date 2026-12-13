import { createHash } from "node:crypto";
import type { Ctx, DomainEvent } from "../context.js";
import { notFound } from "../errors.js";
import { getIntegration, isConfigured, logIntegration } from "../integrations/config.js";
import { header, hmacBase64, hmacHex, http, IntegrationError, safeEqual, TokenCache } from "../integrations/http.js";
import * as orders from "./orders.js";

/**
 * External shop systems: Shopify, WooCommerce and Shopware 6.
 *  - products are published from the POS catalogue and linked (external_product_links)
 *  - stock changes at the shop's POS location are pushed to the shop
 *  - shop orders arrive by webhook and are booked as paid orders (stock leaves the POS stock)
 * The own web shop uses the Storefront API instead and needs none of this.
 */

export type ShopPlatform = "shopify" | "woocommerce" | "shopware";
type Headers = Record<string, string | string[] | undefined>;
type Product = { id: string; name: string; description: string | null; sku: string | null; barcode: string | null; price: number; image_url: string | null; weight_grams: number | null };
type Link = { platform: string; product_id: string; external_id: string; external_variant_id: string | null; inventory_item_id: string | null };

const posLocation = (ctx: Ctx, platform: ShopPlatform) =>
  (getIntegration(ctx.db, platform) as { posLocationId?: string }).posLocationId ?? ctx.db.get<{ id: string }>("SELECT id FROM locations WHERE active = 1 ORDER BY created_at LIMIT 1")?.id ?? "";

const stockOf = (ctx: Ctx, productId: string, locationId: string) => Math.max(0, Math.floor(ctx.db.get<{ on_hand: number }>("SELECT on_hand FROM inventory_levels WHERE product_id = ? AND location_id = ?", productId, locationId)?.on_hand ?? 0));

// ---- platform clients ----

function shopify(ctx: Ctx) {
  const s = getIntegration(ctx.db, "shopify");
  const base = `https://${s.shop}/admin/api/${s.apiVersion ?? "2025-10"}`;
  const headers = { "x-shopify-access-token": s.accessToken ?? "" };
  return {
    async upsert(p: Product, link?: Link) {
      const body = { product: { title: p.name, body_html: p.description ?? "", images: p.image_url ? [{ src: p.image_url }] : [], variants: [{ sku: p.sku ?? p.id, barcode: p.barcode ?? undefined, price: (p.price / 100).toFixed(2), inventory_management: "shopify", grams: p.weight_grams ?? undefined }] } };
      const { data } = link
        ? await http<{ product: { id: number; variants: { id: number; inventory_item_id: number }[] } }>(`${base}/products/${link.external_id}.json`, { method: "PUT", headers, json: { product: { id: Number(link.external_id), title: p.name, body_html: p.description ?? "" } } })
        : await http<{ product: { id: number; variants: { id: number; inventory_item_id: number }[] } }>(`${base}/products.json`, { headers, json: body });
      if (link?.external_variant_id) await http(`${base}/variants/${link.external_variant_id}.json`, { method: "PUT", headers, json: { variant: { id: Number(link.external_variant_id), price: (p.price / 100).toFixed(2), sku: p.sku ?? p.id, barcode: p.barcode ?? undefined } } });
      const v = data.product.variants[0];
      return { externalId: String(data.product.id), variantId: String(v.id), inventoryItemId: String(v.inventory_item_id) };
    },
    async setStock(link: Link, qty: number) {
      if (!s.locationGid) throw new IntegrationError("Shopify location id missing");
      await http(`${base}/inventory_levels/set.json`, { headers, json: { location_id: Number(s.locationGid.replace(/\D/g, "")), inventory_item_id: Number(link.inventory_item_id), available: qty } });
    },
    verify: (raw: string, h: Headers) => safeEqual(header(h, "x-shopify-hmac-sha256"), hmacBase64(s.webhookSecret ?? "", raw)),
  };
}

function woo(ctx: Ctx) {
  const s = getIntegration(ctx.db, "woocommerce");
  const base = `${(s.url ?? "").replace(/\/$/, "")}/wp-json/wc/v3`;
  const headers = { authorization: `Basic ${Buffer.from(`${s.consumerKey}:${s.consumerSecret}`).toString("base64")}` };
  return {
    async upsert(p: Product, link?: Link) {
      const body = { name: p.name, type: "simple", regular_price: (p.price / 100).toFixed(2), description: p.description ?? "", sku: p.sku ?? p.id, manage_stock: true, images: p.image_url ? [{ src: p.image_url }] : [], weight: p.weight_grams ? String(p.weight_grams / 1000) : undefined, meta_data: [{ key: "_payrio_id", value: p.id }] };
      const { data } = link ? await http<{ id: number }>(`${base}/products/${link.external_id}`, { method: "PUT", headers, json: body }) : await http<{ id: number }>(`${base}/products`, { headers, json: body });
      return { externalId: String(data.id), variantId: null, inventoryItemId: null };
    },
    async setStock(link: Link, qty: number) {
      await http(`${base}/products/${link.external_id}`, { method: "PUT", headers, json: { manage_stock: true, stock_quantity: qty } });
    },
    verify: (raw: string, h: Headers) => safeEqual(header(h, "x-wc-webhook-signature"), hmacBase64(s.webhookSecret ?? "", raw)),
  };
}

let shopwareCache: { key: string; cache: TokenCache } | undefined;
function shopware(ctx: Ctx) {
  const s = getIntegration(ctx.db, "shopware");
  const base = `${(s.url ?? "").replace(/\/$/, "")}/api`;
  const key = `${s.url}|${s.clientId}`;
  if (!shopwareCache || shopwareCache.key !== key) {
    shopwareCache = {
      key,
      cache: new TokenCache(async () => {
        const { data } = await http<{ access_token: string; expires_in: number }>(`${base}/oauth/token`, { json: { grant_type: "client_credentials", client_id: s.clientId, client_secret: s.clientSecret } });
        return { token: data.access_token, expiresIn: data.expires_in };
      }),
    };
  }
  const auth = async () => ({ authorization: `Bearer ${await shopwareCache!.cache.get()}` });
  const hexId = (id: string) => id.replace(/-/g, "").toLowerCase();
  return {
    async upsert(p: Product, link?: Link) {
      const id = link?.external_id ?? hexId(p.id);
      const tax = await http<{ data: { id: string; taxRate: number }[] }>(`${base}/tax`, { headers: await auth() });
      const taxId = tax.data.data.sort((a, b) => b.taxRate - a.taxRate)[0]?.id;
      await http(`${base}/_action/sync`, {
        headers: await auth(),
        json: [{ action: "upsert", entity: "product", payload: [{ id, productNumber: p.sku ?? p.id, name: p.name, description: p.description ?? undefined, ean: p.barcode ?? undefined, stock: 0, taxId, price: [{ currencyId: "b7d2554b0ce847cd82f3ac9bd1c0dfca", gross: p.price / 100, net: p.price / 100 / 1.19, linked: true }], visibilities: s.salesChannelId ? [{ salesChannelId: s.salesChannelId, visibility: 30 }] : undefined }] }],
      });
      return { externalId: id, variantId: null, inventoryItemId: null };
    },
    async setStock(link: Link, qty: number) {
      await http(`${base}/product/${link.external_id}`, { method: "PATCH", headers: await auth(), json: { stock: qty } });
    },
    verify: (raw: string, h: Headers) => safeEqual(header(h, "shopware-shop-signature"), hmacHex(s.clientSecret ?? "", raw)),
  };
}

const client = (ctx: Ctx, p: ShopPlatform) => (p === "shopify" ? shopify(ctx) : p === "woocommerce" ? woo(ctx) : shopware(ctx));

/** Publishes products (all online products, or the given ids) to a shop and links them. */
export async function publishProducts(ctx: Ctx, platform: ShopPlatform, productIds?: string[]) {
  if (!isConfigured(ctx.db, platform)) throw new IntegrationError(`${platform} is not configured`, 409);
  const loc = posLocation(ctx, platform);
  const products = productIds?.length
    ? productIds.map((id) => ctx.db.byId<Product>("products", id)).filter((p): p is Product => !!p)
    : ctx.db.all<Product>("SELECT * FROM products WHERE active = 1 AND available_online = 1 AND kind IN ('standard', 'weighted', 'variant') AND parent_id IS NULL");
  const c = client(ctx, platform);
  let ok = 0;
  const errors: string[] = [];
  for (const p of products) {
    const link = ctx.db.get<Link>("SELECT * FROM external_product_links WHERE platform = ? AND product_id = ?", platform, p.id);
    try {
      const r = await c.upsert({ ...p, price: orders.resolvePrice(ctx.db, p as never, loc, "shipping") }, link);
      ctx.db.run(
        "INSERT INTO external_product_links (platform, product_id, external_id, external_variant_id, inventory_item_id, synced_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(platform, product_id) DO UPDATE SET external_id = excluded.external_id, external_variant_id = excluded.external_variant_id, inventory_item_id = COALESCE(excluded.inventory_item_id, inventory_item_id), synced_at = excluded.synced_at",
        platform, p.id, r.externalId, r.variantId, r.inventoryItemId, new Date().toISOString(),
      );
      const newLink = ctx.db.get<Link>("SELECT * FROM external_product_links WHERE platform = ? AND product_id = ?", platform, p.id)!;
      await c.setStock(newLink, stockOf(ctx, p.id, loc)).catch(() => undefined);
      ok++;
    } catch (e) {
      errors.push(`${p.name}: ${(e as Error).message}`);
    }
  }
  logIntegration(ctx.db, platform, "out", "publish", errors.length ? "error" : "ok", `${ok} published${errors.length ? `; ${errors.slice(0, 5).join("; ")}` : ""}`);
  return { published: ok, errors };
}

/** Pushes stock levels to all linked shops when stock changes at their POS location. */
export function registerShopListeners(ctx: Ctx) {
  ctx.events.on("domain", (e: DomainEvent) => {
    if (e.type !== "stock.changed") return;
    const links = ctx.db.all<Link>("SELECT * FROM external_product_links WHERE product_id = ?", String(e.data.productId));
    for (const link of links) {
      const platform = link.platform as ShopPlatform;
      if (!["shopify", "woocommerce", "shopware"].includes(platform) || posLocation(ctx, platform) !== e.data.locationId) continue;
      const qty = stockOf(ctx, link.product_id, String(e.data.locationId));
      void client(ctx, platform)
        .setStock(link, qty)
        .then(() => ctx.db.run("UPDATE external_product_links SET synced_at = ? WHERE platform = ? AND product_id = ?", new Date().toISOString(), platform, link.product_id))
        .catch((err: Error) => logIntegration(ctx.db, platform, "out", "stock", "error", err.message));
    }
  });
}

// ---- incoming shop orders ----

interface ShopOrder {
  externalId: string;
  number: string;
  email?: string | null;
  name?: string | null;
  address?: string | null;
  shippingCost: number;
  lines: { externalId?: string | null; sku?: string | null; name: string; quantity: number; unitPrice: number }[];
  paid: boolean;
}

function parseShopOrder(platform: ShopPlatform, raw: string): ShopOrder | null {
  const o = JSON.parse(raw);
  if (platform === "shopify") {
    const a = o.shipping_address;
    return {
      externalId: String(o.id), number: String(o.name ?? o.order_number), email: o.email, name: a ? `${a.first_name ?? ""} ${a.last_name ?? ""}`.trim() : o.customer?.first_name,
      address: a ? `${a.address1}, ${a.zip} ${a.city}` : null, shippingCost: Math.round(Number(o.total_shipping_price_set?.shop_money?.amount ?? 0) * 100),
      lines: (o.line_items ?? []).map((l: { product_id: number; sku: string; title: string; quantity: number; price: string }) => ({ externalId: String(l.product_id), sku: l.sku, name: l.title, quantity: l.quantity, unitPrice: Math.round(Number(l.price) * 100) })),
      paid: o.financial_status === "paid",
    };
  }
  if (platform === "woocommerce") {
    const a = o.shipping ?? o.billing;
    return {
      externalId: String(o.id), number: String(o.number ?? o.id), email: o.billing?.email, name: a ? `${a.first_name ?? ""} ${a.last_name ?? ""}`.trim() : null,
      address: a ? `${a.address_1}, ${a.postcode} ${a.city}` : null, shippingCost: Math.round(Number(o.shipping_total ?? 0) * 100),
      lines: (o.line_items ?? []).map((l: { product_id: number; sku: string; name: string; quantity: number; total: string; total_tax: string }) => ({ externalId: String(l.product_id), sku: l.sku, name: l.name, quantity: l.quantity, unitPrice: Math.round(((Number(l.total) + Number(l.total_tax)) / l.quantity) * 100) })),
      paid: ["processing", "completed"].includes(o.status),
    };
  }
  const order = o.data?.payload?.order ?? o.order ?? o;
  if (!order?.lineItems) return null;
  const a = order.deliveries?.[0]?.shippingOrderAddress;
  return {
    externalId: String(order.id), number: String(order.orderNumber ?? order.id), email: order.orderCustomer?.email, name: order.orderCustomer ? `${order.orderCustomer.firstName} ${order.orderCustomer.lastName}` : null,
    address: a ? `${a.street}, ${a.zipcode} ${a.city}` : null, shippingCost: Math.round(Number(order.shippingTotal ?? 0) * 100),
    lines: order.lineItems.map((l: { productId?: string; payload?: { productNumber?: string }; label: string; quantity: number; unitPrice: number }) => ({ externalId: l.productId, sku: l.payload?.productNumber, name: l.label, quantity: l.quantity, unitPrice: Math.round(l.unitPrice * 100) })),
    paid: true,
  };
}

/** Books a shop order (webhook): idempotent per shop order id. */
export async function handleShopWebhook(ctx: Ctx, platform: ShopPlatform, raw: string, headers: Headers) {
  if (!client(ctx, platform).verify(raw, headers)) {
    logIntegration(ctx.db, platform, "in", "webhook", "error", "invalid signature");
    throw new IntegrationError("Invalid signature", 401);
  }
  const so = parseShopOrder(platform, raw);
  if (!so || !so.lines.length) return { ok: true, ignored: true };
  const existing = ctx.db.get<{ id: string }>("SELECT id FROM orders WHERE source = ? AND external_ref = ?", platform, so.externalId);
  if (existing) return { ok: true, orderId: existing.id };
  const locationId = posLocation(ctx, platform);
  const fallback = () => ctx.db.get<{ id: string }>("SELECT id FROM products WHERE sku = 'PLATFORM-ITEM'")?.id ?? ctx.db.insert<{ id: string }>("products", { name: "Plattform-Artikel", sku: "PLATFORM-ITEM", open_price: true, available_online: false }).id;
  const items = so.lines.map((l) => {
    const productId =
      (l.externalId && ctx.db.get<{ product_id: string }>("SELECT product_id FROM external_product_links WHERE platform = ? AND external_id = ?", platform, l.externalId)?.product_id) ||
      (l.sku && ctx.db.get<{ id: string }>("SELECT id FROM products WHERE sku = ? OR id = ?", l.sku, l.sku)?.id) ||
      null;
    return { productId: productId ?? fallback(), quantity: l.quantity, price: l.unitPrice, note: productId ? null : l.name };
  });
  const reg = ctx.db.get<{ id: string }>("SELECT id FROM registers WHERE location_id = ? AND active = 1 AND training_mode = 0 ORDER BY name LIMIT 1", locationId)?.id;
  const user = { sub: "platform", perms: ["pos.sell", "pos.price_override"], reg };
  const order = orders.createOrder(ctx, { locationId, registerId: reg ?? null, type: "shipping", source: platform, name: `${platform} ${so.number}${so.name ? ` ${so.name}` : ""}`, externalRef: so.externalId, customerEmail: so.email ?? null, deliveryAddress: so.address ?? null }, null);
  await orders.addLines(ctx, order.id, items, user);
  if (so.shippingCost > 0) {
    const ship = ctx.db.get<{ id: string }>("SELECT id FROM products WHERE sku = 'SHIPPING'")?.id ?? ctx.db.insert<{ id: string }>("products", { name: "Versand", sku: "SHIPPING", kind: "service", open_price: true, available_online: false }).id;
    await orders.addLines(ctx, order.id, [{ productId: ship, quantity: 1, price: so.shippingCost }], user);
  }
  if (so.paid) await orders.addPayment(ctx, order.id, { method: "online", provider: platform, reference: so.externalId, printReceipt: false, openDrawer: false }, user);
  logIntegration(ctx.db, platform, "in", "order", "ok", so.number);
  return { ok: true, orderId: order.id };
}

// ---- Meta Conversions API (offline purchases for ad attribution) ----

const sha = (s: string) => createHash("sha256").update(s.trim().toLowerCase()).digest("hex");

export function registerMetaListener(ctx: Ctx) {
  ctx.events.on("domain", (e: DomainEvent) => {
    if (e.type !== "order.paid" || e.data.refundOf || !e.data.customerId || !isConfigured(ctx.db, "meta")) return;
    const c = ctx.db.byId<{ email: string | null; phone: string | null; marketing_opt_in: boolean }>("customers", String(e.data.customerId));
    if (!c?.marketing_opt_in || (!c.email && !c.phone)) return;
    const s = getIntegration(ctx.db, "meta");
    const body = {
      data: [{
        event_name: "Purchase", event_time: Math.floor(Date.now() / 1000), event_id: String(e.data.id), action_source: e.data.source === "online" ? "website" : "physical_store",
        user_data: { em: c.email ? [sha(c.email)] : undefined, ph: c.phone ? [sha(c.phone.replace(/\D/g, ""))] : undefined },
        custom_data: { currency: getIntegration(ctx.db, "locale").currency, value: Number(e.data.total) / 100 },
      }],
      test_event_code: s.testEventCode || undefined,
    };
    void http(`https://graph.facebook.com/v23.0/${s.pixelId}/events?access_token=${encodeURIComponent(s.accessToken ?? "")}`, { json: body })
      .then(() => logIntegration(ctx.db, "meta", "out", "purchase", "ok"))
      .catch((err: Error) => logIntegration(ctx.db, "meta", "out", "purchase", "error", err.message));
  });
}

export function getShopLinks(ctx: Ctx, productId: string) {
  if (!ctx.db.byId("products", productId)) throw notFound("product");
  return ctx.db.all("SELECT * FROM external_product_links WHERE product_id = ?", productId);
}
