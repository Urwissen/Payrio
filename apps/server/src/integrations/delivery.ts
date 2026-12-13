import { header, hmacBase64, hmacHex, http, IntegrationError, safeEqual, TokenCache } from "./http.js";

/**
 * Delivery platform adapters: Wolt, Glovo (Delivery Hero partner API), Bolt Food,
 * Uber Eats and Lieferando (Just Eat Takeaway). Each adapter turns the platform's
 * webhook into a NormalizedOrder and maps our status changes back to the platform.
 *
 * Access to these APIs needs a partner agreement with each platform. The base URLs
 * can be overridden per connection (sandbox environments).
 */

export type Platform = "wolt" | "glovo" | "bolt" | "uber_eats" | "lieferando";
type Headers = Record<string, string | string[] | undefined>;

export interface Connection {
  id: string;
  platform: Platform;
  location_id: string;
  external_store_id: string;
  credentials: Record<string, string | undefined>;
  prep_minutes: number;
  auto_accept: boolean;
}

export interface NormalizedItem {
  /** our product id (sent as pos_id / external id in the menu), SKU or GTIN */
  ref?: string | null;
  sku?: string | null;
  gtin?: string | null;
  name: string;
  quantity: number;
  /** gross unit price in cents including options */
  unitPrice: number;
  options: { ref?: string | null; name: string; price: number; quantity: number }[];
  note?: string | null;
}

export interface NormalizedOrder {
  externalId: string;
  displayId: string;
  type: "delivery" | "takeaway";
  customerName?: string | null;
  customerPhone?: string | null;
  address?: string | null;
  note?: string | null;
  pickupAt?: string | null;
  items: NormalizedItem[];
  total: number;
  /** false when the courier collects cash from the guest */
  paidOnline: boolean;
}

export type WebhookEvent =
  | { kind: "order"; order: NormalizedOrder }
  | { kind: "cancelled"; externalId: string }
  | { kind: "status"; externalId: string; status: "picked_up" | "delivered" }
  | { kind: "ignored" };

export interface MenuItem {
  id: string;
  name: string;
  description?: string | null;
  price: number;
  vatPercent: number;
  categoryId?: string | null;
  categoryName?: string | null;
  imageUrl?: string | null;
  sku?: string | null;
  gtin?: string | null;
  available: boolean;
  options: { groupId: string; groupName: string; min: number; max: number | null; values: { id: string; name: string; price: number }[] }[];
}

export interface DeliveryAdapter {
  platform: Platform;
  /** Verifies the signature or token of an incoming webhook */
  verify(raw: string, headers: Headers, conn: Connection): boolean;
  parse(raw: string, conn: Connection): Promise<WebhookEvent>;
  accept(conn: Connection, externalId: string, prepMinutes: number): Promise<void>;
  reject(conn: Connection, externalId: string, reason: string): Promise<void>;
  ready(conn: Connection, externalId: string): Promise<void>;
  pushMenu(conn: Connection, items: MenuItem[]): Promise<void>;
  setAvailability(conn: Connection, items: { id: string; sku?: string | null; available: boolean }[]): Promise<void>;
}

const cents = (v: unknown): number => {
  if (v == null) return 0;
  if (typeof v === "number") return Math.round(v);
  if (typeof v === "object" && "amount" in (v as object)) return cents((v as { amount: unknown }).amount);
  return Math.round(Number(v));
};
/** for APIs that use decimal amounts (12.50) */
const decimalCents = (v: unknown) => Math.round(Number(v ?? 0) * 100);

function requireCred(conn: Connection, ...keys: string[]) {
  for (const k of keys) if (!conn.credentials[k]) throw new IntegrationError(`${conn.platform}: credential "${k}" is missing`);
}

