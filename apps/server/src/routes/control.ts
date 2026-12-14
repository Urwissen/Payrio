import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { QUALITY_ISSUES } from "@payrio/core";
import type { Ctx } from "../context.js";
import { checkOverride, requireAnyPermission } from "../auth.js";
import { badRequest, notFound } from "../errors.js";
import { verifyAuditChain } from "../services/audit.js";
import * as controls from "../services/controls.js";
import * as loss from "../services/losscontrol.js";
import * as receiving from "../services/receiving.js";
import { toCsv } from "../services/reports.js";
import { body, param, query, range, user } from "./util.js";

/**
 * Loss prevention (risk scores, alerts, blind cash counts, no-sale, bar reconciliation, audit
 * trail), control checks after the four-eyes principle and goods receiving with supplier claims.
 */
export function registerControlRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const any = (...p: Parameters<typeof requireAnyPermission>) => ({ preHandler: requireAnyPermission(...p) });
  const lossPerm = any("loss.view", "employees.manage");
  const receivePerm = any("goods.receive", "purchasing.manage", "inventory.manage");
  const checkPerm = any("goods.receive", "inventory.manage", "purchasing.manage", "loss.view", "employees.manage");
  const loc = (req: Parameters<typeof query>[0]) => query(req).location_id || undefined;
  const isManager = (perms: string[]) => perms.includes("loss.view") || perms.includes("employees.manage");
  const photo = z.string().max(1_500_000);

  // ---------------------------------------------------------------- settings
  app.get("/api/loss/settings", async () => loss.lossSettings(ctx));
  app.put("/api/loss/settings", lossPerm, async (req) => {
    const b = body(
      z.object({
        blindCashCounts: z.boolean(), cashTolerance: z.number().int().min(0), maxNoSalesPerDay: z.number().int().min(0), voidPercentAlert: z.number().min(0), discountPercentAlert: z.number().min(0),
        refundPercentAlert: z.number().min(0), noSalePer100Alert: z.number().min(0), cashRefundAlert: z.number().int().min(0), lateVoidMinutes: z.number().int().min(1), lateVoidsPerDay: z.number().int().min(1),
        pourTolerancePercent: z.number().min(0).max(100), stockSampleSize: z.number().int().min(1).max(30), stockSamplesPerDay: z.number().int().min(0).max(10), receiptRecheckPercent: z.number().min(0).max(100),
        cashAuditsPerWeek: z.number().min(0).max(14), managementAuditsPerMonth: z.number().min(0).max(30), blindReceiving: z.boolean(), autoClaim: z.boolean(), receivingFourEyes: z.boolean(),
        auditChecklist: z.array(z.string().min(1).max(200)).max(40),
      }).partial(),
      req.body,
    );
    db.setSetting("loss_control", { ...loss.lossSettings(ctx), ...b });
    return loss.lossSettings(ctx);
  });

  // ---------------------------------------------------------------- loss prevention
  app.get("/api/loss/overview", lossPerm, async (req) => {
    const r = range(req);
    return loss.riskOverview(ctx, r.from, r.to, loc(req));
  });
  app.get("/api/loss/alerts", lossPerm, async (req) => {
    const q = query(req);
    return loss.listAlerts(ctx, { status: q.status || undefined, locationId: loc(req), employeeId: q.employee_id || undefined });
  });
  app.post("/api/loss/alerts/:id/review", lossPerm, async (req) => {
    const b = body(z.object({ status: z.enum(["reviewed", "confirmed", "dismissed"]), note: z.string().max(1000).nullish() }), req.body);
    return loss.reviewAlert(ctx, param(req, "id"), b.status, b.note ?? null, user(req).sub);
  });
  app.post("/api/loss/scan", lossPerm, async () => loss.scanLossPatterns(ctx));
  app.get("/api/loss/bar-reconciliation", lossPerm, async (req) => {
    const q = query(req);
    const counts = db.all<{ id: string; name: string | null; completed_at: string; location_id: string }>(
      "SELECT id, name, completed_at, location_id FROM stock_counts WHERE status = 'completed' AND (? IS NULL OR location_id = ?) ORDER BY completed_at DESC LIMIT 30",
      loc(req) ?? null, loc(req) ?? null,
    );
    const countId = q.count_id || counts[0]?.id;
    return { counts, result: countId ? loss.barReconciliation(ctx, countId, { barOnly: q.bar_only === "1", categoryId: q.category_id || null }) : null };
  });
  app.get("/api/loss/cash-counts", lossPerm, async (req) => {
    const r = range(req);
    return db.all(
      `SELECT c.*, g.name AS register_name, e.first_name AS employee, x.first_name AS responsible FROM cash_counts c JOIN registers g ON g.id = c.register_id
         LEFT JOIN employees e ON e.id = c.employee_id LEFT JOIN employees x ON x.id = c.responsible_employee_id
        WHERE c.created_at >= ? AND c.created_at < ? AND (? IS NULL OR c.location_id = ?) ORDER BY c.created_at DESC LIMIT 500`,
      r.from, r.to, loc(req) ?? null, loc(req) ?? null,
    );
  });
  app.get("/api/loss/drawer-openings", lossPerm, async (req) => {
    const r = range(req);
    return db.all(
      `SELECT d.*, g.name AS register_name, e.first_name AS employee, a.first_name AS approver FROM drawer_openings d JOIN registers g ON g.id = d.register_id
         LEFT JOIN employees e ON e.id = d.employee_id LEFT JOIN employees a ON a.id = d.approver_id
        WHERE d.created_at >= ? AND d.created_at < ? AND (? IS NULL OR d.location_id = ?) ORDER BY d.created_at DESC LIMIT 500`,
      r.from, r.to, loc(req) ?? null, loc(req) ?? null,
    );
  });
  app.get("/api/loss/audit-trail", lossPerm, async (req) => {
    const r = range(req);
    const q = query(req);
    return loss.auditTrail(ctx, { from: r.from, to: r.to, employeeId: q.employee_id || undefined, action: q.action || undefined, q: q.q || undefined });
  });
  app.get("/api/loss/audit-trail/verify", lossPerm, async () => verifyAuditChain(ctx));
  /** CSV export: employees (risk), alerts, cash counts. */
  app.get("/api/loss/export/:kind", lossPerm, async (req, reply) => {
    const r = range(req);
    const kind = param(req, "kind");
    let rows: Record<string, unknown>[];
    if (kind === "employees")
      rows = loss.riskOverview(ctx, r.from, r.to, loc(req)).employees.map((e) => ({ employee: e.name, score: e.score, level: e.level, factors: e.factors.map((f) => f.key).join(" "), ...e.stats, employeeId: undefined, name: undefined }));
    else if (kind === "alerts") rows = loss.listAlerts(ctx, { locationId: loc(req), from: r.from, to: r.to }) as Record<string, unknown>[];
    else throw notFound("report");
    return reply.type("text/csv; charset=utf-8").header("content-disposition", `attachment; filename="loss-${kind}.csv"`).send(toCsv(rows));
  });

  // ---------------------------------------------------------------- drawer and cash at the POS
  app.post("/api/registers/:id/no-sale", any("pos.sell"), async (req) => {
    const b = body(z.object({ reason: z.string().min(1).max(200), managerPin: z.string().optional() }), req.body);
    const approver = checkOverride(db, user(req).perms, "pos.open_drawer", b.managerPin);
    const r = loss.noSale(ctx, param(req, "id"), b.reason, user(req).sub, approver);
    return { id: r.id, ok: true };
  });
  app.post("/api/registers/:id/cash-counts", any("pos.cash_management"), async (req) => {
    const b = body(z.object({ counted: z.number().int().min(0), denominations: z.record(z.string(), z.number().min(0)).nullish(), kind: z.enum(["spot", "shift_end"]).default("spot"), note: z.string().max(500).nullish() }), req.body);
    const r = loss.recordCashCount(ctx, { registerId: param(req, "id"), counted: b.counted, denominations: b.denominations, kind: b.kind, note: b.note }, user(req).sub) as { id: string; counted: number; expected: number; difference: number };
    return loss.seesExpectedCash(ctx, user(req).perms) ? r : { id: r.id, counted: r.counted, blind: true };
  });

  // ---------------------------------------------------------------- control checks
  app.get("/api/control-checks", checkPerm, async (req) => {
    const q = query(req);
    return controls.listChecks(ctx, { status: q.status || undefined, locationId: loc(req), kind: q.kind || undefined, mine: q.mine === "1" || !isManager(user(req).perms) ? user(req).sub : undefined });
  });
  app.get("/api/control-checks/staff", lossPerm, async (req) => {
    const l = loc(req);
    return db
      .all<{ id: string; first_name: string; last_name: string | null; location_ids: string[]; permissions: string[] }>("SELECT e.id, e.first_name, e.last_name, e.location_ids_json, r.permissions_json FROM employees e JOIN roles r ON r.id = e.role_id WHERE e.active = 1 ORDER BY e.first_name")
      .filter((e) => !l || !e.location_ids.length || e.location_ids.includes(l))
      .map((e) => ({ id: e.id, name: `${e.first_name} ${e.last_name ?? ""}`.trim(), permissions: e.permissions.filter((p) => ["goods.receive", "inventory.manage", "loss.view", "employees.manage", "purchasing.manage"].includes(p)) }));
  });
  app.get("/api/control-checks/:id", checkPerm, async (req) => {
    const c = controls.getCheck(ctx, param(req, "id"), true) as { status: string; assigned_to: string | null };
    const full = c.status !== "open" || (isManager(user(req).perms) && c.assigned_to !== user(req).sub && query(req).full === "1");
    return full ? c : controls.getCheck(ctx, param(req, "id"));
  });
  app.post("/api/control-checks", lossPerm, async (req, reply) => {
    const b = body(
      z.object({
        locationId: z.string(), kind: z.enum(["stock_sample", "receipt_recheck", "cash_audit", "management_audit"]), assignedTo: z.string().nullish(), excludedEmployeeId: z.string().nullish(),
        referenceId: z.string().nullish(), productIds: z.array(z.string()).max(50).optional(), dueAt: z.string().nullish(),
      }),
      req.body,
    );
    reply.code(201);
    return controls.createCheck(ctx, { ...b, origin: "manual", referenceType: b.kind === "receipt_recheck" ? "goods_receipt" : b.kind === "cash_audit" ? "register" : null, assignedTo: b.assignedTo ?? undefined }, user(req).sub);
  });
  app.post("/api/control-checks/generate", lossPerm, async () => controls.generateControlChecks(ctx));
  app.post("/api/control-checks/:id/complete", checkPerm, async (req) => {
    const b = body(
      z.object({
        counts: z.array(z.object({ productId: z.string(), lineId: z.string().optional(), counted: z.number().min(0) })).optional(),
        checklist: z.array(z.object({ id: z.string(), ok: z.boolean(), note: z.string().max(1000).nullish(), photo: photo.nullish() })).optional(),
        cashCounted: z.number().int().min(0).optional(), denominations: z.record(z.string(), z.number().min(0)).nullish(), findings: z.string().max(2000).nullish(), photos: z.array(photo).max(8).optional(),
      }),
      req.body,
    );
    return controls.completeCheck(ctx, param(req, "id"), b, user(req));
  });
  app.post("/api/control-checks/:id/book", any("inventory.manage"), async (req) => controls.bookCheckVariance(ctx, param(req, "id"), user(req).sub));
  app.post("/api/control-checks/:id/cancel", lossPerm, async (req) => controls.cancelCheck(ctx, param(req, "id"), user(req).sub));

  // ---------------------------------------------------------------- goods receiving
  app.get("/api/receiving/expected", receivePerm, async (req) => receiving.expectedDeliveries(ctx, loc(req) ?? user(req).loc ?? null));
  app.get("/api/receiving/suppliers", receivePerm, async () => db.all("SELECT id, name, email FROM suppliers WHERE active = 1 ORDER BY name"));
  app.get("/api/receiving/products", receivePerm, async (req) => {
    const q = query(req).q?.trim();
    if (!q) return [];
    return db.all(
      "SELECT id, name, unit, barcode, sku, storage_temp_min, storage_temp_max FROM products WHERE active = 1 AND track_stock = 1 AND (name LIKE ? OR barcode = ? OR sku = ?) ORDER BY name LIMIT 30",
      `%${q}%`, q, q,
    );
  });
  app.get("/api/receiving/scorecard", any("purchasing.manage", "loss.view", "employees.manage"), async (req) => {
    const r = range(req);
    return receiving.supplierScorecard(ctx, r.from, r.to);
  });
  app.get("/api/goods-receipts", receivePerm, async (req) => {
    const q = query(req);
    const r = q.from ? range(req) : { from: undefined, to: undefined };
    return receiving.listReceipts(ctx, { status: q.status || undefined, locationId: loc(req), supplierId: q.supplier_id || undefined, from: r.from, to: r.to });
  });
  app.post("/api/goods-receipts", receivePerm, async (req, reply) => {
    const b = body(z.object({ purchaseOrderId: z.string().nullish(), supplierId: z.string().nullish(), locationId: z.string().nullish() }), req.body);
    if (!b.purchaseOrderId && !b.supplierId) throw badRequest("Purchase order or supplier required");
    reply.code(201);
    return receiving.startReceipt(ctx, { ...b, locationId: b.locationId ?? user(req).loc ?? null }, user(req).sub);
  });
  app.get("/api/goods-receipts/:id", receivePerm, async (req) => receiving.getReceipt(ctx, param(req, "id")));
  app.patch("/api/goods-receipts/:id", receivePerm, async (req) => {
    const b = body(
      z.object({
        deliveryNoteNumber: z.string().max(80).nullish(), invoiceNumber: z.string().max(80).nullish(), driverName: z.string().max(120).nullish(), vehicleTemperature: z.number().min(-60).max(60).nullish(),
        checks: z.record(z.string(), z.boolean().nullable()).optional(), photos: z.array(photo).max(8).optional(), notes: z.string().max(2000).nullish(),
      }),
      req.body,
    );
    return receiving.updateReceipt(ctx, param(req, "id"), b);
  });
  app.post("/api/goods-receipts/:id/scan", receivePerm, async (req) => {
    const b = body(z.object({ code: z.string().min(1).max(100), quantity: z.number().positive().optional() }), req.body);
    return receiving.scan(ctx, param(req, "id"), b.code, b.quantity);
  });
  app.post("/api/goods-receipts/:id/lines", receivePerm, async (req) => {
    const b = body(z.object({ productId: z.string(), delivered: z.number().min(0).optional(), unitCost: z.number().int().min(0).nullish() }), req.body);
    return receiving.addLine(ctx, param(req, "id"), b);
  });
  app.patch("/api/goods-receipts/:id/lines/:lineId", receivePerm, async (req) => {
    const b = body(
      z.object({
        delivered: z.number().min(0).optional(), rejected: z.number().min(0).optional(), invoicedUnitCost: z.number().int().min(0).nullish(), issue: z.enum(QUALITY_ISSUES).nullish(),
        temperature: z.number().min(-60).max(100).nullish(), lotNumber: z.string().max(80).nullish(), bestBefore: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullish(),
        serials: z.array(z.string().min(1).max(100)).max(500).optional(), note: z.string().max(1000).nullish(), photos: z.array(photo).max(8).optional(), checked: z.boolean().optional(),
      }),
      req.body,
    );
    return receiving.updateLine(ctx, param(req, "id"), param(req, "lineId"), b);
  });
  app.delete("/api/goods-receipts/:id/lines/:lineId", receivePerm, async (req) => receiving.removeLine(ctx, param(req, "id"), param(req, "lineId")));
  app.post("/api/goods-receipts/:id/complete", receivePerm, async (req) => {
    const b = body(z.object({ receiverSignature: z.string(), driverSignature: z.string().nullish(), driverName: z.string().max(120).nullish(), closePurchaseOrder: z.boolean().optional() }), req.body);
    return receiving.completeReceipt(ctx, param(req, "id"), b, user(req));
  });
  app.post("/api/goods-receipts/:id/cancel", receivePerm, async (req) => receiving.cancelReceipt(ctx, param(req, "id"), user(req).sub));

  // ---------------------------------------------------------------- supplier claims
  const claimPerm = any("purchasing.manage", "goods.receive");
  app.get("/api/supplier-claims", claimPerm, async (req) => {
    const q = query(req);
    return receiving.listClaims(ctx, { status: q.status || undefined, supplierId: q.supplier_id || undefined, locationId: loc(req) });
  });
  app.get("/api/supplier-claims/:id", claimPerm, async (req) => ({ ...receiving.getClaim(ctx, param(req, "id")), text: receiving.claimText(ctx, param(req, "id")) }));
  app.post("/api/supplier-claims", claimPerm, async (req, reply) => {
    const b = body(
      z.object({
        goodsReceiptId: z.string().nullish(), supplierId: z.string().optional(), locationId: z.string().optional(), notes: z.string().max(2000).nullish(),
        lines: z.array(z.object({ productId: z.string(), kind: z.enum(["short", "rejected", "price", "other"]), quantity: z.number().positive(), unitCost: z.number().int().min(0), issue: z.string().max(200).nullish() })).optional(),
      }),
      req.body,
    );
    reply.code(201);
    return receiving.createClaim(ctx, b, user(req).sub);
  });
  app.post("/api/supplier-claims/:id/send", any("purchasing.manage"), async (req) => {
    const b = body(z.object({ email: z.string().email().nullish() }), req.body);
    return receiving.sendClaim(ctx, param(req, "id"), user(req).sub, b);
  });
  app.post("/api/supplier-claims/:id/resolve", any("purchasing.manage"), async (req) => {
    const b = body(z.object({ status: z.enum(["credited", "rejected", "closed"]), creditNoteNumber: z.string().max(80).nullish(), creditedAmount: z.number().int().min(0).nullish(), notes: z.string().max(2000).nullish() }), req.body);
    return receiving.resolveClaim(ctx, param(req, "id"), b, user(req).sub);
  });
}
