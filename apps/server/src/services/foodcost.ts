import { addDays, costChangePercent, deepRecipeCost, explodeRecipe, forecastDay, foodCostPercent, foodCostStatus, priceForFoodCost, VAT_RATES, VatId } from "@payrio/core";
import type { Ctx } from "../context.js";
import { badRequest, notFound } from "../errors.js";
import { consumeForSale, getCount, moveStock, recipeLines } from "./inventory.js";

/**
 * Food cost control: live recipe costs from current purchase prices, food cost per dish,
 * alerts when purchase prices rise, waste with reasons and the variance analysis after a
 * stock count (Soll-Ist-Abgleich).
 */

export interface FoodCostSettings {
  /** Target food cost in percent of the net price */
  targetPercent: number;
  /** Purchase price change (percent) from which an alert is raised */
  alertThresholdPercent: number;
}

export const DEFAULT_FOOD_COST: FoodCostSettings = { targetPercent: 30, alertThresholdPercent: 5 };
export const foodCostSettings = (ctx: Ctx) => ({ ...DEFAULT_FOOD_COST, ...ctx.db.getSetting<Partial<FoodCostSettings>>("food_cost", {}) });

/** Current unit cost: moving average cost at the location, else the purchase price on the product. */
export function unitCost(ctx: Ctx, productId: string, locationId?: string | null): number {
  if (locationId) {
    const lvl = ctx.db.get<{ avg_cost: number; on_hand: number }>("SELECT avg_cost, on_hand FROM inventory_levels WHERE product_id = ? AND location_id = ?", productId, locationId);
    if (lvl && lvl.avg_cost > 0) return lvl.avg_cost;
  }
  return ctx.db.get<{ cost: number }>("SELECT cost FROM products WHERE id = ?", productId)?.cost ?? 0;
}

/** Cost of one unit of a product, following sub-recipes down to purchased items. */
export function recipeCost(ctx: Ctx, productId: string, locationId?: string | null): number {
  return deepRecipeCost(productId, (id) => recipeLines(ctx, id), (id) => unitCost(ctx, id, locationId));
}

export function unitCostWithModifiers(ctx: Ctx, productId: string, locationId: string, modifiers: { productId?: string | null }[]): number {
  const base = recipeCost(ctx, productId, locationId);
  return Math.round(modifiers.reduce((a, m) => a + (m.productId ? recipeCost(ctx, m.productId, locationId) : 0), base));
}

interface DishRow {
  id: string;
  name: string;
  price: number;
  vat_in_house: VatId;
  category_id: string | null;
  category_name: string | null;
  cost: number;
}

/** Food cost per dish with target price and traffic light. */
export function foodCostOverview(ctx: Ctx, locationId?: string | null) {
  const s = foodCostSettings(ctx);
  const dishes = ctx.db.all<DishRow>(
    `SELECT p.id, p.name, COALESCE(plp.price, p.price) AS price, p.vat_in_house, p.category_id, c.name AS category_name, p.cost
       FROM products p LEFT JOIN categories c ON c.id = p.category_id
       LEFT JOIN product_location_prices plp ON plp.product_id = p.id AND plp.location_id = ?
      WHERE p.active = 1 AND p.kind NOT IN ('ingredient', 'gift_card', 'service') AND p.open_price = 0 AND p.price > 0
        AND (? IS NULL OR COALESCE(plp.available, 1) = 1)
      ORDER BY c.sort, p.name`,
    locationId ?? null,
    locationId ?? null,
  );
  const rows = dishes.map((d) => {
    const lines = ctx.db.all<{ component_id: string; quantity: number; waste_percent: number; name: string; unit: string }>(
      "SELECT pc.component_id, pc.quantity, pc.waste_percent, p.name, p.unit FROM product_components pc JOIN products p ON p.id = pc.component_id WHERE pc.product_id = ?",
      d.id,
    );
    const cost = Math.round(recipeCost(ctx, d.id, locationId));
    const rate = VAT_RATES[d.vat_in_house] ?? 0;
    const pct = foodCostPercent(d.price, cost, rate);
    return {
      id: d.id,
      name: d.name,
      category: d.category_name,
      price: d.price,
      vatRate: rate,
      cost,
      hasRecipe: lines.length > 0,
      components: lines.map((l) => {
        const c = recipeCost(ctx, l.component_id, locationId);
        return { productId: l.component_id, name: l.name, unit: l.unit, quantity: l.quantity, wastePercent: l.waste_percent, unitCost: Math.round(c), cost: Math.round(l.quantity * (1 + l.waste_percent / 100) * c) };
      }),
      margin: Math.round(d.price * (100 / (100 + rate))) - cost,
      foodCostPercent: pct,
      status: foodCostStatus(pct, s.targetPercent),
      targetPrice: priceForFoodCost(cost, s.targetPercent, rate),
    };
  });
  const withRecipe = rows.filter((r) => r.cost > 0);
  return {
    settings: s,
    dishes: rows,
    averageFoodCostPercent: withRecipe.length ? Math.round((withRecipe.reduce((a, r) => a + r.foodCostPercent, 0) / withRecipe.length) * 10) / 10 : 0,
    aboveTarget: rows.filter((r) => r.status !== "ok").length,
    openAlerts: ctx.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM cost_alerts WHERE status = 'open'")!.n,
  };
}