// ---------------------------------------------------------------------------
// Wolt (POS integration API: order webhook + /orders endpoints, menu API)
// ---------------------------------------------------------------------------
export const wolt: DeliveryAdapter = {
  platform: "wolt",
  verify(raw, headers, conn) {
    return safeEqual(header(headers, "wolt-signature"), hmacHex(conn.credentials.webhookSecret ?? "", raw));
  },
  async parse(raw, conn) {
    const n = JSON.parse(raw) as { type: string; order: { id: string; status: string; resource_url?: string } };
    if (n.type !== "order.notification") return { kind: "ignored" };
    if (n.order.status === "CANCELED") return { kind: "cancelled", externalId: n.order.id };
    if (n.order.status === "DELIVERED") return { kind: "status", externalId: n.order.id, status: "delivered" };
    if (n.order.status === "PICKED_UP") return { kind: "status", externalId: n.order.id, status: "picked_up" };
    if (n.order.status !== "CREATED") return { kind: "ignored" };
    const base = conn.credentials.baseUrl ?? "https://pos-integration-service.wolt.com";
    const { data: o } = await http<WoltOrder>(n.order.resource_url ?? `${base}/v2/orders/${n.order.id}`, { headers: woltAuth(conn) });
    return { kind: "order", order: normalizeWolt(o) };
  },
  async accept(conn, id, prep) {
    await http(`${woltBase(conn)}/orders/${id}/accept`, { method: "PUT", headers: woltAuth(conn), json: { adjusted_pickup_time: new Date(Date.now() + prep * 60_000).toISOString() } });
  },
  async reject(conn, id, reason) {
    await http(`${woltBase(conn)}/orders/${id}/reject`, { method: "PUT", headers: woltAuth(conn), json: { reason } });
  },
  async ready(conn, id) {
    await http(`${woltBase(conn)}/orders/${id}/ready`, { method: "PUT", headers: woltAuth(conn) });
  },
  async pushMenu(conn, items) {
    const categories = groupByCategory(items).map(([cat, list]) => ({
      id: cat.id, name: [{ lang: "de", value: cat.name }],
      items: list.map((i) => ({
        external_data: { external_id: i.id }, name: [{ lang: "de", value: i.name }], description: [{ lang: "de", value: i.description ?? "" }],
        price: i.price, vat_percentage: i.vatPercent, image_url: i.imageUrl ?? undefined, enabled: i.available,
        options: i.options.map((g) => ({
          external_data: { external_id: g.groupId }, name: [{ lang: "de", value: g.groupName }], type: g.max === 1 ? "SingleChoice" : "MultiChoice",
          selection_range: { min: g.min, max: g.max ?? g.values.length },
          values: g.values.map((v) => ({ external_data: { external_id: v.id }, name: [{ lang: "de", value: v.name }], price: v.price, enabled: true })),
        })),
      })),
    }));
    await http(`${woltBase(conn).replace(/\/orders$/, "")}/v1/restaurants/${conn.external_store_id}/menu`, { method: "POST", headers: woltAuth(conn), json: { id: conn.external_store_id, currency: conn.credentials.currency ?? "EUR", primary_language: "de", menu: { categories } } });
  },
  async setAvailability(conn, items) {
    await http(`${woltRoot(conn)}/venues/${conn.external_store_id}/items`, {
      method: "PATCH", headers: woltAuth(conn),
      json: { data: items.map((i) => ({ external_id: i.id, enabled: i.available })) },
    });
  },
};
interface WoltOrder {
  id: string;
  order_number?: string;
  consumer_name?: string;
  consumer_phone_number?: string;
  consumer_comment?: string;
  basket_price?: { total?: { amount: number } };
  cash_payment?: unknown;
  delivery?: { type?: string; time?: string; location?: { formatted_address?: string } };
  pre_order?: { preorder_time?: string };
  items: { id: string; count: number; pos_id?: string; sku?: string; gtin?: string; name: string; item_price?: { unit_price?: { amount: number } }; options?: { name: string; value: string; price?: { amount: number }; pos_id?: string; value_pos_id?: string; count?: number }[] }[];
}
const woltRoot = (conn: Connection) => conn.credentials.baseUrl ?? "https://pos-integration-service.wolt.com";
const woltBase = (conn: Connection) => woltRoot(conn);
function woltAuth(conn: Connection) {
  requireCred(conn, "apiToken");
  return { authorization: `Bearer ${conn.credentials.apiToken}`, "wolt-api-key": conn.credentials.apiToken! };
}
export function normalizeWolt(o: WoltOrder): NormalizedOrder {
  return {
    externalId: o.id,
    displayId: o.order_number ?? o.id.slice(-6),
    type: o.delivery?.type === "takeaway" ? "takeaway" : "delivery",
    customerName: o.consumer_name,
    customerPhone: o.consumer_phone_number,
    address: o.delivery?.location?.formatted_address,
    note: o.consumer_comment,
    pickupAt: o.pre_order?.preorder_time ?? o.delivery?.time,
    total: cents(o.basket_price?.total),
    paidOnline: !o.cash_payment,
    items: o.items.map((i) => ({
      ref: i.pos_id, sku: i.sku, gtin: i.gtin, name: i.name, quantity: i.count,
      unitPrice: cents(i.item_price?.unit_price),
      options: (i.options ?? []).map((op) => ({ ref: op.value_pos_id ?? op.pos_id, name: `${op.name}: ${op.value}`, price: cents(op.price), quantity: op.count ?? 1 })),
    })),
  };
}

