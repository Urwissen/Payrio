import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { barcodeSvg, escapeXml, formatMoney, xlsxFiles } from "@payrio/core";
import { requireAnyPermission, requirePermission } from "../auth.js";
import type { Ctx } from "../context.js";
import { badRequest, HttpError, notFound } from "../errors.js";
import { answerAnalyticsQuestion, extractSupplierDocument, SupplierDocument } from "../integrations/ai.js";
import { extractXmlFromPdf, isEInvoiceXml, parseEInvoiceXml } from "../integrations/einvoice-import.js";
import { getIntegration, INTEGRATION_DEFAULTS, IntegrationKey, isConfigured, maskSecrets, saveIntegration } from "../integrations/config.js";
import { ADAPTERS, Platform } from "../integrations/delivery.js";
import { IntegrationError } from "../integrations/http.js";
import { availableMethods } from "../integrations/payments.js";
import { JOBS, runDueJobs } from "../jobs.js";
import { zipFiles } from "../services/closing.js";
import * as accounting from "../services/accounting.js";
import * as delivery from "../services/delivery.js";
import * as quality from "../services/quality.js";
import * as gastro from "../services/gastro.js";
import { feeds } from "../services/google-reserve.js";
import * as marketing from "../services/marketing.js";
import { emailReceipt, queueMessage, smsReceipt } from "../services/messaging.js";
import * as online from "../services/online-payments.js";
import * as reports from "../services/reports.js";
import * as retail from "../services/retail.js";
import * as shops from "../services/shops.js";
import { shipShipment } from "../services/storefront.js";
import * as waybills from "../services/waybills.js";
import { createApiKey } from "../services/webhooks.js";
import { registerCrud } from "./crud.js";
import { body, param, query, range, user } from "./util.js";

/**
 * Back-office and POS endpoints for the integrations and the extended workflows.
 * Public webhooks and guest endpoints live in routes/webhooks.ts and routes/storefront.ts.
 */