/** Products that use an ingredient, directly or through sub-recipes. */
export function dishesUsing(ctx: Ctx, ingredientId: string, seen = new Set<string>()): string[] {
  const direct = ctx.db.all<{ product_id: string }>("SELECT DISTINCT product_id FROM product_components WHERE component_id = ?", ingredientId).map((r) => r.product_id);
  const out = new Set<string>();
  for (const id of direct) {
    if (seen.has(id)) continue;
    seen.add(id);
    out.add(id);
    for (const parent of dishesUsing(ctx, id, seen)) out.add(parent);
  }
  return [...out];
}

/**
 * Raises an alert when a purchase price changes by more than the threshold, listing the
 * affected dishes with their new food cost and a suggested price.
 */
export function checkCostChange(ctx: Ctx, productId: string, oldCost: number, newCost: number, source?: string) {
  const s = foodCostSettings(ctx);
  const change = costChangePercent(oldCost, newCost);
  if (oldCost <= 0 || Math.abs(change) < s.alertThresholdPercent) return null;
  const affected = dishesUsing(ctx, productId)
    .map((id) => ctx.db.get<{ id: string; name: string; price: number; vat_in_house: VatId; kind: string; active: boolean }>("SELECT id, name, price, vat_in_house, kind, active FROM products WHERE id = ?", id)!)
    .filter((p) => p.active && p.kind !== "ingredient" && p.price > 0)
    .map((p) => {
      const cost = Math.round(recipeCost(ctx, p.id));
      const rate = VAT_RATES[p.vat_in_house] ?? 0;
      const pct = foodCostPercent(p.price, cost, rate);
      return { productId: p.id, name: p.name, price: p.price, newCost: cost, foodCostPercent: pct, status: foodCostStatus(pct, s.targetPercent), suggestedPrice: priceForFoodCost(cost, s.targetPercent, rate) };
    });
  // only price increases and decreases that matter; decreases are informative
  return ctx.db.insert("cost_alerts", { product_id: productId, old_cost: oldCost, new_cost: newCost, change_percent: change, source: source ?? null, affected });
}

export function listCostAlerts(ctx: Ctx, status?: string) {
  return ctx.db.all(
    `SELECT a.*, p.name AS product_name, p.unit FROM cost_alerts a JOIN products p ON p.id = a.product_id
      WHERE (? IS NULL OR a.status = ?) ORDER BY a.created_at DESC LIMIT 200`,
    status ?? null,
    status ?? null,
  );
}

// ---------------------------------------------------------------------------
// Waste
// ---------------------------------------------------------------------------

export const WASTE_REASONS = ["spoiled", "expired", "breakage", "preparation", "overproduction", "returned", "staff_meal", "theft", "other"] as const;
export type WasteReason = (typeof WASTE_REASONS)[number];

/** Books waste: stock items directly, dishes through their recipe. */
export function recordWaste(ctx: Ctx, input: { locationId: string; productId: string; quantity: number; reason: WasteReason; note?: string | null; photo?: string | null }, employeeId?: string) {
  const { db } = ctx;
  if (input.quantity <= 0) throw badRequest("Quantity must be positive");
  if (input.photo && input.photo.length > 2_000_000) throw badRequest("Photo is too large");
  const p = db.byId<{ id: string; track_stock: boolean }>("products", input.productId);
  if (!p) throw notFound("product");
  return db.tx(() => {
    const value = Math.round(recipeCost(ctx, p.id, input.locationId) * input.quantity);
    const entry = db.insert<{ id: string }>("waste_entries", {
      location_id: input.locationId, product_id: p.id, quantity: input.quantity, reason: input.reason, value,
      note: input.note ?? null, photo: input.photo ?? null, employee_id: employeeId ?? null,
    });
    if (p.track_stock) moveStock(ctx, { productId: p.id, locationId: input.locationId, type: "waste", quantity: input.quantity, referenceType: "waste", referenceId: entry.id, employeeId, note: input.note ?? undefined, reason: input.reason });
    else consumeForSale(ctx, p.id, input.locationId, input.quantity, [], { type: "waste", id: entry.id }, "waste", { reason: input.reason, employeeId, note: input.note ?? undefined });
    return db.byId("waste_entries", entry.id);
  });
}