// ---------------------------------------------------------------------------
// Glovo (Delivery Hero partner API)
// ---------------------------------------------------------------------------
const glovoTokens = new Map<string, TokenCache>();
function glovoBase(conn: Connection) {
  return conn.credentials.baseUrl ?? (conn.credentials.sandbox === "true" ? "https://sandbox.partner.deliveryhero.io" : "https://glovo.partner.deliveryhero.io");
}
async function glovoAuth(conn: Connection) {
  requireCred(conn, "clientId", "clientSecret", "chainId");
  let cache = glovoTokens.get(conn.id);
  if (!cache) {
    cache = new TokenCache(async () => {
      const { data } = await http<{ access_token: string; expires_in: number }>(`${glovoBase(conn)}/v2/oauth/token`, {
        form: { grant_type: "client_credentials", client_id: conn.credentials.clientId, client_secret: conn.credentials.clientSecret },
      });
      return { token: data.access_token, expiresIn: data.expires_in };
    });
    glovoTokens.set(conn.id, cache);
  }
  return { authorization: `Bearer ${await cache.get()}` };
}
interface GlovoOrder {
  order_id: string;
  external_order_id?: string;
  order_code?: string;
  order_type?: string;
  status?: string;
  customer?: { name?: string; phone_number?: string; delivery_address?: { formatted_address?: string } };
  items: { _id?: string; sku?: string; name: string; note?: string; pricing: { quantity: number; unit_price: number; total_price?: number }; options?: { sku?: string; name: string; pricing?: { unit_price?: number; quantity?: number } }[] }[];
  payment?: { order_total?: number; payment_method?: string };
  promised_for?: string;
}
async function glovoStatus(conn: Connection, id: string, body: Record<string, unknown>) {
  await http(`${glovoBase(conn)}/v2/chains/${conn.credentials.chainId}/orders/${id}`, { method: "PUT", headers: await glovoAuth(conn), json: body });
}
export const glovo: DeliveryAdapter = {
  platform: "glovo",
  verify(raw, headers, conn) {
    const auth = header(headers, "authorization");
    if (conn.credentials.staticToken) return safeEqual(auth?.replace(/^Bearer /, ""), conn.credentials.staticToken);
    return safeEqual(auth?.replace(/^HMAC /, ""), hmacHex(conn.credentials.webhookSecret ?? "", raw));
  },
  async parse(raw) {
    const o = JSON.parse(raw) as GlovoOrder;
    if (o.status === "CANCELLED") return { kind: "cancelled", externalId: o.order_id };
    if (o.status === "DISPATCHED" || o.status === "PICKED_UP") return { kind: "status", externalId: o.order_id, status: "picked_up" };
    if (o.status === "DELIVERED") return { kind: "status", externalId: o.order_id, status: "delivered" };
    if (!o.items?.length) return { kind: "ignored" };
    return {
      kind: "order",
      order: {
        externalId: o.order_id, displayId: o.order_code ?? o.order_id.slice(-6),
        type: o.order_type === "PICKUP" ? "takeaway" : "delivery",
        customerName: o.customer?.name, customerPhone: o.customer?.phone_number, address: o.customer?.delivery_address?.formatted_address,
        pickupAt: o.promised_for, total: decimalCents(o.payment?.order_total), paidOnline: o.payment?.payment_method !== "CASH",
        items: o.items.map((i) => ({
          ref: i.sku, sku: i.sku, name: i.name, quantity: i.pricing.quantity, unitPrice: decimalCents(i.pricing.unit_price), note: i.note,
          options: (i.options ?? []).map((op) => ({ ref: op.sku, name: op.name, price: decimalCents(op.pricing?.unit_price), quantity: op.pricing?.quantity ?? 1 })),
        })),
      },
    };
  },
  async accept(conn, id, prep) {
    await glovoStatus(conn, id, { status: "ACCEPTED", accepted_for: new Date(Date.now() + prep * 60_000).toISOString() });
  },
  async reject(conn, id, reason) {
    await glovoStatus(conn, id, { status: "CANCELLED", cancellation: { reason: reason || "CLOSED" } });
  },
  async ready(conn, id) {
    await glovoStatus(conn, id, { status: "READY_FOR_PICKUP" });
  },
  async pushMenu(conn, items) {
    await http(`${glovoBase(conn)}/v2/chains/${conn.credentials.chainId}/vendors/${conn.external_store_id}/catalog`, {
      method: "PUT", headers: await glovoAuth(conn),
      json: { products: items.map((i) => ({ sku: i.sku ?? i.id, name: i.name, description: i.description ?? "", price: i.price / 100, active: i.available, category: i.categoryName ?? undefined, image_url: i.imageUrl ?? undefined })) },
    });
  },
  async setAvailability(conn, items) {
    await http(`${glovoBase(conn)}/v2/chains/${conn.credentials.chainId}/vendors/${conn.external_store_id}/catalog`, {
      method: "PUT", headers: await glovoAuth(conn), json: { products: items.map((i) => ({ sku: i.sku ?? i.id, active: i.available })) },
    });
  },
};

