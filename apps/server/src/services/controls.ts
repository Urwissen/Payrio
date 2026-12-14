import { pickOtherPerson, weightedSample } from "@payrio/core";
import type { Ctx } from "../context.js";
import { badRequest, conflict, forbidden, notFound } from "../errors.js";
import { audit } from "./audit.js";
import { moveStock } from "./inventory.js";
import { lossSettings, raiseAlert, recordCashCount } from "./losscontrol.js";

/**
 * Control checks after the four-eyes principle, as in a warehouse:
 *  - stock_sample: a few items counted blind by someone who did not count or receive them
 *  - receipt_recheck: a delivery counted again by a second person
 *  - cash_audit: an unannounced cash count of a drawer by a manager
 *  - management_audit: a management walk-through with a checklist, findings and photos
 * Checks are created at random by the job runner (valuable and theft-prone items more often),
 * from a risk alert, or by hand. The person responsible may never do the check.
 */

export type ControlKind = "stock_sample" | "receipt_recheck" | "cash_audit" | "management_audit";

interface CheckItem {
  productId: string;
  name: string;
  unit: string;
  lineId?: string;
  expected?: number | null;
  counted?: number | null;
  difference?: number | null;
  value?: number | null;
  unitCost?: number;
}
interface ChecklistItem {
  id: string;
  text: string;
  ok?: boolean | null;
  note?: string | null;
  photo?: string | null;
}
interface CheckRow {
  id: string;
  number: number;
  location_id: string;
  kind: ControlKind;
  status: string;
  assigned_to: string | null;
  excluded_employee_id: string | null;
  reference_type: string | null;
  reference_id: string | null;
  items: CheckItem[];
  checklist: ChecklistItem[];
  result: string | null;
  booked: boolean;
}

const CHECK_PERMS: Record<ControlKind, string[]> = {
  stock_sample: ["inventory.manage", "goods.receive", "loss.view", "employees.manage"],
  receipt_recheck: ["inventory.manage", "goods.receive", "purchasing.manage", "loss.view", "employees.manage"],
  cash_audit: ["loss.view", "employees.manage"],
  management_audit: ["loss.view", "employees.manage"],
};

/** Employees of a location who may do a kind of check. */
function eligible(ctx: Ctx, locationId: string, kind: ControlKind): string[] {
  return ctx.db
    .all<{ id: string; permissions: string[]; location_ids: string[] }>("SELECT e.id, r.permissions_json, e.location_ids_json FROM employees e JOIN roles r ON r.id = e.role_id WHERE e.active = 1")
    .filter((e) => (!e.location_ids?.length || e.location_ids.includes(locationId)) && e.permissions.some((p) => CHECK_PERMS[kind].includes(p)))
    .map((e) => e.id);
}