/** Waste by reason, product and employee with value and share of revenue. */
export function wasteReport(ctx: Ctx, from: string, to: string, locationId?: string) {
  const rows = ctx.db.all<{ id: string; product_id: string; name: string; unit: string; quantity: number; reason: string; value: number; note: string | null; employee: string | null; created_at: string; location_id: string }>(
    `SELECT w.id, w.product_id, p.name, p.unit, w.quantity, w.reason, w.value, w.note, e.first_name AS employee, w.created_at, w.location_id
       FROM waste_entries w JOIN products p ON p.id = w.product_id LEFT JOIN employees e ON e.id = w.employee_id
      WHERE w.created_at >= ? AND w.created_at < ? AND (? IS NULL OR w.location_id = ?) ORDER BY w.created_at DESC`,
    from, to, locationId ?? null, locationId ?? null,
  );
  const group = (key: (r: (typeof rows)[number]) => string) => {
    const m = new Map<string, { key: string; quantity: number; value: number; count: number }>();
    for (const r of rows) {
      const k = key(r);
      const g = m.get(k) ?? { key: k, quantity: 0, value: 0, count: 0 };
      g.quantity += r.quantity;
      g.value += r.value;
      g.count++;
      m.set(k, g);
    }
    return [...m.values()].sort((a, b) => b.value - a.value);
  };
  const revenue = ctx.db.get<{ s: number }>(
    "SELECT COALESCE(SUM(total - tip), 0) AS s FROM orders WHERE status IN ('paid', 'partially_refunded') AND training = 0 AND closed_at >= ? AND closed_at < ? AND (? IS NULL OR location_id = ?)",
    from, to, locationId ?? null, locationId ?? null,
  )!.s;
  const total = rows.reduce((a, r) => a + r.value, 0);
  const span = Date.parse(to) - Date.parse(from);
  const previous = ctx.db.get<{ s: number }>(
    "SELECT COALESCE(SUM(value), 0) AS s FROM waste_entries WHERE created_at >= ? AND created_at < ? AND (? IS NULL OR location_id = ?)",
    new Date(Date.parse(from) - span).toISOString(), from, locationId ?? null, locationId ?? null,
  )!.s;
  const byReason = group((r) => r.reason);
  const byProduct = group((r) => r.name);
  return {
    total,
    previousTotal: previous,
    changePercent: previous > 0 ? Math.round(((total - previous) / previous) * 1000) / 10 : null,
    insights: wasteInsights(byReason, byProduct, total),
    revenue,
    percentOfRevenue: revenue > 0 ? Math.round((total / revenue) * 1000) / 10 : 0,
    byReason,
    byProduct,
    byEmployee: group((r) => r.employee ?? "—"),
    entries: rows.slice(0, 500),
  };
}

const REASON_TIPS: Record<string, string> = {
  spoiled: "Order smaller amounts more often and store first in, first out",
  expired: "Order smaller amounts more often and store first in, first out",
  overproduction: "Prepare by the forecast on the prep list instead of fixed quantities",
  preparation: "Check portioning and trimming; train the team on the recipe",
  breakage: "Check storage and transport; fix shelves and trays",
  returned: "Ask guests why and check the recipe and cooking times",
  staff_meal: "Set a fixed staff meal budget",
  theft: "Count high-value items daily and limit access",
  other: "Record a precise reason so it can be fixed",
};

/** The biggest levers: top products and reasons with what to do about them. */
function wasteInsights(byReason: { key: string; value: number }[], byProduct: { key: string; value: number; count: number }[], total: number) {
  if (!total) return [];
  const out: { kind: "reason" | "product"; key: string; value: number; share: number; tip: string }[] = [];
  for (const r of byReason.slice(0, 2)) out.push({ kind: "reason", key: r.key, value: r.value, share: Math.round((r.value / total) * 100), tip: REASON_TIPS[r.key] ?? REASON_TIPS.other });
  for (const p of byProduct.slice(0, 3)) out.push({ kind: "product", key: p.key, value: p.value, share: Math.round((p.value / total) * 100), tip: p.count > 2 ? "Wasted repeatedly: lower the par level or the order quantity" : "Check storage and order quantity" });
  return out;
}

// ---------------------------------------------------------------------------
// Prep list
// ---------------------------------------------------------------------------

/**
 * Prep list for a day: forecast portions per dish (same weekday of the last 4 weeks) and the
 * ingredients needed for them, compared with stock. Preparing to the forecast instead of
 * fixed quantities avoids overproduction, the biggest source of kitchen waste.
 */