// ---------------------------------------------------------------------------
// Bolt Food (delivery-provider-pos API, HMAC signed requests)
// ---------------------------------------------------------------------------
async function bolt(conn: Connection, path: string, payload: Record<string, unknown>) {
  requireCred(conn, "integratorId", "secret");
  const body = JSON.stringify({ provider_id: conn.external_store_id, ...payload });
  await http(`${conn.credentials.baseUrl ?? "https://node.bolt.eu/delivery-provider-pos"}${path}`, {
    method: "POST", body,
    headers: { "content-type": "application/json", "x-external-integrator-id": conn.credentials.integratorId!, "x-server-authorization-hmac-sha256": hmacBase64(conn.credentials.secret!, body) },
  });
}
interface BoltOrder {
  order_id?: string | number;
  order_reference_id?: string;
  event?: string;
  status?: string;
  delivery_type?: string;
  client?: { name?: string; phone?: string };
  delivery_address?: { address?: string };
  comment?: string;
  total_price?: number;
  payment_method?: string;
  items?: { id?: string; external_id?: string; name: string; amount?: number; quantity?: number; unit_price?: number; options?: { external_id?: string; name: string; unit_price?: number; amount?: number }[] }[];
}
export const boltFood: DeliveryAdapter = {
  platform: "bolt",
  verify(raw, headers, conn) {
    const auth = header(headers, "authorization") ?? "";
    if (auth.startsWith("Basic ") && conn.credentials.webhookUser) {
      return safeEqual(auth.slice(6), Buffer.from(`${conn.credentials.webhookUser}:${conn.credentials.webhookPassword ?? ""}`).toString("base64"));
    }
    return safeEqual(auth.replace(/^Bearer /, ""), conn.credentials.webhookToken);
  },
  async parse(raw) {
    const o = JSON.parse(raw) as BoltOrder;
    const id = String(o.order_id ?? o.order_reference_id ?? "");
    const ev = (o.event ?? o.status ?? "").toLowerCase();
    if (ev.includes("cancel")) return { kind: "cancelled", externalId: id };
    if (ev.includes("picked")) return { kind: "status", externalId: id, status: "picked_up" };
    if (ev.includes("delivered")) return { kind: "status", externalId: id, status: "delivered" };
    if (!o.items?.length) return { kind: "ignored" };
    return {
      kind: "order",
      order: {
        externalId: id, displayId: o.order_reference_id ?? id.slice(-6), type: o.delivery_type === "takeaway" ? "takeaway" : "delivery",
        customerName: o.client?.name, customerPhone: o.client?.phone, address: o.delivery_address?.address, note: o.comment,
        total: decimalCents(o.total_price), paidOnline: o.payment_method !== "cash",
        items: o.items.map((i) => ({
          ref: i.external_id ?? i.id, name: i.name, quantity: i.quantity ?? i.amount ?? 1, unitPrice: decimalCents(i.unit_price),
          options: (i.options ?? []).map((op) => ({ ref: op.external_id, name: op.name, price: decimalCents(op.unit_price), quantity: op.amount ?? 1 })),
        })),
      },
    };
  },
  accept: (conn, id, prep) => bolt(conn, "/genericClient/acceptOrder", { order_id: id, cooking_time_minutes: prep }),
  reject: (conn, id, reason) => bolt(conn, "/genericClient/rejectOrder", { order_id: id, reason }),
  ready: (conn, id) => bolt(conn, "/genericClient/markOrderAsReadyForPickup", { order_id: id }),
  pushMenu: (conn, items) =>
    bolt(conn, "/genericClient/pushMenu", {
      menu: {
        categories: groupByCategory(items).map(([c, list]) => ({ id: c.id, name: c.name, item_ids: list.map((i) => i.id) })),
        items: items.map((i) => ({ id: i.id, name: i.name, description: i.description ?? "", price: i.price / 100, vat_percentage: i.vatPercent, is_available: i.available, image_url: i.imageUrl ?? undefined, option_group_ids: i.options.map((g) => g.groupId) })),
        option_groups: dedupeGroups(items).map((g) => ({ id: g.groupId, name: g.groupName, min: g.min, max: g.max ?? g.values.length, options: g.values.map((v) => ({ id: v.id, name: v.name, price: v.price / 100 })) })),
      },
    }),
  setAvailability: (conn, items) => bolt(conn, "/genericClient/updateMenuItemAvailability", { items: items.map((i) => ({ id: i.id, is_available: i.available })) }),
};