export function createCheck(
  ctx: Ctx,
  input: {
    locationId: string; kind: ControlKind; origin?: string; assignedTo?: string | null; excludedEmployeeId?: string | null; referenceType?: string | null; referenceId?: string | null;
    productIds?: string[]; dueAt?: string | null; generatedKey?: string | null;
  },
  createdBy?: string | null,
  random: () => number = Math.random,
) {
  const { db } = ctx;
  if (!db.byId("locations", input.locationId)) throw notFound("location");
  if (input.generatedKey && db.get("SELECT id FROM control_checks WHERE generated_key = ?", input.generatedKey)) return null;
  if (input.assignedTo && input.assignedTo === input.excludedEmployeeId) throw badRequest("Four-eyes principle: a different employee must do this check");
  const s = lossSettings(ctx);
  let items: CheckItem[] = [];
  let checklist: ChecklistItem[] = [];
  let excluded = input.excludedEmployeeId ?? null;
  let referenceType = input.referenceType ?? null;
  let referenceId = input.referenceId ?? null;

  if (input.kind === "stock_sample") {
    const candidates = db.all<{ product_id: string; name: string; unit: string; on_hand: number; avg_cost: number; price: number; min_age: number | null; full_weight_g: number | null; bottle_ml: number | null; losses: number }>(
      `SELECT il.product_id, p.name, p.unit, il.on_hand, il.avg_cost, p.price, p.min_age, p.full_weight_g, p.bottle_ml,
              (SELECT COUNT(*) FROM stock_movements m WHERE m.product_id = il.product_id AND m.location_id = il.location_id AND m.type = 'adjustment' AND m.quantity < 0) AS losses
         FROM inventory_levels il JOIN products p ON p.id = il.product_id
        WHERE il.location_id = ? AND p.active = 1 AND p.track_stock = 1 AND il.on_hand > 0 ${input.productIds?.length ? `AND il.product_id IN (${input.productIds.map(() => "?").join(",")})` : ""}`,
      input.locationId, ...(input.productIds ?? []),
    );
    const picked = input.productIds?.length
      ? candidates
      : weightedSample(
          candidates.map((c) => ({
            ...c,
            // stock value, theft-prone (alcohol, tobacco, bottles, expensive items) and earlier losses
            weight: Math.max(1, c.on_hand * c.avg_cost) * (c.min_age || c.full_weight_g || c.bottle_ml || c.price >= 5000 ? 3 : 1) * (1 + Math.min(3, c.losses)),
          })),
          s.stockSampleSize,
          random,
        );
    if (!picked.length) throw badRequest("No stock items to check");
    items = picked.map((c) => ({ productId: c.product_id, name: c.name, unit: c.unit, unitCost: c.avg_cost }));
    // whoever counted this location last should not check it
    excluded ??= db.get<{ created_by: string | null }>("SELECT created_by FROM stock_counts WHERE location_id = ? ORDER BY created_at DESC LIMIT 1", input.locationId)?.created_by ?? null;
  } else if (input.kind === "receipt_recheck") {
    const receipt = db.get<{ id: string; received_by: string | null; status: string }>("SELECT id, received_by, status FROM goods_receipts WHERE id = ?", input.referenceId ?? "");
    if (!receipt) throw notFound("goods receipt");
    if (receipt.status !== "completed") throw conflict("Only completed deliveries can be re-checked");
    const lines = db.all<{ id: string; product_id: string; name: string; unit: string; delivered: number; rejected: number; unit_cost: number }>(
      "SELECT l.id, l.product_id, p.name, p.unit, l.delivered, l.rejected, l.unit_cost FROM goods_receipt_lines l JOIN products p ON p.id = l.product_id WHERE l.receipt_id = ? AND l.delivered - l.rejected > 0",
      receipt.id,
    );
    const picked = weightedSample(lines.map((l) => ({ ...l, weight: Math.max(1, (l.delivered - l.rejected) * l.unit_cost) })), Math.max(3, s.stockSampleSize), random);
    items = picked.map((l) => ({ productId: l.product_id, name: l.name, unit: l.unit, lineId: l.id, unitCost: l.unit_cost }));
    excluded ??= receipt.received_by;
    referenceType = "goods_receipt";
  } else if (input.kind === "cash_audit") {
    const reg = input.referenceId
      ? db.byId<{ id: string; location_id: string }>("registers", input.referenceId)
      : db.get<{ id: string; location_id: string }>("SELECT id, location_id FROM registers WHERE location_id = ? AND active = 1 ORDER BY random() LIMIT 1", input.locationId);
    if (!reg) throw notFound("register");
    referenceType = "register";
    referenceId = reg.id;
    // the person who last worked on this register
    excluded ??= db.get<{ employee_id: string | null }>("SELECT employee_id FROM orders WHERE register_id = ? AND employee_id IS NOT NULL ORDER BY opened_at DESC LIMIT 1", reg.id)?.employee_id ?? null;
  } else {
    checklist = s.auditChecklist.map((text, i) => ({ id: `a${i + 1}`, text }));
  }

  const assigned = input.assignedTo !== undefined ? input.assignedTo : pickOtherPerson(eligible(ctx, input.locationId, input.kind), [excluded], random);
  const row = db.insert<{ id: string }>("control_checks", {
    number: db.nextNumber("control_check"), location_id: input.locationId, kind: input.kind, origin: input.origin ?? "manual", generated_key: input.generatedKey ?? null,
    assigned_to: assigned ?? null, excluded_employee_id: excluded, reference_type: referenceType, reference_id: referenceId, items, checklist,
    due_at: input.dueAt ?? new Date(Date.now() + 24 * 3600_000).toISOString(), created_by: createdBy ?? null,
  });
  ctx.events.publish({ type: "control.assigned", locationId: input.locationId, checkId: row.id, assignedTo: assigned ?? null });
  return getCheck(ctx, row.id, true);
}

/**
 * A check. For the person doing it (`forCounter`) expected quantities are hidden: the count is blind.
 */