export function registerIntegrationRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const perm = (p: Parameters<typeof requirePermission>[0]) => ({ preHandler: requirePermission(p) });
  const admin = perm("integrations.manage");
  const sell = perm("pos.sell");
  const userWithReg = (req: FastifyRequest) => ({ ...user(req), reg: user(req).reg });
  const money = z.number().int();
  const integrationKeys = Object.keys(INTEGRATION_DEFAULTS) as IntegrationKey[];

  // ------------------------------------------------------------ settings & status
  app.get("/api/integrations", admin, async () =>
    Object.fromEntries(integrationKeys.map((k) => [k, { configured: isConfigured(db, k), settings: maskSecrets(getIntegration(db, k) as object) }])),
  );
  app.get("/api/integrations/:key", admin, async (req) => {
    const key = param(req, "key") as IntegrationKey;
    if (!integrationKeys.includes(key)) throw notFound("integration");
    return { configured: isConfigured(db, key), settings: maskSecrets(getIntegration(db, key) as object) };
  });
  app.put("/api/integrations/:key", admin, async (req) => {
    const key = param(req, "key") as IntegrationKey;
    if (!integrationKeys.includes(key)) throw notFound("integration");
    if (!req.body || typeof req.body !== "object") throw badRequest("Settings object expected");
    saveIntegration(db, key, req.body as never);
    return { configured: isConfigured(db, key), settings: maskSecrets(getIntegration(db, key) as object) };
  });
  app.get("/api/integration-log", admin, async (req) => {
    const q = query(req);
    return db.all(`SELECT * FROM integration_log ${q.integration ? "WHERE integration = ?" : ""} ORDER BY created_at DESC LIMIT 300`, ...(q.integration ? [q.integration] : []));
  });
  app.get("/api/jobs", admin, async () => JOBS.map((j) => ({ name: j.name, everyMinutes: j.everyMinutes, ...(db.get("SELECT last_run_at, last_error FROM job_runs WHERE name = ?", j.name) ?? {}) })));
  app.post("/api/jobs/run", admin, async () => {
    db.run("DELETE FROM job_runs");
    await runDueJobs(ctx);
    return { ok: true };
  });
  app.get("/api/config", async () => ({ locale: getIntegration(db, "locale"), payments: availableMethods(db) }));

  // ------------------------------------------------------------ online / crypto payments at the POS
  app.get("/api/orders/:id/online-payments", sell, async (req) => db.all("SELECT * FROM online_payments WHERE order_id = ? ORDER BY created_at DESC", param(req, "id")));
  app.post("/api/orders/:id/online-payments", sell, async (req) => {
    const b = body(z.object({ method: z.enum(["online", "crypto"]), amount: money.positive().optional(), tip: money.min(0).optional(), provider: z.enum(["stripe", "btcpay", "coinbase", "simulator"]).optional(), kind: z.enum(["pos", "link"]).default("pos") }), req.body);
    return online.startOnlinePayment(ctx, {
      orderId: param(req, "id"), kind: b.kind, method: b.method, tip: b.tip, provider: b.provider,
      split: b.amount ? { mode: "amount", amount: b.amount } : { mode: "full" }, returnUrl: `${ctx.config.publicBaseUrl}/paid`,
    });
  });
  app.post("/api/orders/:id/payment-link", sell, async (req) => {
    const b = body(z.object({ method: z.enum(["online", "crypto"]).default("online"), email: z.string().email().optional(), phone: z.string().min(5).optional(), amount: money.positive().optional() }), req.body);
    const p = await online.startOnlinePayment(ctx, { orderId: param(req, "id"), kind: "link", method: b.method, split: b.amount ? { mode: "amount", amount: b.amount } : { mode: "full" }, email: b.email, returnUrl: `${ctx.config.publicBaseUrl}/paid` });
    const text = `Bitte bezahlen Sie ${formatMoney(p.amount)} hier: ${p.checkout_url}`;
    if (b.email) queueMessage(ctx, { channel: "email", recipient: b.email, subject: "Zahlungslink", body: text, purpose: "payment_link", referenceId: p.id });
    if (b.phone) queueMessage(ctx, { channel: "sms", recipient: b.phone, body: text, purpose: "payment_link", referenceId: p.id });
    return p;
  });
  app.post("/api/online-payments/:id/cancel", sell, async (req) => online.setOnlinePaymentStatus(ctx, param(req, "id"), "cancelled"));
  app.post("/api/online-payments/:id/confirm", perm("pos.cash_management"), async (req) => {
    // manual confirmation, e.g. when a provider webhook could not reach the server
    const p = db.byId<{ provider: string }>("online_payments", param(req, "id"));
    if (!p) throw notFound("payment");
    if (p.provider !== "simulator" && !user(req).perms.includes("settings.manage")) throw new HttpError(403, "Only owners can confirm provider payments by hand");
    return online.confirmOnlinePayment(ctx, param(req, "id"));
  });

  // ------------------------------------------------------------ digital receipts & customer display
  app.post("/api/orders/:id/send-receipt", sell, async (req) => {
    const b = body(z.object({ email: z.string().email().optional(), phone: z.string().min(5).optional(), gift: z.boolean().optional() }), req.body);
    if (!b.email && !b.phone) throw badRequest("E-mail or phone required");
    const out = [];
    if (b.email) out.push(emailReceipt(ctx, param(req, "id"), b.email, { gift: b.gift }));
    if (b.phone) out.push(smsReceipt(ctx, param(req, "id"), b.phone));
    return { queued: out.length };
  });
  app.post("/api/registers/:id/display", sell, async (req) => {
    ctx.events.publish({ type: "display.update", registerId: param(req, "id"), payload: req.body ?? null });
    return { ok: true };
  });

  // ------------------------------------------------------------ delivery platforms
  registerCrud(app, ctx, {
    path: "delivery/connections", table: "delivery_connections", permission: "integrations.manage", readPermission: "pos.sell", filters: ["location_id", "platform"], orderBy: "created_at",
    schema: z.object({ location_id: z.string(), platform: z.enum(["wolt", "glovo", "bolt", "uber_eats", "lieferando"]), external_store_id: z.string().min(1), credentials: z.record(z.string(), z.string()).default({}), auto_accept: z.boolean().default(true), prep_minutes: z.number().int().min(1).max(240).default(20), active: z.boolean().default(true) }) as never,
    beforeWrite: (_c, data, existing) => {
      // keep stored secrets when the browser sends back masked values
      if (existing && data.credentials) {
        const old = (existing.credentials ?? {}) as Record<string, string>;
        data.credentials = Object.fromEntries(Object.entries(data.credentials as Record<string, string>).map(([k, v]) => [k, v.startsWith("••••") ? old[k] : v]));
      }
      return data;
    },
    afterRead: (_c, row) => ({ ...row, credentials: maskSecretsAll(row.credentials as Record<string, string>), webhook_url: `${ctx.config.publicBaseUrl.replace(/\/$/, "")}/api/webhooks/delivery/${row.platform}/${row.id}` }),
  });
  app.get("/api/delivery/orders", sell, async (req) => {
    const q = query(req);
    return db.all(
      `SELECT d.id, d.platform, d.external_id, d.order_id, d.status, d.error, d.created_at, o.number, o.name, o.total, o.type, o.location_id
         FROM delivery_orders d LEFT JOIN orders o ON o.id = d.order_id ${q.status ? "WHERE d.status = ?" : ""} ORDER BY d.created_at DESC LIMIT 200`,
      ...(q.status ? [q.status] : []),
    );
  });
  app.post("/api/delivery/orders/:id/accept", sell, async (req) => delivery.acceptDeliveryOrder(ctx, param(req, "id"), body(z.object({ prepMinutes: z.number().int().min(1).max(240).optional() }), req.body)));
  app.post("/api/delivery/orders/:id/reject", sell, async (req) => delivery.rejectDeliveryOrder(ctx, param(req, "id"), body(z.object({ reason: z.string().min(1).max(200) }), req.body).reason));
  app.post("/api/delivery/connections/:id/sync-menu", admin, async (req) => delivery.syncMenu(ctx, param(req, "id")));
  app.post("/api/delivery/connections/:id/test-order", admin, async (req) => {
    // Simulates an incoming platform order to test the flow without platform access
    const conn = delivery.getConnection(ctx, param(req, "id"));
    const menu = delivery.buildMenu(ctx, conn.location_id).filter((m) => m.available).slice(0, 2);
    if (!menu.length) throw badRequest("No online products at this location");
    return delivery.ingestOrder(ctx, { ...conn, auto_accept: false }, {
      externalId: `test-${Date.now()}`, displayId: String(Math.floor(Math.random() * 9000) + 1000), type: "delivery", customerName: "Test Gast", customerPhone: "+49 30 1234567", address: "Teststraße 1, 10115 Berlin",
      items: menu.map((m) => ({ ref: m.id, name: m.name, quantity: 1, unitPrice: m.price, options: [] })), total: menu.reduce((s, m) => s + m.price, 0), paidOnline: true,
    });
  });

  // ------------------------------------------------------------ RS.ge waybills
  app.get("/api/waybills", perm("inventory.manage"), async (req) => {
    const q = query(req);
    return db.all(`SELECT * FROM waybills ${q.direction ? "WHERE direction = ?" : ""} ORDER BY COALESCE(rs_created_at, created_at) DESC LIMIT 300`, ...(q.direction ? [q.direction] : []));
  });
  app.get("/api/waybills/:id", perm("inventory.manage"), async (req) => db.byId("waybills", param(req, "id")) ?? Promise.reject(notFound("waybill")));
  app.post("/api/waybills/sync", perm("inventory.manage"), async (req) => waybills.pollIncomingWaybills(ctx, body(z.object({ days: z.number().int().min(1).max(60).optional() }), req.body).days));
  app.post("/api/waybills/:id/confirm", perm("inventory.manage"), async (req) => {
    const b = body(z.object({ locationId: z.string().optional(), lines: z.array(z.object({ index: z.number().int(), productId: z.string().nullable() })).optional() }), req.body);
    return waybills.confirmIncomingWaybill(ctx, param(req, "id"), { ...b, employeeId: user(req).sub });
  });
  app.post("/api/waybills/:id/reject", perm("inventory.manage"), async (req) => waybills.rejectIncomingWaybill(ctx, param(req, "id")));
  app.post("/api/waybills", perm("inventory.manage"), async (req) => {
    const b = body(z.object({
      type: z.number().int().min(1).max(6).default(2), buyerTin: z.string().optional(), buyerName: z.string().optional(), startAddress: z.string().min(1), endAddress: z.string().min(1),
      driverTin: z.string().optional(), carNumber: z.string().optional(), locationId: z.string(), orderId: z.string().optional(), activate: z.boolean().optional(),
      lines: z.array(z.object({ productId: z.string().optional(), name: z.string().optional(), quantity: z.number().positive(), price: money.min(0), unitId: z.number().int().optional() })).min(1),
    }), req.body);
    return waybills.createOutgoingWaybill(ctx, b);
  });
  app.post("/api/waybills/:id/close", perm("inventory.manage"), async (req) => waybills.closeOutgoingWaybill(ctx, param(req, "id")));
  app.post("/api/integrations/rsge/check", admin, async () => waybills.rsClient(ctx).checkServiceUser());

  // ------------------------------------------------------------ web shop admin
  app.get("/api/shipments", perm("inventory.manage"), async (req) => {
    const q = query(req);
    return db.all(`SELECT s.*, o.number, o.name, o.customer_email, o.total FROM shipments s JOIN orders o ON o.id = s.order_id ${q.status ? "WHERE s.status = ?" : ""} ORDER BY s.created_at DESC LIMIT 300`, ...(q.status ? [q.status] : []));
  });
  app.post("/api/shipments/:id/ship", perm("inventory.manage"), async (req) => shipShipment(ctx, param(req, "id"), body(z.object({ carrier: z.string().min(1), trackingNumber: z.string().min(1), trackingUrl: z.string().url().optional() }), req.body)));
  app.post("/api/shipments/:id/delivered", perm("inventory.manage"), async (req) => db.update("shipments", param(req, "id"), { status: "delivered" }));
  registerCrud(app, ctx, {
    path: "subscriptions", table: "subscriptions", permission: "customers.manage", readPermission: "customers.manage", filters: ["customer_id", "status"], orderBy: "next_date",
    schema: z.object({ customer_id: z.string(), location_id: z.string(), items: z.array(z.object({ productId: z.string(), quantity: z.number().positive() })).min(1), interval: z.enum(["week", "month", "quarter"]), fulfillment: z.enum(["shipping", "pickup"]).default("shipping"), next_date: z.string(), status: z.enum(["active", "paused", "cancelled"]).default("active") }) as never,
  });
  app.get("/api/carts/abandoned", perm("customers.manage"), async () => db.all("SELECT id, email, total, reminded_at, updated_at FROM carts WHERE order_id IS NULL AND email IS NOT NULL ORDER BY updated_at DESC LIMIT 200"));

  // ------------------------------------------------------------ retail workflows
  const quoteSchema = z.object({ locationId: z.string(), customerId: z.string().nullish(), validUntil: z.string().nullish(), notes: z.string().nullish(), discount: z.object({ type: z.enum(["percent", "amount"]), value: z.number() }).nullish(), lines: z.array(z.object({ productId: z.string().nullish(), name: z.string().optional(), quantity: z.number().positive(), unitPrice: money.optional(), vatId: z.number().int().min(1).max(7).optional(), discount: z.object({ type: z.enum(["percent", "amount"]), value: z.number() }).nullish() })).min(1) });
  app.get("/api/quotes", sell, async () => db.all("SELECT q.*, TRIM(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')) AS customer_name FROM quotes q LEFT JOIN customers c ON c.id = q.customer_id ORDER BY q.created_at DESC LIMIT 300"));
  app.get("/api/quotes/:id", sell, async (req) => db.byId("quotes", param(req, "id")) ?? Promise.reject(notFound("quote")));
  app.post("/api/quotes", sell, async (req) => retail.saveQuote(ctx, null, body(quoteSchema, req.body) as never, user(req).sub));
  app.put("/api/quotes/:id", sell, async (req) => retail.saveQuote(ctx, param(req, "id"), body(quoteSchema, req.body) as never));
  app.post("/api/quotes/:id/send", sell, async (req) => retail.sendQuote(ctx, param(req, "id"), body(z.object({ email: z.string().email() }), req.body).email));
  app.post("/api/quotes/:id/convert", sell, async (req) => retail.convertQuote(ctx, param(req, "id"), userWithReg(req)));
  app.post("/api/quotes/:id/status", sell, async (req) => db.update("quotes", param(req, "id"), { status: body(z.object({ status: z.enum(["accepted", "declined", "expired"]) }), req.body).status }));

  app.post("/api/deposits", sell, async (req) => retail.createDepositOrder(ctx, body(z.object({ locationId: z.string(), customerId: z.string().nullish(), amount: money.positive(), note: z.string().min(1) }), req.body), userWithReg(req)));
  app.get("/api/customers/:id/deposits", sell, async (req) => retail.openDeposits(ctx, param(req, "id")));
  app.post("/api/orders/:id/redeem-deposit", sell, async (req) => retail.redeemDeposit(ctx, param(req, "id"), body(z.object({ depositOrderId: z.string() }), req.body).depositOrderId, userWithReg(req)));
  app.post("/api/orders/:id/layaway", sell, async (req) => retail.startLayaway(ctx, param(req, "id"), body(z.object({ dueDate: z.string() }), req.body).dueDate));
  app.get("/api/layaways", sell, async () => db.all("SELECT o.*, TRIM(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')) AS customer_name FROM orders o LEFT JOIN customers c ON c.id = o.customer_id WHERE o.layaway = 1 AND o.status IN ('open', 'parked') ORDER BY o.due_date"));

  app.get("/api/special-orders", sell, async () => db.all("SELECT s.*, p.name AS product_name, TRIM(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')) AS customer_name FROM special_orders s LEFT JOIN products p ON p.id = s.product_id LEFT JOIN customers c ON c.id = s.customer_id ORDER BY s.created_at DESC LIMIT 300"));
  app.post("/api/special-orders", sell, async (req) => retail.createSpecialOrder(ctx, body(z.object({ locationId: z.string(), customerId: z.string().nullish(), productId: z.string().nullish(), description: z.string().nullish(), quantity: z.number().positive().default(1), unitPrice: money.nullish(), supplierId: z.string().nullish(), notes: z.string().nullish() }), req.body)));
  app.post("/api/special-orders/:id/order", perm("purchasing.manage"), async (req) => retail.orderSpecialOrder(ctx, param(req, "id"), user(req).sub));
  app.post("/api/special-orders/:id/arrived", sell, async (req) => retail.specialOrderArrived(ctx, param(req, "id")));
  app.post("/api/special-orders/:id/status", sell, async (req) => db.update("special_orders", param(req, "id"), { status: body(z.object({ status: z.enum(["completed", "cancelled"]) }), req.body).status, updated_at: new Date().toISOString() }));

  app.get("/api/service-orders", sell, async (req) => {
    const q = query(req);
    return db.all(`SELECT s.*, TRIM(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')) AS customer_name, e.first_name AS technician FROM service_orders s LEFT JOIN customers c ON c.id = s.customer_id LEFT JOIN employees e ON e.id = s.technician_id ${q.status ? "WHERE s.status = ?" : ""} ORDER BY s.created_at DESC LIMIT 300`, ...(q.status ? [q.status] : []));
  });
  app.get("/api/service-orders/:id", sell, async (req) => db.byId("service_orders", param(req, "id")) ?? Promise.reject(notFound("service order")));
  app.post("/api/service-orders", sell, async (req) => retail.createServiceOrder(ctx, body(z.object({ locationId: z.string(), customerId: z.string().nullish(), itemDescription: z.string().min(1), serial: z.string().nullish(), problem: z.string().nullish(), estimate: money.nullish(), dueAt: z.string().nullish(), technicianId: z.string().nullish() }), req.body), user(req).sub));
  app.put("/api/service-orders/:id", sell, async (req) =>
    retail.updateServiceOrder(ctx, param(req, "id"), body(z.object({ status: z.enum(["received", "diagnosing", "waiting_approval", "waiting_parts", "in_progress", "ready", "picked_up", "cancelled"]).optional(), lines: z.array(z.object({ productId: z.string().nullish(), description: z.string(), quantity: z.number().positive(), unitPrice: money })).optional(), notes: z.string().nullish(), technicianId: z.string().nullish(), estimate: money.nullish(), dueAt: z.string().nullish(), notify: z.boolean().optional() }), req.body), user(req).sub),
  );
  app.post("/api/service-orders/:id/checkout", sell, async (req) => retail.checkoutServiceOrder(ctx, param(req, "id"), userWithReg(req)));

  app.get("/api/supplier-returns", perm("purchasing.manage"), async () => db.all("SELECT r.*, s.name AS supplier_name FROM supplier_returns r JOIN suppliers s ON s.id = r.supplier_id ORDER BY r.created_at DESC LIMIT 300"));
  app.post("/api/supplier-returns", perm("purchasing.manage"), async (req) => retail.createSupplierReturn(ctx, body(z.object({ supplierId: z.string(), locationId: z.string(), reason: z.string().nullish(), lines: z.array(z.object({ productId: z.string(), quantity: z.number().positive(), unitCost: money.optional(), serial: z.string().nullish() })).min(1) }), req.body), user(req).sub));
  app.post("/api/supplier-returns/:id/send", perm("purchasing.manage"), async (req) => retail.sendSupplierReturn(ctx, param(req, "id"), user(req).sub));
  app.post("/api/supplier-returns/:id/credited", perm("purchasing.manage"), async (req) => db.update("supplier_returns", param(req, "id"), { status: "credited", credit_amount: body(z.object({ amount: money.min(0) }), req.body).amount }));

  // Barcode labels: printable HTML sheet (one label per copy) or a single SVG
  app.get("/api/labels", perm("catalog.manage"), async (req, reply) => {
    const q = query(req);
    const ids = (q.ids ?? "").split(",").filter(Boolean);
    const copies = Math.min(Number(q.copies ?? 1), 100);
    const products = ids.map((id) => db.byId<{ id: string; name: string; price: number; barcode: string | null; sku: string | null }>("products", id)).filter(Boolean) as { id: string; name: string; price: number; barcode: string | null; sku: string | null }[];
    if (!products.length) throw badRequest("No products selected");
    if (q.format === "svg") return reply.type("image/svg+xml").send(barcodeSvg(products[0].barcode ?? products[0].sku ?? products[0].id.slice(0, 12)));
    const w = Number(q.width_mm ?? 50), h = Number(q.height_mm ?? 30);
    const labels = products.flatMap((p) => Array.from({ length: copies }, () =>
      `<div class="l"><div class="n">${escapeXml(p.name)}</div><div class="p">${escapeXml(formatMoney(p.price))}</div>${barcodeSvg(p.barcode ?? p.sku ?? p.id.slice(0, 12), { height: 40, moduleWidth: 1.5, fontSize: 10 })}</div>`));
    return reply.type("text/html; charset=utf-8").send(`<!doctype html><html><head><meta charset="utf-8"><title>Labels</title><style>@page{size:${w}mm ${h}mm;margin:0}body{margin:0;font-family:sans-serif}.l{width:${w}mm;height:${h}mm;box-sizing:border-box;padding:1.5mm;page-break-after:always;display:flex;flex-direction:column;align-items:center;overflow:hidden}.n{font-size:9pt;font-weight:600;text-align:center;white-space:nowrap;overflow:hidden;max-width:100%}.p{font-size:11pt;font-weight:700}svg{max-width:100%;height:auto}</style></head><body onload="window.print()">${labels.join("")}</body></html>`);
  });

  // AI document import (supplier invoices / delivery notes)
  app.get("/api/document-imports", perm("purchasing.manage"), async () => db.all("SELECT id, file_name, status, supplier_id, purchase_order_id, error, created_at FROM document_imports ORDER BY created_at DESC LIMIT 100"));
  app.get("/api/document-imports/:id", perm("purchasing.manage"), async (req) => db.byId("document_imports", param(req, "id")) ?? Promise.reject(notFound("document import")));
  app.post("/api/document-imports", perm("purchasing.manage"), async (req) => {
    const b = body(z.object({ fileName: z.string().max(200), mediaType: z.string(), base64: z.string().min(10).max(14_000_000), supplierId: z.string().nullish() }), req.body);
    const row = db.insert<{ id: string }>("document_imports", { file_name: b.fileName, media_type: b.mediaType, supplier_id: b.supplierId ?? null, employee_id: user(req).sub });
    try {
      // E-invoices (XRechnung, ZUGFeRD/Factur-X, UBL) are read directly; other documents with Claude
      const bytes = Buffer.from(b.base64, "base64");
      const xml = /xml/i.test(b.mediaType) || /\.xml$/i.test(b.fileName) ? bytes.toString("utf8") : /pdf/i.test(b.mediaType) ? extractXmlFromPdf(bytes) : null;
      let doc: SupplierDocument;
      if (xml && isEInvoiceXml(xml)) doc = parseEInvoiceXml(xml);
      else if (/xml/i.test(b.mediaType)) throw badRequest("XML file is not an e-invoice (CII or UBL)");
      else doc = await extractSupplierDocument(db, { base64: b.base64, mediaType: b.mediaType });
      const supplierId = b.supplierId ?? (doc.supplierVatId && db.get<{ id: string }>("SELECT id FROM suppliers WHERE vat_id = ?", doc.supplierVatId)?.id) ?? (doc.supplierName && db.get<{ id: string }>("SELECT id FROM suppliers WHERE lower(name) = lower(?)", doc.supplierName)?.id) ?? null;
      const extracted = { ...doc, lines: retail.matchDocumentLines(ctx, doc, supplierId) };
      return db.update("document_imports", row.id, { status: "extracted", extracted, supplier_id: supplierId });
    } catch (e) {
      db.update("document_imports", row.id, { status: "failed", error: (e as Error).message });
      throw e instanceof IntegrationError ? new HttpError(e.status && e.status < 500 ? e.status : 502, e.message) : e;
    }
  });
  app.post("/api/document-imports/:id/apply", perm("purchasing.manage"), async (req) =>
    retail.applyDocumentImport(ctx, param(req, "id"), body(z.object({ supplierId: z.string(), locationId: z.string(), lines: z.array(z.object({ productId: z.string(), quantity: z.number().positive(), unitCost: money.nullish(), lotNumber: z.string().nullish(), bestBefore: z.string().nullish() })).min(1) }), req.body), user(req).sub),
  );

  // ------------------------------------------------------------ hospitality: tasks, Google feeds
  registerCrud(app, ctx, {
    path: "task-lists", table: "task_lists", permission: "employees.manage", filters: ["location_id", "active", "run_on", "category"], orderBy: "name",
    schema: z.object({
      location_id: z.string().nullish(), name: z.string().min(1), role_id: z.string().nullish(),
      items: z.array(z.object({ id: z.string(), text: z.string().min(1), proof: z.enum(["none", "photo", "signature", "number"]).default("none"), min: z.number().nullish(), max: z.number().nullish(), unit: z.string().nullish(), hint: z.string().nullish() })),
      schedule: z.object({ days: z.array(z.number().int().min(0).max(6)), time: z.string().regex(/^\d{2}:\d{2}$/) }).nullish(),
      run_on: z.enum(["schedule", "manual", "clock_in", "clock_out", "interval"]).default("schedule"),
      interval_minutes: z.number().int().min(5).max(24 * 60).nullish(),
      blocking: z.boolean().default(false),
      category: z.enum(["general", "opening", "closing", "haccp", "hygiene", "shift", "cleaning"]).default("general"),
      active: z.boolean().default(true),
    }) as never,
  });
  app.get("/api/task-runs", async (req) => {
    const q = query(req);
    const where = ["1 = 1"];
    const p: unknown[] = [];
    if (q.location_id) (where.push("r.location_id = ?"), p.push(q.location_id));
    if (q.status) (where.push("r.status = ?"), p.push(q.status));
    if (q.date) (where.push("substr(r.due_at, 1, 10) = ?"), p.push(q.date));
    if (q.id) (where.push("r.id = ?"), p.push(q.id));
    return db.all(`SELECT r.*, l.name, l.items_json, l.category, l.run_on, e.first_name AS assignee FROM task_runs r JOIN task_lists l ON l.id = r.list_id LEFT JOIN employees e ON e.id = r.assigned_to WHERE ${where.join(" AND ")} ORDER BY r.due_at DESC LIMIT 200`, ...p);
  });
  app.post("/api/task-lists/:id/start", async (req) => gastro.startTaskRun(ctx, param(req, "id"), user(req).sub));
  app.post("/api/task-runs/:id/items/:itemId", async (req) => {
    const b = body(z.object({ proof: z.union([z.string(), z.number()]).nullish(), correctiveAction: z.string().max(500).nullish() }), req.body);
    return quality.completeItem(ctx, param(req, "id"), param(req, "itemId"), user(req).sub, b.proof, b.correctiveAction);
  });
  app.get("/api/google-reserve/feeds", admin, async () => feeds(ctx));

  // ------------------------------------------------------------ marketing
  registerCrud(app, ctx, { path: "segments", table: "customer_segments", permission: "marketing.manage", readPermission: "marketing.manage", orderBy: "name", schema: z.object({ name: z.string().min(1), rules: z.record(z.string(), z.unknown()).default({}) }) as never });
  app.post("/api/segments/preview", perm("marketing.manage"), async (req) => {
    const rows = marketing.segmentCustomers(ctx, (req.body ?? {}) as marketing.SegmentRules, { optInOnly: false });
    return { count: rows.length, optedIn: rows.filter((r) => (r as { marketing_opt_in?: boolean }).marketing_opt_in).length, sample: rows.slice(0, 20) };
  });
  registerCrud(app, ctx, {
    path: "campaigns", table: "campaigns", permission: "marketing.manage", readPermission: "marketing.manage", orderBy: "created_at DESC",
    schema: z.object({ name: z.string().min(1), channel: z.enum(["email", "sms"]), segment_id: z.string().nullish(), subject: z.string().nullish(), body: z.string().min(1), trigger: z.enum(["manual", "birthday", "win_back", "welcome", "after_visit"]).default("manual"), trigger_days: z.number().int().nullish(), status: z.enum(["draft", "scheduled", "active", "paused"]).default("draft"), scheduled_at: z.string().nullish() }) as never,
  });
  app.post("/api/campaigns/:id/send", perm("marketing.manage"), async (req) => marketing.sendCampaign(ctx, param(req, "id")));
  app.get("/api/reviews", perm("marketing.manage"), async () => db.all("SELECT r.*, TRIM(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')) AS customer_name FROM reviews r LEFT JOIN customers c ON c.id = r.customer_id WHERE r.status = 'received' ORDER BY r.received_at DESC LIMIT 300"));
  app.post("/api/reviews/:id/reply", perm("marketing.manage"), async (req) => {
    const b = body(z.object({ reply: z.string().min(1), publish: z.boolean().optional() }), req.body);
    const r = db.byId<{ customer_id: string | null }>("reviews", param(req, "id"));
    if (!r) throw notFound("review");
    const email = r.customer_id ? db.byId<{ email: string | null }>("customers", r.customer_id)?.email : null;
    if (email) queueMessage(ctx, { channel: "email", recipient: email, subject: "Antwort auf Ihre Bewertung", body: b.reply, purpose: "review_reply", referenceId: param(req, "id") });
    return db.update("reviews", param(req, "id"), { reply: b.reply, published: b.publish ?? false });
  });
  app.get("/api/outbox", perm("marketing.manage"), async () => db.all("SELECT id, channel, recipient, subject, purpose, status, error, created_at, sent_at FROM messages_outbox ORDER BY created_at DESC LIMIT 300"));

  // ------------------------------------------------------------ reports: saved, export, AI
  registerCrud(app, ctx, {
    path: "saved-reports", table: "saved_reports", permission: "reports.view", readPermission: "reports.view", orderBy: "name",
    schema: z.object({ name: z.string().min(1), report: z.string().refine((r) => !!reports.REPORTS[r], "Unknown report"), params: z.record(z.string(), z.string()).default({}), schedule: z.enum(["none", "daily", "weekly", "monthly"]).default("none"), format: z.enum(["csv", "xlsx"]).default("xlsx"), recipients: z.array(z.string().email()).default([]) }) as never,
  });
  app.get("/api/reports/:name/export", perm("reports.view"), async (req, reply) => {
    const q = query(req);
    // `range` is a preset such as last_7_days (saved reports); otherwise from/to
    const r = q.range ? { ...reports.presetRange(q.range), locationId: q.location_id } : range(req);
    if (!reports.REPORTS[param(req, "name")]) throw notFound("report");
    const rows = reports.reportRows(reports.REPORTS[param(req, "name")](ctx, r, q));
    if (q.format === "csv") return reply.type("text/csv; charset=utf-8").header("content-disposition", `attachment; filename="${param(req, "name")}.csv"`).send(reports.toCsv(rows));
    return reply.type("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet").header("content-disposition", `attachment; filename="${param(req, "name")}.xlsx"`).send(zipFiles(xlsxFiles([{ name: param(req, "name"), rows }])));
  });
  app.post("/api/reports/ask", perm("reports.view"), async (req) => {
    const b = body(z.object({ question: z.string().min(3).max(1000), from: z.string().optional(), to: z.string().optional(), locationId: z.string().optional() }), req.body);
    const today = new Date().toISOString().slice(0, 10);
    const from = new Date(`${b.from ?? new Date(Date.now() - 30 * 86_400_000).toISOString().slice(0, 10)}T00:00:00Z`).toISOString();
    const to = new Date(new Date(`${b.to ?? today}T00:00:00Z`).getTime() + 86_400_000).toISOString();
    const f = { from, to, locationId: b.locationId };
    const data = {
      period: { from, to }, currency: getIntegration(db, "locale").currency,
      summary: reports.salesSummary(ctx, f), byDay: reports.salesByPeriod(ctx, f, "day"), byHour: reports.salesByPeriod(ctx, f, "hour"), byWeekday: reports.salesByPeriod(ctx, f, "weekday"),
      topProducts: reports.salesByProduct(ctx, f, 40), categories: reports.salesByCategory(ctx, f), employees: reports.salesByEmployee(ctx, f), payments: reports.salesByPaymentMethod(ctx, f), channels: reports.salesByChannel(ctx, f),
    };
    try {
      return { answer: await answerAnalyticsQuestion(db, b.question, data) };
    } catch (e) {
      throw new HttpError(e instanceof IntegrationError && e.status ? e.status : 502, `AI analysis failed: ${(e as Error).message}`);
    }
  });

  // ------------------------------------------------------------ accounting & external shops
  app.get("/api/accounting/datev", { preHandler: requireAnyPermission("reports.view", "accounting.export") }, async (req, reply) => {
    const r = range(req);
    return reply.type("text/csv; charset=windows-1252").header("content-disposition", `attachment; filename="EXTF_Buchungsstapel_${r.from.slice(0, 10)}.csv"`).send(accounting.datevExport(ctx, r));
  });
  app.get("/api/accounting/daily-revenue", { preHandler: requireAnyPermission("reports.view", "accounting.export") }, async (req) => accounting.dailyRevenue(ctx, range(req)));
  app.post("/api/accounting/lexoffice", admin, async (req) => accounting.pushToLexoffice(ctx, range(req)));
  app.post("/api/shops/:platform/publish", admin, async (req) => {
    const platform = param(req, "platform") as shops.ShopPlatform;
    if (!["shopify", "woocommerce", "shopware"].includes(platform)) throw notFound("shop platform");
    return shops.publishProducts(ctx, platform, body(z.object({ productIds: z.array(z.string()).optional() }), req.body).productIds);
  });
  app.get("/api/products/:id/shop-links", perm("catalog.manage"), async (req) => shops.getShopLinks(ctx, param(req, "id")));

  // ------------------------------------------------------------ public API keys & outgoing webhooks
  app.get("/api/api-keys", admin, async () => db.all("SELECT id, name, prefix, permissions_json, location_id, active, last_used_at, created_at FROM api_keys ORDER BY created_at DESC"));
  app.post("/api/api-keys", admin, async (req, reply) => {
    const b = body(z.object({ name: z.string().min(1), permissions: z.array(z.enum(["products.read", "stock.read", "orders.read", "orders.write", "customers.read", "customers.write", "reports.read"])).min(1), locationId: z.string().nullish() }), req.body);
    reply.code(201);
    return createApiKey(ctx, b);
  });
  app.delete("/api/api-keys/:id", admin, async (req, reply) => {
    db.run("UPDATE api_keys SET active = 0 WHERE id = ?", param(req, "id"));
    reply.code(204);
  });
  registerCrud(app, ctx, {
    path: "webhook-endpoints", table: "webhook_endpoints", permission: "integrations.manage", readPermission: "integrations.manage", orderBy: "created_at",
    schema: z.object({ url: z.string().url(), secret: z.string().min(16).optional(), events: z.array(z.string()).default(["*"]), active: z.boolean().default(true) }) as never,
    beforeWrite: (_c, data, existing) => (existing || data.secret ? data : { ...data, secret: `whsec_${crypto.randomUUID().replace(/-/g, "")}` }),
  });
  app.get("/api/webhook-deliveries", admin, async () => db.all("SELECT d.id, d.event, d.status, d.attempts, d.response_status, d.error, d.created_at, e.url FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id ORDER BY d.created_at DESC LIMIT 300"));

  // platform adapters list for the UI
  app.get("/api/delivery/platforms", admin, async () => Object.keys(ADAPTERS) as Platform[]);
}

function maskSecretsAll(creds: Record<string, string> | null | undefined) {
  return Object.fromEntries(Object.entries(creds ?? {}).map(([k, v]) => [k, /secret|token|key|password/i.test(k) && v ? `••••${v.slice(-4)}` : v]));
}
