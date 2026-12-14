import type { Ctx } from "../context.js";
import { badRequest, notFound } from "../errors.js";
import type { LineRow } from "./orders.js";

type TicketStatus = "new" | "in_progress" | "ready" | "served" | "recalled";

/** Kitchen display: open tickets with their items, oldest first. */
export function listTickets(ctx: Ctx, f: { locationId?: string; stationId?: string; status?: string }) {
  const where = ["1 = 1"];
  const p: unknown[] = [];
  if (f.locationId) (where.push("o.location_id = ?"), p.push(f.locationId));
  if (f.stationId) (where.push("kt.station_id = ?"), p.push(f.stationId));
  const statuses = (f.status ?? "new,in_progress,ready").split(",");
  where.push(`kt.status IN (${statuses.map(() => "?").join(",")})`);
  p.push(...statuses);
  const tickets = ctx.db.all<{ id: string; line_ids: string[]; created_at: string }>(
    `SELECT kt.*, o.number AS order_number, o.type AS order_type, o.name AS order_name, o.note AS order_note, o.source,
            t.name AS table_name, e.first_name AS server_name, ks.name AS station_name
       FROM kitchen_tickets kt JOIN orders o ON o.id = kt.order_id
       LEFT JOIN tables t ON t.id = o.table_id LEFT JOIN employees e ON e.id = o.employee_id LEFT JOIN kitchen_stations ks ON ks.id = kt.station_id
      WHERE ${where.join(" AND ")} ORDER BY kt.rush DESC, kt.created_at`,
    ...p,
  );
  return tickets.map((t) => ({
    ...t,
    elapsed_seconds: Math.round((Date.now() - new Date(t.created_at).getTime()) / 1000),
    items: t.line_ids.length
      ? ctx.db.all<LineRow>(`SELECT id, name, quantity, modifiers_json, note, seat, course, status FROM order_lines WHERE id IN (${t.line_ids.map(() => "?").join(",")})`, ...t.line_ids)
      : [],
  }));
}

export function updateTicket(ctx: Ctx, ticketId: string, status: TicketStatus) {
  const { db } = ctx;
  const t = db.get<{ id: string; order_id: string; line_ids: string[]; station_id: string | null }>("SELECT * FROM kitchen_tickets WHERE id = ?", ticketId);
  if (!t) throw notFound("ticket");
  const now = new Date().toISOString();
  const lineStatus: Record<TicketStatus, string> = { new: "sent", recalled: "sent", in_progress: "preparing", ready: "ready", served: "served" };
  if (!lineStatus[status]) throw badRequest("Invalid status");
  db.tx(() => {
    db.update("kitchen_tickets", ticketId, {
      status: status === "recalled" ? "new" : status,
      started_at: status === "in_progress" ? now : undefined,
      ready_at: status === "ready" ? now : status === "recalled" ? null : undefined,
      served_at: status === "served" ? now : undefined,
    });
    for (const id of t.line_ids) db.run("UPDATE order_lines SET status = ? WHERE id = ? AND status != 'voided'", lineStatus[status], id);
  });
  const order = db.byId<{ location_id: string; table_id: string | null }>("orders", t.order_id)!;
  ctx.events.publish({ type: "kitchen.ticket", locationId: order.location_id, ticketId, stationId: t.station_id, status });
  if (status === "ready") {
    const open = db.get<{ n: number }>("SELECT COUNT(*) AS n FROM kitchen_tickets WHERE order_id = ? AND status IN ('new', 'in_progress')", t.order_id)!.n;
    if (!open) ctx.events.publish({ type: "kitchen.ready", locationId: order.location_id, orderId: t.order_id, tableId: order.table_id });
  }
  return db.byId("kitchen_tickets", ticketId);
}

/** Marks a single item as ready (partial bump). */
export function bumpLine(ctx: Ctx, lineId: string) {
  ctx.db.run("UPDATE order_lines SET status = 'ready' WHERE id = ? AND status IN ('sent', 'preparing')", lineId);
  return ctx.db.byId("order_lines", lineId);
}

/** Toggles "sold out" (86) for a product from the kitchen. */
export function setSoldOut(ctx: Ctx, productId: string, soldOut: boolean) {
  ctx.db.run("UPDATE products SET sold_out = ? WHERE id = ?", soldOut ? 1 : 0, productId);
  ctx.events.publish({ type: "catalog.updated" });
  ctx.events.domain("product.updated", { id: productId, soldOut });
  return ctx.db.byId("products", productId);
}