// ---------------------------------------------------------------------------
// Uber Eats (Order API: webhook + accept/deny, Menu API)
// ---------------------------------------------------------------------------
const uberTokens = new Map<string, TokenCache>();
async function uberAuth(conn: Connection) {
  requireCred(conn, "clientId", "clientSecret");
  let cache = uberTokens.get(conn.id);
  if (!cache) {
    cache = new TokenCache(async () => {
      const { data } = await http<{ access_token: string; expires_in: number }>("https://auth.uber.com/oauth/v2/token", {
        form: { grant_type: "client_credentials", client_id: conn.credentials.clientId, client_secret: conn.credentials.clientSecret, scope: "eats.order eats.store" },
      });
      return { token: data.access_token, expiresIn: data.expires_in };
    });
    uberTokens.set(conn.id, cache);
  }
  return { authorization: `Bearer ${await cache.get()}` };
}
const UBER = "https://api.uber.com";
interface UberOrder {
  id: string;
  display_id?: string;
  type?: string;
  eater?: { first_name?: string; phone?: string };
  deliveries?: { location?: { street_address_line_one?: string } }[];
  carts?: { items: { id?: string; external_data?: string; title: string; quantity: { amount: number }; price?: { unit_price?: { gross?: { amount_e5?: number } } }; special_instructions?: string; selected_modifier_groups?: { selected_items?: { external_data?: string; title: string; quantity?: { amount: number }; price?: { unit_price?: { gross?: { amount_e5?: number } } } }[] }[] }[] }[];
  payment?: { payment_detail?: { order_total?: { gross?: { amount_e5?: number } } } };
}
const e5 = (v?: number) => Math.round((v ?? 0) / 1000);
export const uberEats: DeliveryAdapter = {
  platform: "uber_eats",
  verify(raw, headers, conn) {
    return safeEqual(header(headers, "x-uber-signature"), hmacHex(conn.credentials.clientSecret ?? "", raw));
  },
  async parse(raw, conn) {
    const n = JSON.parse(raw) as { event_type: string; meta?: { resource_id?: string }; resource_href?: string };
    const id = n.meta?.resource_id ?? "";
    if (n.event_type === "orders.cancel") return { kind: "cancelled", externalId: id };
    if (n.event_type !== "orders.notification") return { kind: "ignored" };
    const { data: o } = await http<{ order: UberOrder } & UberOrder>(n.resource_href ?? `${UBER}/v1/delivery/order/${id}`, { headers: await uberAuth(conn) });
    const order = (o.order ?? o) as UberOrder;
    return {
      kind: "order",
      order: {
        externalId: order.id, displayId: order.display_id ?? order.id.slice(-6), type: order.type === "PICK_UP" ? "takeaway" : "delivery",
        customerName: order.eater?.first_name, customerPhone: order.eater?.phone, address: order.deliveries?.[0]?.location?.street_address_line_one,
        total: e5(order.payment?.payment_detail?.order_total?.gross?.amount_e5), paidOnline: true,
        items: (order.carts ?? []).flatMap((c) => c.items).map((i) => ({
          ref: i.external_data ?? i.id, name: i.title, quantity: i.quantity.amount, unitPrice: e5(i.price?.unit_price?.gross?.amount_e5), note: i.special_instructions,
          options: (i.selected_modifier_groups ?? []).flatMap((g) => g.selected_items ?? []).map((s) => ({ ref: s.external_data, name: s.title, price: e5(s.price?.unit_price?.gross?.amount_e5), quantity: s.quantity?.amount ?? 1 })),
        })),
      },
    };
  },
  async accept(conn, id) {
    await http(`${UBER}/v1/eats/orders/${id}/accept_pos_order`, { headers: await uberAuth(conn), json: { reason: "accepted" } });
  },
  async reject(conn, id, reason) {
    await http(`${UBER}/v1/eats/orders/${id}/deny_pos_order`, { headers: await uberAuth(conn), json: { reason: { explanation: reason, code: "STORE_CLOSED" } } });
  },
  async ready(conn, id) {
    await http(`${UBER}/v1/delivery/order/${id}/ready`, { headers: await uberAuth(conn), json: {} });
  },
  async pushMenu(conn, items) {
    await http(`${UBER}/v2/eats/stores/${conn.external_store_id}/menus`, {
      method: "PUT", headers: await uberAuth(conn),
      json: {
        menus: [{ id: "main", title: { translations: { de: "Speisekarte" } }, category_ids: groupByCategory(items).map(([c]) => c.id), service_availability: [] }],
        categories: groupByCategory(items).map(([c, list]) => ({ id: c.id, title: { translations: { de: c.name } }, entities: list.map((i) => ({ id: i.id, type: "ITEM" })) })),
        items: items.map((i) => ({ id: i.id, external_data: i.id, title: { translations: { de: i.name } }, description: { translations: { de: i.description ?? "" } }, price_info: { price: i.price }, tax_info: { tax_rate: i.vatPercent }, suspension_info: i.available ? undefined : { suspension: { suspend_until: 0 } }, modifier_group_ids: { ids: i.options.map((g) => g.groupId) } })),
        modifier_groups: dedupeGroups(items).map((g) => ({ id: g.groupId, title: { translations: { de: g.groupName } }, quantity_info: { quantity: { min_permitted: g.min, max_permitted: g.max ?? g.values.length } }, modifier_options: g.values.map((v) => ({ id: v.id, type: "ITEM" })) })),
      },
    });
  },
  async setAvailability(conn, items) {
    for (const i of items) {
      await http(`${UBER}/v2/eats/stores/${conn.external_store_id}/menus/items/${i.id}`, { method: "POST", headers: await uberAuth(conn), json: { suspension_info: i.available ? { suspension: null } : { suspension: { suspend_until: Math.floor(Date.now() / 1000) + 86_400 } } } });
    }
  },
};

