import type { FastifyInstance } from "fastify";
import { z } from "zod";
import type { Permission, VatId } from "@payrio/core";
import { requireAnyPermission, requirePermission } from "../auth.js";
import type { Ctx } from "../context.js";
import { badRequest, notFound } from "../errors.js";
import * as bar from "../services/bar.js";
import * as invoices from "../services/invoices.js";
import * as lots from "../services/lots.js";
import * as payroll from "../services/payroll.js";
import { printEntertainmentReceipt } from "../services/printing.js";
import * as tabs from "../services/tabs.js";
import { handleSumUpWebhook } from "../services/terminal.js";
import { body, param, query, range, user } from "./util.js";

/**
 * Bar tabs with pre-authorisation, container deposits, entertainment receipts, invoices
 * with e-invoice XML, lots and best-before dates, payroll export, commissions, customer
 * group prices, bar stock count by weight, pickup and menu boards.
 */
export function registerBusinessRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const perm = (p: Permission) => ({ preHandler: requirePermission(p) });
  const sell = perm("pos.sell");
  const money = z.number().int();
  const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
  const pub = { config: { public: true } };

  // ------------------------------------------------------------------ bar tabs
  app.get("/api/tabs", sell, async (req) => tabs.listTabs(ctx, query(req).locationId));
  app.get("/api/tabs/:orderId", sell, async (req) => tabs.tabDetail(ctx, param(req, "orderId")));
  app.post("/api/tabs", sell, async (req) => {
    const b = body(z.object({ locationId: z.string(), registerId: z.string().nullish(), orderId: z.string().nullish(), name: z.string().min(1).max(60), limit: money.positive(), tableId: z.string().nullish(), customerId: z.string().nullish() }), req.body);
    return tabs.openTab(ctx, b, user(req));
  });
  app.post("/api/tabs/:orderId/close", sell, async (req) => tabs.closeTab(ctx, param(req, "orderId"), body(z.object({ tip: money.min(0).optional(), printReceipt: z.boolean().optional() }), req.body ?? {}), user(req)));
  app.post("/api/tabs/:orderId/release", sell, async (req) => tabs.releaseTab(ctx, param(req, "orderId"), user(req)));

  // ------------------------------------------------------------------ deposits (Pfand) and entertainment receipt
  app.get("/api/deposit-items", sell, async () => bar.depositItems(ctx));
  app.post("/api/orders/:id/deposit-returns", sell, async (req) => bar.addDepositReturn(ctx, param(req, "id"), body(z.object({ productId: z.string(), quantity: z.number().int().positive().max(500) }), req.body), user(req)));
  app.post("/api/orders/:id/entertainment-receipt", sell, async (req) => {
    const b = body(z.object({ occasion: z.string().min(1).max(200), attendees: z.array(z.string().min(1).max(100)).min(1).max(50), host: z.string().min(1).max(100), place: z.string().max(200).optional(), date: z.string().max(20).optional(), printerId: z.string().optional() }), req.body);
    return printEntertainmentReceipt(ctx, param(req, "id"), b, { printerId: b.printerId });
  });

  // ------------------------------------------------------------------ cloud card terminals
  app.post("/api/webhooks/terminals/sumup", pub, async (req) => handleSumUpWebhook(db, (req.body ?? {}) as never));

  // ------------------------------------------------------------------ invoices / e-invoices
  const inv = perm("customers.manage");
  // the accountant may read invoices and download them, but not issue or cancel them
  const invRead = { preHandler: requireAnyPermission("customers.manage", "accounting.export") };
  app.get("/api/invoices", invRead, async (req) => {
    const q = query(req);
    return invoices.listInvoices(ctx, { status: q.status, customerId: q.customerId, from: q.from, to: q.to, q: q.q });
  });
  app.get("/api/invoices/:id", invRead, async (req) => invoices.getInvoice(ctx, param(req, "id")));
  const party = z.object({ name: z.string().optional(), street: z.string().nullish(), zip: z.string().nullish(), city: z.string().nullish(), country: z.string().nullish(), vatId: z.string().nullish(), email: z.string().nullish(), contactName: z.string().nullish() });
  const options = { customerId: z.string().nullish(), buyer: party.nullish(), buyerReference: z.string().max(100).nullish(), dueDays: z.number().int().min(0).max(120).nullish(), notes: z.string().max(1000).nullish(), deliveryDate: date.nullish() };
  app.post("/api/orders/:id/invoice", inv, async (req) => invoices.invoiceFromOrder(ctx, param(req, "id"), body(z.object(options), req.body ?? {}), user(req).sub));
  app.post("/api/invoices", inv, async (req) => {
    const b = body(
      z.object({
        ...options,
        locationId: z.string(),
        paid: money.min(0).optional(),
        lines: z.array(z.object({ name: z.string().min(1).max(200), quantity: z.number().positive(), unitPrice: money, vatId: z.number().int().min(1).max(7), unit: z.string().nullish() })).min(1).max(200),
      }),
      req.body,
    );
    return invoices.manualInvoice(ctx, { ...b, lines: b.lines.map((l) => ({ ...l, vatId: l.vatId as VatId })) }, user(req).sub);
  });
  app.post("/api/invoices/:id/credit", inv, async (req) => invoices.creditInvoice(ctx, param(req, "id"), body(z.object({ reason: z.string().min(1).max(300) }), req.body).reason, user(req).sub));
  app.post("/api/invoices/:id/pay", inv, async (req) => invoices.markInvoicePaid(ctx, param(req, "id"), body(z.object({ amount: money.positive().optional() }), req.body ?? {}).amount));
  app.post("/api/invoices/:id/send", inv, async (req) => invoices.sendInvoice(ctx, param(req, "id"), body(z.object({ email: z.string().email().nullish() }), req.body ?? {}).email));
  app.get("/api/invoices/:id/xml", invRead, async (req, reply) => {
    const profile = query(req).profile === "en16931" ? "en16931" : query(req).profile === "xrechnung" ? "xrechnung" : undefined;
    const row = db.byId<{ number: string }>("invoices", param(req, "id"));
    if (!row) throw notFound("invoice");
    reply.header("content-type", "application/xml; charset=utf-8").header("content-disposition", `attachment; filename="${row.number}.xml"`);
    return invoices.invoiceXml(ctx, param(req, "id"), profile);
  });
  app.get("/api/invoices/:id/html", invRead, async (req, reply) => reply.header("content-type", "text/html; charset=utf-8").send(invoices.invoiceHtml(ctx, param(req, "id"), query(req).lang)));

  // ------------------------------------------------------------------ lots and best-before dates
  const invPerm = perm("inventory.manage");
  app.get("/api/lots", invPerm, async (req) => {
    const q = query(req);
    return lots.listLots(ctx, { locationId: q.locationId, productId: q.productId, expiringDays: q.expiringDays != null && q.expiringDays !== "" ? Number(q.expiringDays) : undefined, q: q.q });
  });
  app.get("/api/lots/trace", invPerm, async (req) => {
    const lot = query(req).lot;
    if (!lot) throw badRequest("lot required");
    return lots.traceLot(ctx, lot);
  });
  app.post("/api/lots/:id/write-off", invPerm, async (req) => lots.writeOffLot(ctx, param(req, "id"), body(z.object({ reason: z.string().min(1).max(100) }), req.body ?? { reason: "expired" }).reason, user(req).sub));

  // ------------------------------------------------------------------ bar stock count by weight
  app.post("/api/stock-counts/:id/weights", invPerm, async (req) =>
    bar.countByWeight(ctx, param(req, "id"), body(z.array(z.object({ productId: z.string(), fullBottles: z.number().min(0).optional(), weightsGrams: z.array(z.number().min(0).max(10_000)).max(50) })).min(1), req.body)),
  );

  // ------------------------------------------------------------------ payroll and commission
  app.get("/api/payroll", { preHandler: requireAnyPermission("timeclock.manage", "accounting.export") }, async (req) => {
    const month = query(req).month ?? new Date().toISOString().slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(month)) throw badRequest("month must be YYYY-MM");
    return payroll.payrollMonth(ctx, month);
  });
  app.get("/api/payroll/export", { preHandler: requireAnyPermission("timeclock.manage", "accounting.export") }, async (req, reply) => {
    const q = query(req);
    const month = q.month ?? new Date().toISOString().slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(month)) throw badRequest("month must be YYYY-MM");
    const out = payroll.payrollExport(ctx, month, q.format === "csv" ? "csv" : "lodas");
    reply.header("content-type", out.contentType).header("content-disposition", `attachment; filename="${out.filename}"`);
    return out.body;
  });
  app.get("/api/reports/commissions", perm("reports.view"), async (req) => {
    const r = range(req);
    return payroll.commissions(ctx, r.from, r.to);
  });

  // ------------------------------------------------------------------ customer group prices
  app.get("/api/customer-groups/:id/prices", perm("customers.manage"), async (req) =>
    db.all("SELECT gp.product_id, gp.price, p.name, p.price AS list_price FROM customer_group_prices gp JOIN products p ON p.id = gp.product_id WHERE gp.group_id = ? ORDER BY p.name", param(req, "id")),
  );
  app.put("/api/customer-groups/:id/prices", perm("customers.manage"), async (req) => {
    const id = param(req, "id");
    if (!db.byId("customer_groups", id)) throw notFound("customer group");
    const rows = body(z.array(z.object({ productId: z.string(), price: money.min(0) })).max(5000), req.body);
    db.tx(() => {
      db.run("DELETE FROM customer_group_prices WHERE group_id = ?", id);
      for (const r of rows) db.run("INSERT INTO customer_group_prices (group_id, product_id, price) VALUES (?, ?, ?)", id, r.productId, r.price);
    });
    return { saved: rows.length };
  });

  // ------------------------------------------------------------------ public boards
  // Pickup screen: order numbers in preparation and ready for pickup (no names, no amounts).
  app.get("/api/public/locations/:id/pickup-board", pub, async (req) => {
    const since = new Date(Date.now() - 3 * 3600_000).toISOString();
    const rows = db.all<{ number: number; status: string; ready: number; open: number; served: number; updated_at: string; type: string }>(
      `SELECT o.number, o.status, o.type, o.updated_at,
              SUM(CASE WHEN l.status = 'ready' THEN 1 ELSE 0 END) AS ready,
              SUM(CASE WHEN l.status IN ('sent', 'preparing') THEN 1 ELSE 0 END) AS open,
              SUM(CASE WHEN l.status = 'served' THEN 1 ELSE 0 END) AS served
         FROM orders o JOIN order_lines l ON l.order_id = o.id AND l.status != 'voided' AND l.kitchen_station_id IS NOT NULL
        WHERE o.location_id = ? AND o.type IN ('takeaway', 'online', 'delivery', 'retail') AND o.opened_at >= ? AND o.status IN ('open', 'paid', 'parked')
        GROUP BY o.id ORDER BY o.opened_at`,
      param(req, "id"),
      since,
    );
    const recentReady = new Date(Date.now() - 15 * 60_000).toISOString();
    return {
      preparing: rows.filter((r) => r.open > 0).map((r) => r.number),
      ready: rows.filter((r) => r.open === 0 && r.ready > 0 && r.updated_at >= recentReady).map((r) => r.number),
    };
  });
  // Digital menu board: categories with available products and prices
  app.get("/api/public/locations/:id/menu-board", pub, async (req) => {
    const locationId = param(req, "id");
    const loc = db.byId<{ name: string }>("locations", locationId);
    if (!loc) throw notFound("location");
    const products = db.all<{ id: string; name: string; description: string | null; category_id: string | null; price: number; image_url: string | null; allergens: string[]; tags: string[]; sold_out: boolean; plp_price: number | null }>(
      `SELECT p.id, p.name, p.description, p.category_id, p.price, p.image_url, p.allergens_json, p.tags_json, p.sold_out, plp.price AS plp_price
         FROM products p LEFT JOIN product_location_prices plp ON plp.product_id = p.id AND plp.location_id = ?
        WHERE p.active = 1 AND p.kind NOT IN ('ingredient', 'gift_card') AND p.is_deposit = 0 AND p.parent_id IS NULL AND COALESCE(plp.available, 1) = 1 ORDER BY p.sort, p.name`,
      locationId,
    );
    const cats = db.all<{ id: string; name: string; color: string | null }>("SELECT id, name, color FROM categories WHERE visible_pos = 1 ORDER BY sort, name");
    return {
      location: loc.name,
      categories: cats
        .map((c) => ({ ...c, products: products.filter((p) => p.category_id === c.id).map((p) => ({ id: p.id, name: p.name, description: p.description, price: p.plp_price ?? p.price, image_url: p.image_url, allergens: p.allergens, tags: p.tags, sold_out: p.sold_out })) }))
        .filter((c) => c.products.length),
    };
  });
}
