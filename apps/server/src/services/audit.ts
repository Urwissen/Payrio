import { createHash } from "node:crypto";
import type { Ctx } from "../context.js";

/**
 * Append-only audit trail for sensitive actions (voids, discounts, refunds, drawer openings,
 * cash counts, settings …). Rows cannot be changed or deleted (database triggers) and every
 * row stores the hash of the previous one, so a gap or an edit made outside the app shows up
 * in verifyAuditChain().
 */
export function audit(ctx: Ctx, employeeId: string | undefined | null, action: string, entity?: string, entityId?: string, data?: unknown) {
  const prev = ctx.db.get<{ hash: string | null }>("SELECT hash FROM audit_log ORDER BY rowid DESC LIMIT 1")?.hash ?? null;
  const row = { employee_id: employeeId ?? null, action, entity: entity ?? null, entity_id: entityId ?? null, data_json: JSON.stringify(data ?? null), created_at: new Date().toISOString() };
  ctx.db.insert("audit_log", { ...row, prev_hash: prev, hash: auditHash(prev, row) });
}

type HashedFields = { employee_id: string | null; action: string; entity: string | null; entity_id: string | null; data_json: string | null; created_at: string };

export function auditHash(prev: string | null, r: HashedFields): string {
  return createHash("sha256")
    .update(JSON.stringify([prev ?? "", r.employee_id ?? "", r.action, r.entity ?? "", r.entity_id ?? "", r.data_json ?? "null", r.created_at]))
    .digest("hex");
}

/** Recomputes the hash chain. Rows written before the chain existed (no hash) are skipped. */
export function verifyAuditChain(ctx: Ctx) {
  const rows = ctx.db.raw
    .prepare("SELECT id, employee_id, action, entity, entity_id, data_json, created_at, prev_hash, hash FROM audit_log WHERE hash IS NOT NULL ORDER BY rowid")
    .all() as (HashedFields & { id: string; prev_hash: string | null; hash: string })[];
  let prev: string | null | undefined;
  for (const r of rows) {
    if (prev !== undefined && r.prev_hash !== prev) return { ok: false, checked: rows.length, brokenAt: r.id, createdAt: r.created_at, problem: "gap" as const };
    if (auditHash(r.prev_hash, r) !== r.hash) return { ok: false, checked: rows.length, brokenAt: r.id, createdAt: r.created_at, problem: "modified" as const };
    prev = r.hash;
  }
  return { ok: true, checked: rows.length, brokenAt: null, createdAt: null, problem: null };
}
