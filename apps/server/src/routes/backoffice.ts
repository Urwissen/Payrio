import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { DEFAULT_LOYALTY, generateGiftCardCode, generateInStoreEan, LoyaltyConfig, recipeCost } from "@payrio/core";
import type { Ctx } from "../context.js";
import { requirePermission } from "../auth.js";
import { badRequest, conflict, notFound } from "../errors.js";
import * as inv from "../services/inventory.js";
import * as reservations from "../services/reservations.js";
import * as timeclock from "../services/timeclock.js";
import * as reports from "../services/reports.js";
import * as closing from "../services/closing.js";
import { audit } from "../services/audit.js";
import { SoftwareTse } from "../fiscal/software-tse.js";
import { body, param, query, range, user } from "./util.js";

export function registerBackofficeRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const perm = (p: Parameters<typeof requirePermission>[0]) => ({ preHandler: requirePermission(p) });

  // ---------------------------------------------------------------- Catalog extras
  app.get("/api/products/:id/details", async (req) => {
    const id = param(req, "id");
    const product = db.byId("products", id);
    if (!product) throw notFound("product");
    const components = db.all<{ component_id: string; quantity: number; waste_percent: number; cost: number }>(
      "SELECT pc.*, p.name, p.unit, p.cost FROM product_components pc JOIN products p ON p.id = pc.component_id WHERE pc.product_id = ?",
      id,
    );
    return {
      product,
      variants: db.all("SELECT * FROM products WHERE parent_id = ? AND active = 1 ORDER BY sort, name", id),
      modifierGroups: db.all("SELECT g.*, pmg.sort FROM modifier_groups g JOIN product_modifier_groups pmg ON pmg.group_id = g.id WHERE pmg.product_id = ? ORDER BY pmg.sort", id),
      locationPrices: db.all("SELECT plp.*, l.name AS location_name FROM product_location_prices plp JOIN locations l ON l.id = plp.location_id WHERE plp.product_id = ?", id),
      components,
      recipeCost: recipeCost(components.map((c) => ({ ingredientId: c.component_id, quantity: c.quantity, wastePercent: c.waste_percent })), (cid) => components.find((c) => c.component_id === cid)?.cost ?? 0),
      suppliers: db.all("SELECT sp.*, s.name AS supplier_name FROM supplier_products sp JOIN suppliers s ON s.id = sp.supplier_id WHERE sp.product_id = ?", id),
      stock: db.all("SELECT il.*, l.name AS location_name FROM inventory_levels il JOIN locations l ON l.id = il.location_id WHERE il.product_id = ?", id),
      serials: db.all("SELECT * FROM serial_numbers WHERE product_id = ? ORDER BY received_at DESC LIMIT 500", id),
    };
  });

  app.put("/api/products/:id/modifier-groups", perm("catalog.manage"), async (req) => {
    const ids = body(z.array(z.string()), req.body);
    const id = param(req, "id");
    db.tx(() => {
      db.run("DELETE FROM product_modifier_groups WHERE product_id = ?", id);
      ids.forEach((g, i) => db.run("INSERT INTO product_modifier_groups (product_id, group_id, sort) VALUES (?, ?, ?)", id, g, i));
    });
    return { ok: true };
  });

  app.put("/api/products/:id/components", perm("catalog.manage"), async (req) => {
    const comps = body(z.array(z.object({ componentId: z.string(), quantity: z.number().positive(), wastePercent: z.number().min(0).optional(), kind: z.enum(["recipe", "combo"]).optional() })), req.body);
    const id = param(req, "id");
    db.tx(() => {
      db.run("DELETE FROM product_components WHERE product_id = ?", id);
      for (const c of comps) db.insert("product_components", { product_id: id, component_id: c.componentId, quantity: c.quantity, waste_percent: c.wastePercent ?? 0, kind: c.kind ?? "recipe" });
    });
    return { ok: true };
  });

  app.put("/api/products/:id/location-prices", perm("catalog.manage"), async (req) => {
    const rows = body(z.array(z.object({ locationId: z.string(), price: z.number().int(), available: z.boolean().optional() })), req.body);
    const id = param(req, "id");
    db.tx(() => {
      db.run("DELETE FROM product_location_prices WHERE product_id = ?", id);
      for (const r of rows) db.run("INSERT INTO product_location_prices (product_id, location_id, price, available) VALUES (?, ?, ?, ?)", id, r.locationId, r.price, r.available ?? true);
    });
    return { ok: true };
  });

  app.put("/api/products/:id/suppliers", perm("purchasing.manage"), async (req) => {
    const rows = body(z.array(z.object({ supplierId: z.string(), supplierSku: z.string().nullish(), cost: z.number().int(), packSize: z.number().positive().optional() })), req.body);
    const id = param(req, "id");
    db.tx(() => {
      db.run("DELETE FROM supplier_products WHERE product_id = ?", id);
      for (const r of rows) db.run("INSERT INTO supplier_products (supplier_id, product_id, supplier_sku, cost, pack_size) VALUES (?, ?, ?, ?, ?)", r.supplierId, id, r.supplierSku ?? null, r.cost, r.packSize ?? 1);
    });
    return { ok: true };
  });

  /** Generates the variant matrix (e.g. size x colour) for a parent product. */
  app.post("/api/products/:id/variants", perm("catalog.manage"), async (req, reply) => {
    const b = body(z.object({ attributes: z.record(z.string(), z.array(z.string()).min(1)), priceDelta: z.record(z.string(), z.number().int()).optional(), generateBarcodes: z.boolean().optional() }), req.body);
    const parent = db.byId<Record<string, unknown> & { id: string; name: string; sku: string | null; price: number }>("products", param(req, "id"));
    if (!parent) throw notFound("product");
    const keys = Object.keys(b.attributes);
    let combos: Record<string, string>[] = [{}];
    for (const k of keys) combos = combos.flatMap((c) => b.attributes[k].map((v) => ({ ...c, [k]: v })));
    const created = db.tx(() =>
      combos.map((attrs, i) => {
        const suffix = Object.values(attrs).join(" / ");
        const delta = Object.values(attrs).reduce((a, v) => a + (b.priceDelta?.[v] ?? 0), 0);
        const { id: _id, created_at: _c, sku: _s, barcode: _b, attributes: _a, kind: _k, parent_id: _p, ...base } = parent;
        return db.insert("products", {
          ...base,
          kind: "variant",
          parent_id: parent.id,
          name: `${parent.name} ${suffix}`,
          sku: parent.sku ? `${parent.sku}-${Object.values(attrs).map((v) => v.toUpperCase().replace(/\s+/g, "")).join("-")}` : null,
          barcode: b.generateBarcodes ? generateInStoreEan(db.nextNumber("instore_ean")) : null,
          price: parent.price + delta,
          attributes: attrs,
          sort: i,
        });
      }),
    );
    reply.code(201);
    return created;
  });

  app.post("/api/products/import", perm("catalog.manage"), async (req) => {
    const rows = body(z.array(z.record(z.string(), z.any())).max(10_000), req.body);
    let createdCount = 0, updated = 0;
    db.tx(() => {
      for (const r of rows) {
        const existing = r.sku ? db.get<{ id: string }>("SELECT id FROM products WHERE sku = ?", r.sku) : undefined;
        const data = { ...r, price: r.price != null ? Math.round(Number(r.price)) : undefined, cost: r.cost != null ? Math.round(Number(r.cost)) : undefined };
        if (existing) (db.update("products", existing.id, data), updated++);
        else (db.insert("products", { name: r.name ?? "Unnamed", ...data }), createdCount++);
      }
    });
    ctx.events.publish({ type: "catalog.updated" });
    return { created: createdCount, updated };
  });

  // ---------------------------------------------------------------- Inventory
  app.get("/api/inventory", perm("inventory.manage"), async (req) => {
    const q = query(req);
    return inv.stockLevels(ctx, q.location_id, { lowOnly: q.low === "true", q: q.q });
  });
  app.get("/api/inventory/movements", perm("inventory.manage"), async (req) => {
    const q = query(req);
    return db.all(
      `SELECT m.*, p.name AS product_name, l.name AS location_name FROM stock_movements m JOIN products p ON p.id = m.product_id JOIN locations l ON l.id = m.location_id
        WHERE (? IS NULL OR m.product_id = ?) AND (? IS NULL OR m.location_id = ?) ORDER BY m.created_at DESC LIMIT 500`,
      q.product_id ?? null, q.product_id ?? null, q.location_id ?? null, q.location_id ?? null,
    );
  });
  app.post("/api/inventory/adjust", perm("inventory.manage"), async (req) => {
    const b = body(z.object({ productId: z.string(), locationId: z.string(), quantity: z.number(), type: z.enum(["adjustment", "waste", "receipt"]).default("adjustment"), unitCost: z.number().int().optional(), note: z.string().optional() }), req.body);
    return inv.moveStock(ctx, { ...b, employeeId: user(req).sub });
  });
  app.post("/api/inventory/serials", perm("inventory.manage"), async (req) => {
    const b = body(z.object({ productId: z.string(), locationId: z.string(), serials: z.array(z.string().min(1)).min(1), warrantyUntil: z.string().optional() }), req.body);
    return db.tx(() => {
      for (const s of b.serials) {
        if (db.get("SELECT id FROM serial_numbers WHERE product_id = ? AND serial = ?", b.productId, s)) throw conflict(`Serial ${s} already exists`);
        db.insert("serial_numbers", { product_id: b.productId, serial: s, location_id: b.locationId, warranty_until: b.warrantyUntil, received_at: new Date().toISOString() });
      }
      inv.moveStock(ctx, { productId: b.productId, locationId: b.locationId, type: "receipt", quantity: b.serials.length, note: "Serial numbers registered", employeeId: user(req).sub });
      return { added: b.serials.length };
    });
  });
  app.get("/api/serials", perm("inventory.manage"), async (req) => {
    const q = query(req);
    return db.all(
      `SELECT s.*, p.name AS product_name FROM serial_numbers s JOIN products p ON p.id = s.product_id WHERE (? IS NULL OR s.serial LIKE ?) AND (? IS NULL OR s.product_id = ?) ORDER BY s.received_at DESC LIMIT 500`,
      q.q ?? null, `%${q.q ?? ""}%`, q.product_id ?? null, q.product_id ?? null,
    );
  });

  // Purchase orders
  const purchasing = perm("purchasing.manage");
  const poLines = z.array(z.object({ productId: z.string(), quantity: z.number().positive(), unitCost: z.number().int().optional() })).min(1);
  app.get("/api/purchase-orders", purchasing, async (req) => {
    const q = query(req);
    return db.all(
      `SELECT po.*, s.name AS supplier_name, l.name AS location_name, (SELECT SUM(quantity * unit_cost) FROM purchase_order_lines WHERE purchase_order_id = po.id) AS total
         FROM purchase_orders po JOIN suppliers s ON s.id = po.supplier_id JOIN locations l ON l.id = po.location_id
        WHERE (? IS NULL OR po.status = ?) AND (? IS NULL OR po.location_id = ?) ORDER BY po.created_at DESC`,
      q.status ?? null, q.status ?? null, q.location_id ?? null, q.location_id ?? null,
    );
  });
  app.get("/api/purchase-orders/:id", purchasing, async (req) => inv.getPurchaseOrder(ctx, param(req, "id")));
  app.post("/api/purchase-orders", purchasing, async (req, reply) => {
    const b = body(z.object({ supplierId: z.string(), locationId: z.string(), expectedAt: z.string().optional(), notes: z.string().optional(), lines: poLines }), req.body);
    reply.code(201);
    return inv.createPurchaseOrder(ctx, b, user(req).sub);
  });
  app.post("/api/purchase-orders/auto", purchasing, async (req) => inv.autoReorder(ctx, body(z.object({ locationId: z.string() }), req.body).locationId, user(req).sub));
  app.post("/api/purchase-orders/:id/send", purchasing, async (req) => inv.setPurchaseOrderStatus(ctx, param(req, "id"), "ordered"));
  app.post("/api/purchase-orders/:id/cancel", purchasing, async (req) => inv.setPurchaseOrderStatus(ctx, param(req, "id"), "cancelled"));
  app.post("/api/purchase-orders/:id/receive", purchasing, async (req) => {
    const b = body(z.array(z.object({ lineId: z.string(), quantity: z.number().min(0), unitCost: z.number().int().optional(), serials: z.array(z.string()).optional() })), req.body);
    return inv.receivePurchaseOrder(ctx, param(req, "id"), b, user(req).sub);
  });

  // Transfers
  const invPerm = perm("inventory.manage");
  app.get("/api/transfers", invPerm, async () =>
    db.all("SELECT t.*, lf.name AS from_location_name, lt.name AS to_location_name FROM stock_transfers t JOIN locations lf ON lf.id = t.from_location_id JOIN locations lt ON lt.id = t.to_location_id ORDER BY t.created_at DESC"),
  );
  app.get("/api/transfers/:id", invPerm, async (req) => inv.getTransfer(ctx, param(req, "id")));
  app.post("/api/transfers", invPerm, async (req, reply) => {
    const b = body(z.object({ fromLocationId: z.string(), toLocationId: z.string(), notes: z.string().optional(), lines: z.array(z.object({ productId: z.string(), quantity: z.number().positive() })).min(1) }), req.body);
    reply.code(201);
    return inv.createTransfer(ctx, b, user(req).sub);
  });
  app.post("/api/transfers/:id/send", invPerm, async (req) => inv.sendTransfer(ctx, param(req, "id"), user(req).sub));
  app.post("/api/transfers/:id/receive", invPerm, async (req) => inv.receiveTransfer(ctx, param(req, "id"), body(z.array(z.object({ lineId: z.string(), quantity: z.number().min(0) })).optional(), req.body) ?? [], user(req).sub));

  // Stock counts
  app.get("/api/stock-counts", invPerm, async () => db.all("SELECT sc.*, l.name AS location_name FROM stock_counts sc JOIN locations l ON l.id = sc.location_id ORDER BY sc.created_at DESC"));
  app.get("/api/stock-counts/:id", invPerm, async (req) => inv.getCount(ctx, param(req, "id")));
  app.post("/api/stock-counts", invPerm, async (req, reply) => {
    const b = body(z.object({ locationId: z.string(), name: z.string().optional(), categoryId: z.string().optional() }), req.body);
    reply.code(201);
    return inv.createCount(ctx, b.locationId, b.name, b.categoryId, user(req).sub);
  });
  app.post("/api/stock-counts/:id/entries", invPerm, async (req) => inv.recordCount(ctx, param(req, "id"), body(z.array(z.object({ productId: z.string(), counted: z.number(), mode: z.enum(["set", "add"]).optional() })), req.body)));
  app.post("/api/stock-counts/:id/complete", invPerm, async (req) => inv.completeCount(ctx, param(req, "id"), user(req).sub));

  // ---------------------------------------------------------------- Customers, loyalty, gift cards
  const cust = perm("customers.manage");
  app.get("/api/customers/:id/history", cust, async (req) => {
    const id = param(req, "id");
    return {
      orders: db.all("SELECT id, number, receipt_number, total, status, closed_at, location_id FROM orders WHERE customer_id = ? ORDER BY opened_at DESC LIMIT 200", id),
      loyalty: db.all("SELECT * FROM loyalty_transactions WHERE customer_id = ? ORDER BY created_at DESC LIMIT 200", id),
      giftCards: db.all("SELECT * FROM gift_cards WHERE customer_id = ?", id),
      reservations: db.all("SELECT * FROM reservations WHERE customer_id = ? ORDER BY starts_at DESC LIMIT 50", id),
    };
  });
  app.post("/api/customers/:id/loyalty", cust, async (req) => {
    const b = body(z.object({ points: z.number().int(), reason: z.string().min(1) }), req.body);
    const id = param(req, "id");
    db.tx(() => {
      db.run("UPDATE customers SET loyalty_points = MAX(loyalty_points + ?, 0) WHERE id = ?", b.points, id);
      db.insert("loyalty_transactions", { customer_id: id, points: b.points, reason: b.reason });
    });
    audit(ctx, user(req).sub, "loyalty_adjust", "customer", id, b);
    return db.byId("customers", id);
  });
  /** Settles (part of) a house account balance. */
  app.post("/api/customers/:id/settle", cust, async (req) => {
    const b = body(z.object({ amount: z.number().int().positive(), method: z.enum(["cash", "card", "other"]) }), req.body);
    const id = param(req, "id");
    const c = db.byId<{ account_balance: number }>("customers", id);
    if (!c) throw notFound("customer");
    if (b.amount > c.account_balance) throw badRequest("Amount exceeds open balance");
    db.run("UPDATE customers SET account_balance = account_balance - ? WHERE id = ?", b.amount, id);
    audit(ctx, user(req).sub, "account_settle", "customer", id, b);
    return db.byId("customers", id);
  });
  app.get("/api/loyalty/config", async () => db.getSetting<LoyaltyConfig>("loyalty", DEFAULT_LOYALTY));
  app.put("/api/loyalty/config", perm("settings.manage"), async (req) => {
    const b = body(z.object({ enabled: z.boolean(), pointsPerEuro: z.number().min(0), pointValue: z.number().int().min(0), minRedeem: z.number().int().min(0), tiers: z.array(z.object({ id: z.string(), name: z.string(), minSpend: z.number().int(), multiplier: z.number(), discountPercent: z.number().optional() })) }), req.body);
    db.setSetting("loyalty", b);
    return b;
  });

  const gc = perm("giftcards.manage");
  app.get("/api/gift-cards", gc, async (req) => db.all("SELECT * FROM gift_cards WHERE (? IS NULL OR code LIKE ?) ORDER BY created_at DESC LIMIT 500", query(req).q ?? null, `%${(query(req).q ?? "").toUpperCase()}%`));
  app.get("/api/gift-cards/:code", async (req) => {
    const card = db.get<{ id: string }>("SELECT * FROM gift_cards WHERE code = ?", param(req, "code").toUpperCase());
    if (!card) throw notFound("gift card");
    return { ...card, transactions: db.all("SELECT * FROM gift_card_transactions WHERE gift_card_id = ? ORDER BY created_at DESC", card.id) };
  });
  /** Issue a card without sale (e.g. promotional/compensation); not a fiscal sale. */
  app.post("/api/gift-cards", gc, async (req, reply) => {
    const b = body(z.object({ value: z.number().int().positive(), customerId: z.string().nullish(), expiresAt: z.string().nullish(), code: z.string().optional(), reason: z.string().min(1) }), req.body);
    const card = db.insert<{ id: string }>("gift_cards", { code: (b.code ?? generateGiftCardCode()).toUpperCase(), initial_value: b.value, balance: b.value, customer_id: b.customerId, expires_at: b.expiresAt });
    db.insert("gift_card_transactions", { gift_card_id: card.id, amount: b.value, type: "issue" });
    audit(ctx, user(req).sub, "giftcard_issue", "gift_card", card.id, b);
    reply.code(201);
    return db.byId("gift_cards", card.id);
  });
  app.post("/api/gift-cards/:code/status", gc, async (req) => {
    const b = body(z.object({ status: z.enum(["active", "blocked"]) }), req.body);
    const r = db.run("UPDATE gift_cards SET status = ? WHERE code = ?", b.status, param(req, "code").toUpperCase());
    if (!r.changes) throw notFound("gift card");
    audit(ctx, user(req).sub, "giftcard_status", "gift_card", param(req, "code"), b);
    return db.get("SELECT * FROM gift_cards WHERE code = ?", param(req, "code").toUpperCase());
  });

  // ---------------------------------------------------------------- Reservations
  const resv = perm("reservations.manage");
  const resvInput = z.object({
    locationId: z.string(), name: z.string().min(1), phone: z.string().nullish(), email: z.string().nullish(), partySize: z.number().int().min(1),
    startsAt: z.string(), durationMinutes: z.number().int().optional(), tableIds: z.array(z.string()).optional(), notes: z.string().nullish(),
    customerId: z.string().nullish(), source: z.enum(["pos", "online", "phone", "walk_in"]).optional(), status: z.string().optional(), deposit: z.number().int().optional(), tags: z.array(z.string()).optional(),
  });
  app.get("/api/reservations", resv, async (req) => {
    const { from, to, locationId } = range(req);
    if (!locationId) throw badRequest("location_id required");
    return reservations.listReservations(ctx, locationId, from, to);
  });
  app.post("/api/reservations", resv, async (req, reply) => {
    reply.code(201);
    return reservations.createReservation(ctx, body(resvInput, req.body));
  });
  app.patch("/api/reservations/:id", resv, async (req) => reservations.updateReservation(ctx, param(req, "id"), body(resvInput.partial(), req.body)));
  app.get("/api/reservations/suggest", resv, async (req) => {
    const q = query(req);
    return { tableIds: reservations.suggestTables(ctx, q.location_id!, Number(q.party_size ?? 2), q.starts_at!, Number(q.duration ?? 120)) };
  });

  // ---------------------------------------------------------------- Time clock
  app.post("/api/timeclock", async (req) => {
    const b = body(z.object({ action: z.enum(["in", "out", "break_start", "break_end"]), employeeId: z.string().optional(), declaredTips: z.number().int().optional() }), req.body);
    const u = user(req);
    const employeeId = b.employeeId ?? u.sub;
    if (employeeId !== u.sub && !u.perms.includes("timeclock.manage")) throw badRequest("You can only clock yourself in or out");
    return timeclock.clock(ctx, employeeId, b.action, u.loc, b.declaredTips);
  });
  app.get("/api/timeclock/current", async (req) => ({ entry: timeclock.currentEntry(ctx, user(req).sub) ?? null }));
  app.get("/api/timeclock/sheet", perm("timeclock.manage"), async (req) => {
    const { from, to } = range(req);
    return timeclock.timesheet(ctx, from, to, query(req).employee_id);
  });
  app.patch("/api/time-entries/:id", perm("timeclock.manage"), async (req) => {
    const b = body(z.object({ clock_in: z.string().optional(), clock_out: z.string().nullish(), breaks: z.array(z.object({ start: z.string(), end: z.string().nullish() })).optional(), note: z.string().optional() }), req.body);
    audit(ctx, user(req).sub, "time_entry_edit", "time_entry", param(req, "id"), b);
    return db.update("time_entries", param(req, "id"), { ...b, edited_by: user(req).sub });
  });
  app.get("/api/timeclock/tip-pool", perm("timeclock.manage"), async (req) => {
    const { from, to, locationId } = range(req);
    if (!locationId) throw badRequest("location_id required");
    return timeclock.tipPool(ctx, locationId, from, to);
  });

  // ---------------------------------------------------------------- Reports
  const rep = perm("reports.view");
  const reportHandlers: Record<string, (f: ReturnType<typeof range>, q: Record<string, string | undefined>) => unknown> = {
    summary: (f) => reports.salesSummary(ctx, f),
    period: (f, q) => reports.salesByPeriod(ctx, f, (q.granularity as "day") ?? "day"),
    products: (f) => reports.salesByProduct(ctx, f),
    categories: (f) => reports.salesByCategory(ctx, f),
    employees: (f) => reports.salesByEmployee(ctx, f),
    payments: (f) => reports.salesByPaymentMethod(ctx, f),
    types: (f) => reports.salesByType(ctx, f),
    exceptions: (f) => reports.exceptions(ctx, f),
    kitchen: (f) => reports.kitchenPerformance(ctx, f),
    labour: (f) => reports.labourReport(ctx, f),
    abc: (f) => reports.abcAnalysis(ctx, f),
    customers: (f) => reports.topCustomers(ctx, f),
    reservations: (f) => reports.reservationStats(ctx, f),
    inventory: (f) => reports.inventoryValuation(ctx, f.locationId),
  };
  app.get("/api/reports/:name", rep, async (req, reply) => {
    const handler = reportHandlers[param(req, "name")];
    if (!handler) throw notFound("report");
    const data = handler(range(req), query(req));
    if (query(req).format === "csv") {
      const rows = Array.isArray(data) ? data : [data];
      return reply.type("text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${param(req, "name")}.csv"`).send(reports.toCsv(rows as Record<string, unknown>[]));
    }
    return data;
  });

  // ---------------------------------------------------------------- Cash management & closing
  app.post("/api/registers/:id/cash", perm("pos.cash_management"), async (req) => {
    const b = body(z.object({ type: z.enum(["opening", "deposit", "withdrawal", "tip_payout", "transit", "private_withdrawal", "private_deposit"]), amount: z.number().int().positive(), reason: z.string().optional() }), req.body);
    return closing.addCashMovement(ctx, param(req, "id"), b.type, b.amount, b.reason, user(req).sub);
  });
  app.get("/api/registers/:id/x-report", perm("pos.cash_management"), async (req) => closing.shiftReport(ctx, param(req, "id")));
  app.post("/api/registers/:id/close", perm("pos.close_day"), async (req) => {
    const b = body(z.object({ countedCash: z.number().int().min(0), cashCount: z.record(z.string(), z.number()).optional() }), req.body);
    return closing.closeRegister(ctx, param(req, "id"), b.countedCash, user(req).sub, b.cashCount);
  });
  app.get("/api/closings", perm("reports.view"), async (req) =>
    db.all("SELECT c.*, r.name AS register_name FROM closings c JOIN registers r ON r.id = c.register_id WHERE (? IS NULL OR c.register_id = ?) ORDER BY c.created_at DESC LIMIT 500", query(req).register_id ?? null, query(req).register_id ?? null),
  );
  app.get("/api/closings/:id", perm("reports.view"), async (req) => db.byId("closings", param(req, "id")) ?? Promise.reject(notFound("closing")));

  // ---------------------------------------------------------------- Fiscal
  app.get("/api/fiscal/status", perm("fiscal.manage"), async () => {
    const settings = db.getSetting("fiscal", { provider: "software" });
    const info = await ctx.tse().info().catch((e) => ({ error: String(e.message) }));
    const failed = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM fiscal_transactions WHERE error IS NOT NULL")!.n;
    return { settings: { ...settings, fiskaly: undefined }, info, failedTransactions: failed, devices: db.all("SELECT id, provider, serial, signature_algorithm, certified, signature_counter, created_at FROM tse_devices") };
  });
  app.put("/api/fiscal/settings", perm("fiscal.manage"), async (req) => {
    const b = body(z.object({ provider: z.enum(["software", "fiskaly"]), fiskaly: z.object({ apiKey: z.string(), apiSecret: z.string(), tssId: z.string(), baseUrl: z.string().optional() }).optional() }), req.body);
    db.setSetting("fiscal", b);
    if (b.provider === "fiskaly") {
      ctx.events.emit("fiscal.reconfigured");
      const info = await ctx.tse().info();
      db.run("INSERT INTO tse_devices (provider, serial, public_key, signature_algorithm, time_format, certificate, certified) VALUES ('fiskaly', ?, ?, ?, ?, ?, 1)", info.serialNumber, info.publicKey, info.signatureAlgorithm, info.timeFormat, info.certificate ?? null);
    } else SoftwareTse.ensureDevice(db);
    ctx.events.emit("fiscal.reconfigured");
    audit(ctx, user(req).sub, "fiscal_settings", "settings", "fiscal", { provider: b.provider });
    return { ok: true };
  });
  app.get("/api/fiscal/transactions", perm("fiscal.manage"), async (req) => {
    const { from, to } = range(req);
    return db.all("SELECT * FROM fiscal_transactions WHERE created_at >= ? AND created_at < ? ORDER BY created_at DESC LIMIT 2000", from, to);
  });
  app.get("/api/fiscal/dsfinvk", perm("fiscal.manage"), async (req, reply) => {
    const q = query(req);
    const from = q.from ?? new Date().toISOString().slice(0, 10);
    const exp = closing.dsfinvkExport(ctx, from, q.to ?? from, q.register_id);
    audit(ctx, user(req).sub, "dsfinvk_export", "fiscal", undefined, { from, to: q.to });
    if (q.format === "json") return exp.files;
    return reply.type("application/zip").header("content-disposition", `attachment; filename="dsfinvk_${from}_${q.to ?? from}.zip"`).send(closing.zipFiles(exp.files));
  });
  app.get("/api/fiscal/tse-export", perm("fiscal.manage"), async (_req, reply) => {
    const tse = ctx.tse();
    if (!tse.exportTar) throw badRequest("The configured TSE provider offers its TAR export in the provider dashboard");
    return reply.type("application/x-tar").send(Buffer.from(await tse.exportTar()));
  });

  // ---------------------------------------------------------------- Settings & audit
  const SETTINGS_KEYS = ["company", "reservations", "terminals", "pos", "online_ordering", "giftcard_validity_years", "receipt"];
  app.get("/api/settings", async () => Object.fromEntries(SETTINGS_KEYS.map((k) => [k, db.getSetting(k, null)])));
  app.put("/api/settings/:key", perm("settings.manage"), async (req) => {
    const key = param(req, "key");
    if (!SETTINGS_KEYS.includes(key)) throw notFound("setting");
    db.setSetting(key, req.body);
    audit(ctx, user(req).sub, "settings", "settings", key);
    return db.getSetting(key, null);
  });
  app.get("/api/audit-log", perm("settings.manage"), async (req) => {
    const { from, to } = range(req);
    return db.all("SELECT a.*, e.first_name AS employee FROM audit_log a LEFT JOIN employees e ON e.id = a.employee_id WHERE a.created_at >= ? AND a.created_at < ? ORDER BY a.created_at DESC LIMIT 2000", from, to);
  });
}
