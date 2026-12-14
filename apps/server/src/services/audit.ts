import type { Ctx } from "../context.js";

/** Append-only audit trail for sensitive actions (voids, discounts, refunds, settings...). */
export function audit(ctx: Ctx, employeeId: string | undefined | null, action: string, entity?: string, entityId?: string, data?: unknown) {
  ctx.db.insert("audit_log", { employee_id: employeeId ?? null, action, entity, entity_id: entityId, data: data ?? null });
}
