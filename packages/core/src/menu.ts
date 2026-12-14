/**
 * Food cost and menu engineering: recipe costs (also nested sub-recipes), food cost
 * percentage, price suggestions for a target food cost, alerts on purchase price
 * changes and the Kasavana & Smith menu engineering matrix.
 */
import { Cents, roundHalfAwayFromZero } from "./money.js";
import { netFromGross } from "./tax.js";

export interface RecipeLine {
  componentId: string;
  quantity: number;
  wastePercent?: number;
}

/**
 * Cost of one unit of a product: the sum of its recipe lines (recursively for sub-recipes)
 * or its own unit cost if it has no recipe. Cycles are cut off.
 */
export function deepRecipeCost(productId: string, recipeOf: (id: string) => RecipeLine[], unitCost: (id: string) => Cents, seen: Set<string> = new Set()): number {
  if (seen.has(productId)) return 0;
  const lines = recipeOf(productId);
  if (!lines.length) return unitCost(productId);
  const next = new Set(seen).add(productId);
  return lines.reduce((acc, l) => acc + l.quantity * (1 + (l.wastePercent ?? 0) / 100) * deepRecipeCost(l.componentId, recipeOf, unitCost, next), 0);
}

/** Ingredient quantities per unit after resolving sub-recipes (only leaves, i.e. stock items). */
export function explodeRecipe(productId: string, recipeOf: (id: string) => RecipeLine[], isLeaf: (id: string) => boolean, quantity = 1, seen: Set<string> = new Set()): Map<string, number> {
  const out = new Map<string, number>();
  if (seen.has(productId)) return out;
  const next = new Set(seen).add(productId);
  for (const l of recipeOf(productId)) {
    const q = quantity * l.quantity * (1 + (l.wastePercent ?? 0) / 100);
    if (isLeaf(l.componentId) || !recipeOf(l.componentId).length) out.set(l.componentId, (out.get(l.componentId) ?? 0) + q);
    else for (const [k, v] of explodeRecipe(l.componentId, recipeOf, isLeaf, q, next)) out.set(k, (out.get(k) ?? 0) + v);
  }
  return out;
}

/** Food cost in percent of the net selling price. */
export function foodCostPercent(grossPrice: Cents, cost: number, vatRate: number): number {
  const net = netFromGross(grossPrice, vatRate);
  if (net <= 0) return 0;
  return Math.round((cost / net) * 1000) / 10;
}

/** Gross price that reaches the target food cost, rounded up to the next 10 cents. */
export function priceForFoodCost(cost: number, targetPercent: number, vatRate: number): Cents {
  if (targetPercent <= 0) return 0;
  const net = cost / (targetPercent / 100);
  const gross = net * (1 + vatRate / 100);
  return Math.ceil(roundHalfAwayFromZero(gross) / 10) * 10;
}

export type FoodCostStatus = "ok" | "warning" | "critical";

/** Traffic light: above target is a warning, more than 5 points above is critical. */
export function foodCostStatus(percent: number, target: number): FoodCostStatus {
  if (percent <= target) return "ok";
  return percent > target + 5 ? "critical" : "warning";
}

/** Change of a purchase price in percent (positive = more expensive). */
export function costChangePercent(oldCost: number, newCost: number): number {
  if (oldCost <= 0) return newCost > 0 ? 100 : 0;
  return Math.round(((newCost - oldCost) / oldCost) * 1000) / 10;
}

// ---------------------------------------------------------------------------
// Menu engineering
// ---------------------------------------------------------------------------

export type MenuClass = "star" | "plowhorse" | "puzzle" | "dog";

export interface MenuItemInput {
  id: string;
  name: string;
  sold: number;
  /** Net revenue of all units sold */
  netRevenue: Cents;
  /** Food cost of all units sold */
  cost: number;
  category?: string | null;
}

export interface MenuItemResult extends MenuItemInput {
  /** Contribution margin per unit (net price - cost) */
  margin: number;
  totalMargin: number;
  mixPercent: number;
  foodCostPercent: number;
  popular: boolean;
  profitable: boolean;
  class: MenuClass;
  recommendation: string;
}

/**
 * Kasavana & Smith: an item is popular when its share of units sold is at least 70 % of
 * an equal share (0.7 / n), and profitable when its unit margin is at least the
 * weighted average margin of the menu.
 */
export function menuEngineering(items: MenuItemInput[]): { items: MenuItemResult[]; averageMargin: number; popularityThreshold: number } {
  const sold = items.filter((i) => i.sold > 0);
  const totalUnits = sold.reduce((a, i) => a + i.sold, 0);
  const totalMargin = sold.reduce((a, i) => a + (i.netRevenue - i.cost), 0);
  const averageMargin = totalUnits ? totalMargin / totalUnits : 0;
  const popularityThreshold = sold.length ? (0.7 / sold.length) * 100 : 0;
  const result = sold.map((i) => {
    const margin = (i.netRevenue - i.cost) / i.sold;
    const mixPercent = totalUnits ? (i.sold / totalUnits) * 100 : 0;
    const popular = mixPercent >= popularityThreshold;
    const profitable = margin >= averageMargin;
    const cls: MenuClass = popular && profitable ? "star" : popular ? "plowhorse" : profitable ? "puzzle" : "dog";
    return {
      ...i,
      margin: Math.round(margin),
      totalMargin: Math.round(i.netRevenue - i.cost),
      mixPercent: Math.round(mixPercent * 10) / 10,
      foodCostPercent: i.netRevenue > 0 ? Math.round((i.cost / i.netRevenue) * 1000) / 10 : 0,
      popular,
      profitable,
      class: cls,
      recommendation: RECOMMENDATIONS[cls],
    };
  });
  result.sort((a, b) => b.totalMargin - a.totalMargin);
  return { items: result, averageMargin: Math.round(averageMargin), popularityThreshold: Math.round(popularityThreshold * 10) / 10 };
}

export const RECOMMENDATIONS: Record<MenuClass, string> = {
  star: "Keep quality and placement, test a small price increase",
  plowhorse: "Popular but low margin: raise the price slightly or lower the recipe cost",
  puzzle: "Profitable but rarely sold: promote it, rename it or place it better on the menu",
  dog: "Low margin and rarely sold: remove it or rework it",
};
