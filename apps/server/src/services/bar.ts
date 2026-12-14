import { bottleUnits } from "@payrio/core";
import type { Ctx } from "../context.js";
import { badRequest, conflict, notFound } from "../errors.js";
import * as orders from "./orders.js";
import { recordCount } from "./inventory.js";

type User = Parameters<typeof orders.addLines>[3];

/**
 * Empties returned by a guest (Leergut): a negative deposit line. If the order only holds
 * returns, its total is negative and the cash payout is booked as a negative cash payment.
 */
export function addDepositReturn(ctx: Ctx, orderId: string, data: { productId: string; quantity: number }, user: User) {
  const { db } = ctx;
  const order = db.byId<{ status: string; type: string; refund_of: string | null }>("orders", orderId);
  if (!order) throw notFound("order");
  if (order.status !== "open" && order.status !== "parked") throw conflict(`Order is ${order.status}`);
  if (data.quantity <= 0) throw badRequest("Quantity must be positive");
  const dep = db.byId<{ id: string; name: string; price: number; is_deposit: boolean; vat_in_house: number; vat_takeaway: number }>("products", data.productId);
  if (!dep || !dep.is_deposit) throw badRequest("Not a deposit item");
  db.tx(() => {
    const sort = db.get<{ s: number }>("SELECT COALESCE(MAX(sort), 0) AS s FROM order_lines WHERE order_id = ?", orderId)!.s;
    db.insert("order_lines", {
      order_id: orderId, product_id: dep.id, name: `Leergut ${dep.name}`, quantity: data.quantity, unit_price: -dep.price,
      vat_id: order.type === "dine_in" ? dep.vat_in_house : dep.vat_takeaway, modifiers: [], status: "served", line_kind: "deposit_return", created_by: user.sub, sort: sort + 1,
    });
    orders.recalc(ctx, orderId);
  });
  return orders.getOrder(ctx, orderId);
}

/** Deposit items for the empties buttons on the POS. */
export function depositItems(ctx: Ctx) {
  return ctx.db.all("SELECT id, name, price FROM products WHERE is_deposit = 1 AND active = 1 ORDER BY price, name");
}

/**
 * Bar stock count by weight: closed bottles are counted as whole units, each open bottle
 * is weighed and converted with the product's full and empty weight.
 */
export function countByWeight(ctx: Ctx, countId: string, entries: { productId: string; fullBottles?: number; weightsGrams: number[] }[]) {
  const converted = entries.map((e) => {
    const p = ctx.db.byId<{ name: string; full_weight_g: number | null; empty_weight_g: number | null }>("products", e.productId);
    if (!p) throw notFound(`product ${e.productId}`);
    if (!p.full_weight_g || p.empty_weight_g == null) throw badRequest(`${p.name}: full and empty bottle weight are not set`);
    const open = e.weightsGrams.reduce((s, w) => s + bottleUnits(w, p.full_weight_g!, p.empty_weight_g!), 0);
    return { productId: e.productId, counted: Number(((e.fullBottles ?? 0) + open).toFixed(2)) };
  });
  return recordCount(ctx, countId, converted.map((c) => ({ ...c, mode: "set" as const })));
}