export function getCheck(ctx: Ctx, id: string, full = false) {
  const c = ctx.db.get<CheckRow & Record<string, unknown>>(
    `SELECT c.*, l.name AS location_name, a.first_name AS assigned_name, x.first_name AS excluded_name, d.first_name AS completed_name
       FROM control_checks c JOIN locations l ON l.id = c.location_id LEFT JOIN employees a ON a.id = c.assigned_to LEFT JOIN employees x ON x.id = c.excluded_employee_id LEFT JOIN employees d ON d.id = c.completed_by
      WHERE c.id = ?`,
    id,
  );
  if (!c) throw notFound("control check");
  const register = c.kind === "cash_audit" && c.reference_id ? ctx.db.get<{ name: string }>("SELECT name FROM registers WHERE id = ?", c.reference_id) : undefined;
  const receipt = c.kind === "receipt_recheck" && c.reference_id ? ctx.db.get<{ number: string; supplier_name: string }>("SELECT g.number, s.name AS supplier_name FROM goods_receipts g JOIN suppliers s ON s.id = g.supplier_id WHERE g.id = ?", c.reference_id) : undefined;
  const hide = !full && c.status === "open";
  return {
    ...c,
    register_name: register?.name ?? null,
    receipt_number: receipt?.number ?? null,
    supplier_name: receipt?.supplier_name ?? null,
    items: c.items.map((i) => (hide ? { productId: i.productId, name: i.name, unit: i.unit, lineId: i.lineId, counted: i.counted ?? null } : i)),
  };
}

export function listChecks(ctx: Ctx, f: { status?: string; locationId?: string; assignedTo?: string; mine?: string; kind?: string }) {
  return ctx.db.all(
    `SELECT c.id, c.number, c.kind, c.status, c.origin, c.location_id, l.name AS location_name, c.assigned_to, a.first_name AS assigned_name, c.excluded_employee_id, x.first_name AS excluded_name,
            c.result, c.deviation_value, c.due_at, c.completed_at, d.first_name AS completed_name, c.created_at, c.reference_type, c.reference_id, c.booked,
            json_array_length(c.items_json) AS item_count
       FROM control_checks c JOIN locations l ON l.id = c.location_id LEFT JOIN employees a ON a.id = c.assigned_to LEFT JOIN employees x ON x.id = c.excluded_employee_id LEFT JOIN employees d ON d.id = c.completed_by
      WHERE (? IS NULL OR c.status = ?) AND (? IS NULL OR c.location_id = ?) AND (? IS NULL OR c.kind = ?)
        AND (? IS NULL OR c.assigned_to = ? OR (c.assigned_to IS NULL AND COALESCE(c.excluded_employee_id, '') != ?))
      ORDER BY CASE c.status WHEN 'open' THEN 0 ELSE 1 END, COALESCE(c.completed_at, c.due_at) DESC LIMIT 300`,
    f.status ?? null, f.status ?? null, f.locationId ?? null, f.locationId ?? null, f.kind ?? null, f.kind ?? null, f.mine ?? null, f.mine ?? null, f.mine ?? null,
  );
}

/**
 * Completes a check. Expected quantities are taken now (stock samples) or from the delivery
 * (re-checks); the counter never saw them. Deviations raise an alert for the manager.
 */
export function completeCheck(
  ctx: Ctx,
  id: string,
  input: { counts?: { productId: string; lineId?: string; counted: number }[]; checklist?: { id: string; ok: boolean; note?: string | null; photo?: string | null }[]; cashCounted?: number; denominations?: Record<string, number> | null; findings?: string | null; photos?: string[] },
  user: { sub: string; perms: string[] },
) {
  const { db } = ctx;
  const c = db.byId<CheckRow>("control_checks", id);
  if (!c) throw notFound("control check");
  if (c.status !== "open") throw conflict("Check is already completed");
  if (c.excluded_employee_id === user.sub) throw forbidden("Four-eyes principle: a different employee must do this check");
  if (!user.perms.some((p) => CHECK_PERMS[c.kind].includes(p))) throw forbidden("Missing permission for this check");
  let deviation = 0;
  let hasDeviation = false;
  let items = c.items;
  let checklist = c.checklist;

  if (c.kind === "stock_sample" || c.kind === "receipt_recheck") {
    const counts = input.counts ?? [];
    items = c.items.map((i) => {
      const n = counts.find((x) => x.productId === i.productId && (!i.lineId || !x.lineId || x.lineId === i.lineId));
      if (!n) throw badRequest("Count every item of the check");
      let expected: number;
      if (c.kind === "stock_sample") expected = db.get<{ on_hand: number }>("SELECT on_hand FROM inventory_levels WHERE product_id = ? AND location_id = ?", i.productId, c.location_id)?.on_hand ?? 0;
      else {
        const line = db.get<{ delivered: number; rejected: number }>("SELECT delivered, rejected FROM goods_receipt_lines WHERE id = ?", i.lineId ?? "");
        expected = line ? line.delivered - line.rejected : 0;
      }
      const difference = Math.round((n.counted - expected) * 10000) / 10000;
      const value = Math.round(difference * (i.unitCost ?? 0));
      if (Math.abs(difference) > 1e-9) hasDeviation = true;
      deviation += value;
      return { ...i, expected, counted: n.counted, difference, value };
    });
  } else if (c.kind === "cash_audit") {
    if (input.cashCounted == null) throw badRequest("Counted amount required");
    const count = recordCashCount(ctx, { registerId: c.reference_id!, counted: input.cashCounted, denominations: input.denominations, kind: "audit", responsibleEmployeeId: c.excluded_employee_id, controlCheckId: c.id, note: input.findings }, user.sub) as { difference: number };
    deviation = count.difference;
    hasDeviation = Math.abs(count.difference) > lossSettings(ctx).cashTolerance;
  } else {
    const answers = input.checklist ?? [];
    checklist = c.checklist.map((i) => {
      const a = answers.find((x) => x.id === i.id);
      if (!a) throw badRequest("Answer every item of the checklist");
      if (!a.ok && !a.note?.trim()) throw badRequest("Describe what is wrong for every item that is not ok");
      return { ...i, ok: a.ok, note: a.note ?? null, photo: a.photo ?? null };
    });
    hasDeviation = checklist.some((i) => !i.ok);
  }

  db.update("control_checks", id, {
    status: "done", items, checklist, result: hasDeviation ? "deviation" : "ok", deviation_value: deviation, findings: input.findings ?? null,
    photos: input.photos ?? [], completed_by: user.sub, completed_at: new Date().toISOString(),
  });
  audit(ctx, user.sub, "control_check", "control_check", id, { kind: c.kind, result: hasDeviation ? "deviation" : "ok", deviation });
  ctx.events.domain("control.completed", { id, kind: c.kind, result: hasDeviation ? "deviation" : "ok", deviation, locationId: c.location_id });
  if (hasDeviation && c.kind !== "cash_audit") {
    raiseAlert(ctx, {
      rule: c.kind === "receipt_recheck" ? "receipt_recheck" : "control_deviation",
      severity: c.kind === "management_audit" ? "medium" : deviation <= -5000 ? "high" : deviation < 0 ? "medium" : "low",
      employeeId: c.excluded_employee_id, locationId: c.location_id, key: `control:${id}`, amount: deviation, data: { checkId: id, kind: c.kind },
    });
  }
  return getCheck(ctx, id, true);
}