// ---------------------------------------------------------------------------
// Lieferando / Just Eat Takeaway (POS order API with API key)
// ---------------------------------------------------------------------------
interface JetOrder {
  id: string;
  publicReference?: string;
  type?: string;
  status?: string;
  customer?: { fullName?: string; phoneNumber?: string };
  deliveryAddress?: { street?: string; streetNumber?: string; postalCode?: string; city?: string };
  remark?: string;
  requestedTime?: string;
  totalPrice?: number;
  paymentMethod?: string;
  products: { id?: string; name: string; count: number; price: number; remark?: string; specifications?: { id?: string; name: string; price?: number; count?: number }[] }[];
}
async function jet(conn: Connection, path: string, body: unknown) {
  requireCred(conn, "apiKey");
  await http(`${conn.credentials.baseUrl ?? "https://posapi.takeaway.com"}${path}`, { method: "PUT", headers: { "x-api-key": conn.credentials.apiKey! }, json: body });
}
export const lieferando: DeliveryAdapter = {
  platform: "lieferando",
  verify(raw, headers, conn) {
    if (conn.credentials.webhookSecret) return safeEqual(header(headers, "x-signature"), hmacHex(conn.credentials.webhookSecret, raw));
    return safeEqual(header(headers, "x-api-key"), conn.credentials.apiKey);
  },
  async parse(raw) {
    const o = JSON.parse(raw) as JetOrder;
    if (o.status === "cancelled") return { kind: "cancelled", externalId: o.id };
    if (!o.products?.length) return { kind: "ignored" };
    const a = o.deliveryAddress;
    return {
      kind: "order",
      order: {
        externalId: o.id, displayId: o.publicReference ?? o.id.slice(-6), type: o.type === "pickup" ? "takeaway" : "delivery",
        customerName: o.customer?.fullName, customerPhone: o.customer?.phoneNumber,
        address: a ? `${a.street ?? ""} ${a.streetNumber ?? ""}, ${a.postalCode ?? ""} ${a.city ?? ""}`.trim() : null,
        note: o.remark, pickupAt: o.requestedTime, total: decimalCents(o.totalPrice), paidOnline: o.paymentMethod !== "cash",
        items: o.products.map((p) => ({
          ref: p.id, name: p.name, quantity: p.count, unitPrice: decimalCents(p.price), note: p.remark,
          options: (p.specifications ?? []).map((s) => ({ ref: s.id, name: s.name, price: decimalCents(s.price), quantity: s.count ?? 1 })),
        })),
      },
    };
  },
  accept: (conn, id, prep) => jet(conn, `/orders/${id}/status`, { status: "confirmed", estimatedTime: prep }),
  reject: (conn, id, reason) => jet(conn, `/orders/${id}/status`, { status: "rejected", reason }),
  ready: (conn, id) => jet(conn, `/orders/${id}/status`, { status: "ready_for_pickup" }),
  pushMenu: (conn, items) =>
    jet(conn, `/restaurants/${conn.external_store_id}/menu`, {
      categories: groupByCategory(items).map(([c, list]) => ({ id: c.id, name: c.name, products: list.map((i) => ({ id: i.id, name: i.name, description: i.description ?? "", price: i.price / 100, available: i.available })) })),
    }),
  setAvailability: (conn, items) => jet(conn, `/restaurants/${conn.external_store_id}/products/availability`, { products: items.map((i) => ({ id: i.id, available: i.available })) }),
};

export const ADAPTERS: Record<Platform, DeliveryAdapter> = { wolt, glovo, bolt: boltFood, uber_eats: uberEats, lieferando };

function groupByCategory(items: MenuItem[]): [{ id: string; name: string }, MenuItem[]][] {
  const map = new Map<string, { cat: { id: string; name: string }; items: MenuItem[] }>();
  for (const i of items) {
    const id = i.categoryId ?? "other";
    if (!map.has(id)) map.set(id, { cat: { id, name: i.categoryName ?? "Weitere" }, items: [] });
    map.get(id)!.items.push(i);
  }
  return [...map.values()].map((v) => [v.cat, v.items]);
}
function dedupeGroups(items: MenuItem[]) {
  const seen = new Map<string, MenuItem["options"][number]>();
  for (const i of items) for (const g of i.options) seen.set(g.groupId, g);
  return [...seen.values()];
}
