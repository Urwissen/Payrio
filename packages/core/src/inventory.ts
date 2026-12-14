import { Cents, roundHalfAwayFromZero } from "./money.js";

/**
 * Inventory logic shared by retail (multi-location stock, purchase orders, transfers,
 * counts) and hospitality (recipes that deplete ingredients).
 */

export type StockMovementType =
  | "sale"
  | "return"
  | "receipt" // goods received from a purchase order
  | "transfer_out"
  | "transfer_in"
  | "adjustment"
  | "count" // stock take correction
  | "waste"
  | "production"; // recipe consumption

export const OUTBOUND: StockMovementType[] = ["sale", "transfer_out", "waste", "production"];

/** Signed quantity change for a movement type. Adjustment and count carry their own sign. */
export function signedQuantity(type: StockMovementType, quantity: number): number {
  if (type === "adjustment" || type === "count") return quantity;
  return OUTBOUND.includes(type) ? -Math.abs(quantity) : Math.abs(quantity);
}

/** Moving weighted average cost after a goods receipt. */
export function movingAverageCost(onHand: number, currentCost: Cents, receivedQty: number, unitCost: Cents): Cents {
  const base = Math.max(onHand, 0);
  if (base + receivedQty <= 0) return unitCost;
  return roundHalfAwayFromZero((base * currentCost + receivedQty * unitCost) / (base + receivedQty));
}

export interface ReorderInput {
  onHand: number;
  onOrder: number;
  reorderPoint: number;
  /** Target level to restock to */
  reorderQuantity?: number;
  maxStock?: number;
  /** Pack size from the supplier, order quantities are rounded up to it */
  packSize?: number;
}

/** Suggested order quantity (0 if no reorder is needed). */
export function reorderSuggestion(i: ReorderInput): number {
  const available = i.onHand + i.onOrder;
  if (available > i.reorderPoint) return 0;
  let qty = i.maxStock != null ? i.maxStock - available : (i.reorderQuantity ?? i.reorderPoint * 2 - available);
  qty = Math.max(qty, 0);
  const pack = i.packSize && i.packSize > 1 ? i.packSize : 1;
  return Math.ceil(qty / pack) * pack;
}

export interface RecipeComponent {
  ingredientId: string;
  /** Quantity of the ingredient per sold unit, in the ingredient's stock unit */
  quantity: number;
  /** Waste factor in percent, e.g. 10 for trimming loss */
  wastePercent?: number;
}

/** Ingredient consumption for selling `soldQty` units of a recipe product. */
export function recipeConsumption(components: RecipeComponent[], soldQty: number): { ingredientId: string; quantity: number }[] {
  return components.map((c) => ({
    ingredientId: c.ingredientId,
    quantity: Number((c.quantity * soldQty * (1 + (c.wastePercent ?? 0) / 100)).toFixed(4)),
  }));
}

/** Food cost / margin of a recipe. */
export function recipeCost(components: RecipeComponent[], costOf: (ingredientId: string) => Cents): Cents {
  return roundHalfAwayFromZero(
    components.reduce((acc, c) => acc + c.quantity * (1 + (c.wastePercent ?? 0) / 100) * costOf(c.ingredientId), 0),
  );
}

export interface CountLine {
  productId: string;
  expected: number;
  counted: number;
  unitCost: Cents;
}

export function countVariance(lines: CountLine[]) {
  const rows = lines.map((l) => ({
    ...l,
    difference: Number((l.counted - l.expected).toFixed(4)),
    value: roundHalfAwayFromZero((l.counted - l.expected) * l.unitCost),
  }));
  return { rows, totalValue: rows.reduce((a, r) => a + r.value, 0) };
}

/** Margin in percent based on net price and cost. */
export function marginPercent(netPrice: Cents, cost: Cents): number {
  if (netPrice <= 0) return 0;
  return Math.round(((netPrice - cost) / netPrice) * 10000) / 100;
}