/** Books the differences found in a stock sample as a stock correction (manager decision). */
export function bookCheckVariance(ctx: Ctx, id: string, employeeId: string) {
  const c = ctx.db.byId<CheckRow>("control_checks", id);
  if (!c) throw notFound("control check");
  if (c.kind !== "stock_sample" || c.status !== "done") throw conflict("Only completed stock samples can be booked");
  if (c.booked) throw conflict("Already booked");
  ctx.db.tx(() => {
    for (const i of c.items) {
      if (!i.difference) continue;
      moveStock(ctx, { productId: i.productId, locationId: c.location_id, type: "adjustment", quantity: i.difference, referenceType: "control_check", referenceId: id, employeeId, note: `Control check #${c.number}` });
    }
    ctx.db.update("control_checks", id, { booked: true });
  });
  audit(ctx, employeeId, "control_check_booked", "control_check", id, {});
  return getCheck(ctx, id, true);
}

export function cancelCheck(ctx: Ctx, id: string, employeeId: string) {
  const c = ctx.db.byId<CheckRow>("control_checks", id);
  if (!c) throw notFound("control check");
  if (c.status !== "open") throw conflict("Check is already completed");
  ctx.db.update("control_checks", id, { status: "cancelled" });
  audit(ctx, employeeId, "control_check_cancelled", "control_check", id, {});
  return getCheck(ctx, id, true);
}

/**
 * Creates the random checks of the day per location (job runner): stock samples every day,
 * cash audits and management audits on random days so they cannot be predicted.
 */
export function generateControlChecks(ctx: Ctx, now = new Date(), random: () => number = Math.random) {
  const s = lossSettings(ctx);
  const day = now.toISOString().slice(0, 10);
  let created = 0;
  const tryCreate = (input: Parameters<typeof createCheck>[1]) => {
    try {
      if (createCheck(ctx, input, null, random)) created++;
    } catch {
      /* nothing to check at this location (no stock, no register) */
    }
  };
  for (const { id } of ctx.db.all<{ id: string }>("SELECT id FROM locations WHERE active = 1")) {
    for (let i = 0; i < s.stockSamplesPerDay; i++) tryCreate({ locationId: id, kind: "stock_sample", origin: "random", generatedKey: `stock:${id}:${day}:${i}` });
    if (random() < s.cashAuditsPerWeek / 7) tryCreate({ locationId: id, kind: "cash_audit", origin: "random", generatedKey: `cash:${id}:${day}` });
    if (random() < s.managementAuditsPerMonth / 30) tryCreate({ locationId: id, kind: "management_audit", origin: "random", generatedKey: `audit:${id}:${day}` });
  }
  return { created };
}