export function prepList(ctx: Ctx, locationId: string, date: string) {
  const since = addDays(date, -28);
  const sales = ctx.db.all<{ product_id: string; name: string; date: string; qty: number }>(
    `SELECT l.product_id, p.name, substr(o.closed_at, 1, 10) AS date, SUM(l.quantity) AS qty
       FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN products p ON p.id = l.product_id
      WHERE o.location_id = ? AND o.status IN ('paid', 'partially_refunded') AND o.training = 0 AND o.refund_of IS NULL AND l.status != 'voided'
        AND o.closed_at >= ? AND o.closed_at < ? AND EXISTS (SELECT 1 FROM product_components pc WHERE pc.product_id = l.product_id)
      GROUP BY l.product_id, substr(o.closed_at, 1, 10)`,
    locationId, since, date,
  );
  const products = new Map<string, string>();
  for (const s of sales) products.set(s.product_id, s.name);
  const dishes = [...products.entries()]
    .map(([id, name]) => ({ productId: id, name, portions: Math.ceil(forecastDay(sales.filter((s) => s.product_id === id).map((s) => ({ date: s.date, value: s.qty })), date, { weeks: 4, observedSince: since })) }))
    .filter((d) => d.portions > 0)
    .sort((a, b) => b.portions - a.portions);
  const need = new Map<string, number>();
  const isLeaf = (id: string) => !!ctx.db.get<{ t: number }>("SELECT track_stock AS t FROM products WHERE id = ?", id)?.t;
  for (const d of dishes) for (const [k, v] of explodeRecipe(d.productId, (id) => recipeLines(ctx, id), isLeaf, d.portions)) need.set(k, (need.get(k) ?? 0) + v);
  const ingredients = [...need.entries()]
    .map(([id, qty]) => {
      const p = ctx.db.get<{ name: string; unit: string }>("SELECT name, unit FROM products WHERE id = ?", id)!;
      const onHand = ctx.db.get<{ on_hand: number }>("SELECT on_hand FROM inventory_levels WHERE product_id = ? AND location_id = ?", id, locationId)?.on_hand ?? 0;
      return { productId: id, name: p.name, unit: p.unit, quantity: Math.round(qty * 1000) / 1000, onHand, short: onHand < qty };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return { date, dishes, ingredients, shortages: ingredients.filter((i) => i.short).length };
}

// ---------------------------------------------------------------------------
// Stock count variance analysis
// ---------------------------------------------------------------------------

/**
 * Explains the difference found in a stock count: for every counted product the movements
 * since the previous completed count (purchases, recipe usage, recorded waste, transfers) and
 * the unexplained loss in quantity, value and percent of usage.
 */
export function countVarianceAnalysis(ctx: Ctx, countId: string) {
  const count = getCount(ctx, countId) as unknown as { location_id: string; created_at: string; completed_at: string | null; lines: { product_id: string; name: string; unit: string; expected: number; counted: number | null; avg_cost: number }[] };
  const prev = ctx.db.get<{ id: string; completed_at: string }>(
    "SELECT id, completed_at FROM stock_counts WHERE location_id = ? AND status = 'completed' AND completed_at < ? AND id != ? ORDER BY completed_at DESC LIMIT 1",
    count.location_id, count.created_at, countId,
  );
  const since = prev?.completed_at ?? "0000";
  const until = count.created_at;
  const lines = count.lines
    .filter((l) => l.counted != null)
    .map((l) => {
      const mv = ctx.db.all<{ type: string; q: number }>(
        "SELECT type, SUM(quantity) AS q FROM stock_movements WHERE product_id = ? AND location_id = ? AND created_at > ? AND created_at <= ? GROUP BY type",
        l.product_id, count.location_id, since, until,
      );
      const sumOf = (...types: string[]) => Number(mv.filter((m) => types.includes(m.type)).reduce((a, m) => a + m.q, 0).toFixed(4));
      const usage = -sumOf("sale", "production");
      const difference = Number((l.counted! - l.expected).toFixed(4));
      return {
        productId: l.product_id,
        name: l.name,
        unit: l.unit,
        received: sumOf("receipt"),
        usage,
        waste: -sumOf("waste"),
        transfers: sumOf("transfer_in", "transfer_out"),
        expected: l.expected,
        counted: l.counted!,
        difference,
        value: Math.round(difference * l.avg_cost),
        percentOfUsage: usage > 0 ? Math.round((difference / usage) * 1000) / 10 : null,
      };
    })
    .sort((a, b) => a.value - b.value);
  const usageValue = lines.reduce((a, l) => a + l.usage * (count.lines.find((x) => x.product_id === l.productId)?.avg_cost ?? 0), 0);
  const loss = lines.reduce((a, l) => a + Math.min(0, l.value), 0);
  return {
    countId,
    since: prev?.completed_at ?? null,
    until,
    lines,
    totalValue: lines.reduce((a, l) => a + l.value, 0),
    lossValue: loss,
    usageValue: Math.round(usageValue),
    lossPercentOfUsage: usageValue > 0 ? Math.round((-loss / usageValue) * 1000) / 10 : 0,
  };
}
