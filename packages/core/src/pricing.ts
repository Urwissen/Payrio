import { allocate, Cents, percentOf, roundHalfAwayFromZero, sum } from "./money.js";
import { TaxBreakdownLine, taxBreakdown, VatId } from "./tax.js";

export interface ModifierSelection {
  modifierId?: string;
  name: string;
  /** Surcharge per unit (may be negative, e.g. "no cheese" -0.50) */
  price: Cents;
  quantity?: number;
}

export type Discount =
  | { type: "percent"; value: number; reason?: string }
  | { type: "amount"; value: Cents; reason?: string };

export interface PricedLineInput {
  id: string;
  name: string;
  /** Quantity; decimal for weighed items (kg) */
  quantity: number;
  unitPrice: Cents;
  vatId: VatId;
  modifiers?: ModifierSelection[];
  discount?: Discount | null;
  voided?: boolean;
  /** Category, used by promotions */
  categoryId?: string | null;
  productId?: string | null;
  /** Container deposits (Pfand): never discounted, no service charge */
  noDiscount?: boolean;
}

export interface PricedLine extends PricedLineInput {
  unitTotal: Cents; // unit price incl. modifiers
  gross: Cents; // before discounts
  lineDiscount: Cents; // positive amount
  orderDiscountShare: Cents; // share of the order discount
  promotionDiscount: Cents;
  total: Cents; // final gross amount
}

export interface OrderTotals {
  lines: PricedLine[];
  subtotal: Cents; // gross sum before any discount
  discountTotal: Cents;
  serviceCharge: Cents;
  total: Cents; // amount due (excluding tips)
  taxes: TaxBreakdownLine[];
}

export function modifierTotal(mods: ModifierSelection[] = []): Cents {
  return sum(mods.map((m) => m.price * (m.quantity ?? 1)));
}

export function discountAmount(base: Cents, discount?: Discount | null): Cents {
  if (!discount) return 0;
  if (discount.type === "percent") {
    if (discount.value < 0 || discount.value > 100) throw new Error("Discount must be between 0 and 100 %");
    return percentOf(base, discount.value);
  }
  return Math.min(Math.max(discount.value, 0), Math.max(base, 0));
}

export interface PriceOptions {
  orderDiscount?: Discount | null;
  /** Service charge in percent (taxable, allocated across VAT rates) */
  serviceChargePercent?: number;
  /** Promotion discounts per line (id -> amount), e.g. from the promotion engine */
  promotionDiscounts?: Record<string, Cents>;
}

/**
 * Computes line, discount, service charge and tax amounts for an order.
 * Order discounts are allocated proportionally to lines so the tax breakdown stays correct.
 */
export function priceOrder(inputs: PricedLineInput[], opts: PriceOptions = {}): OrderTotals {
  const active = inputs.filter((l) => !l.voided);
  const pre = active.map((l) => {
    const unitTotal = l.unitPrice + modifierTotal(l.modifiers);
    const gross = roundHalfAwayFromZero(unitTotal * l.quantity);
    const promotionDiscount = Math.min(opts.promotionDiscounts?.[l.id] ?? 0, Math.max(gross, 0));
    const lineDiscount = discountAmount(gross - promotionDiscount, l.discount);
    return { ...l, unitTotal, gross, lineDiscount, promotionDiscount };
  });

  const afterLine = pre.map((l) => l.gross - l.lineDiscount - l.promotionDiscount);
  const discountable = afterLine.map((v, i) => (pre[i].noDiscount ? 0 : v));
  const baseForOrderDiscount = sum(discountable);
  const orderDiscount = Math.max(0, Math.min(discountAmount(baseForOrderDiscount, opts.orderDiscount), baseForOrderDiscount));
  const shares = orderDiscount ? allocate(orderDiscount, discountable.map((v) => Math.max(v, 0))) : discountable.map(() => 0);

  const lines: PricedLine[] = pre.map((l, i) => ({
    ...l,
    orderDiscountShare: shares[i] ?? 0,
    total: afterLine[i] - (shares[i] ?? 0),
  }));

  const goods = sum(lines.map((l) => l.total));
  const serviceBase = sum(lines.map((l) => (l.noDiscount ? 0 : l.total)));
  const serviceCharge = opts.serviceChargePercent ? percentOf(serviceBase, opts.serviceChargePercent) : 0;
  const serviceShares = serviceCharge ? allocate(serviceCharge, lines.map((l) => (l.noDiscount ? 0 : Math.max(l.total, 0)))) : lines.map(() => 0);

  const taxes = taxBreakdown(lines.map((l, i) => ({ vatId: l.vatId, gross: l.total + (serviceShares[i] ?? 0) })));
  const subtotal = sum(lines.map((l) => l.gross));
  const discountTotal = sum(lines.map((l) => l.lineDiscount + l.orderDiscountShare + l.promotionDiscount));

  return { lines, subtotal, discountTotal, serviceCharge, total: goods + serviceCharge, taxes };
}

// ---------------------------------------------------------------------------
// Promotions
// ---------------------------------------------------------------------------

export type PromotionRule =
  | {
      id: string;
      name: string;
      type: "percent_off";
      percent: number;
      productIds?: string[];
      categoryIds?: string[];
      schedule?: Schedule;
    }
  | {
      id: string;
      name: string;
      type: "buy_x_get_y";
      buy: number;
      get: number;
      /** Discount on the "get" items in percent (100 = free) */
      percent: number;
      productIds?: string[];
      categoryIds?: string[];
      schedule?: Schedule;
    }
  | {
      id: string;
      name: string;
      type: "bundle_price";
      /** Every group must be matched; one item per group */
      groups: { productIds?: string[]; categoryIds?: string[] }[];
      price: Cents;
      schedule?: Schedule;
    };

export interface Schedule {
  /** 0 = Sunday ... 6 = Saturday */
  weekdays?: number[];
  /** "HH:MM" */
  from?: string;
  to?: string;
  startDate?: string;
  endDate?: string;
}

export function scheduleActive(s: Schedule | undefined, at: Date): boolean {
  if (!s) return true;
  if (s.weekdays && s.weekdays.length && !s.weekdays.includes(at.getDay())) return false;
  const iso = at.toISOString().slice(0, 10);
  if (s.startDate && iso < s.startDate) return false;
  if (s.endDate && iso > s.endDate) return false;
  const hm = `${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  if (s.from && s.to) {
    if (s.from <= s.to) {
      if (hm < s.from || hm >= s.to) return false;
    } else if (hm < s.from && hm >= s.to) return false; // crosses midnight
  }
  return true;
}

function matches(line: PricedLineInput, productIds?: string[], categoryIds?: string[]): boolean {
  const noFilter = !productIds?.length && !categoryIds?.length;
  if (noFilter) return true;
  return (
    (!!line.productId && !!productIds?.includes(line.productId)) ||
    (!!line.categoryId && !!categoryIds?.includes(line.categoryId))
  );
}

export interface AppliedPromotion {
  promotionId: string;
  name: string;
  amount: Cents;
}

/** Applies promotions and returns the discount per line. */
export function applyPromotions(
  lines: PricedLineInput[],
  rules: PromotionRule[],
  at: Date = new Date(),
): { perLine: Record<string, Cents>; applied: AppliedPromotion[] } {
  const perLine: Record<string, Cents> = {};
  const applied: AppliedPromotion[] = [];
  const active = lines.filter((l) => !l.voided);
  const unit = (l: PricedLineInput) => l.unitPrice + modifierTotal(l.modifiers);
  const add = (id: string, amt: Cents) => (perLine[id] = (perLine[id] ?? 0) + amt);

  for (const rule of rules) {
    if (!scheduleActive(rule.schedule, at)) continue;
    let amount = 0;
    if (rule.type === "percent_off") {
      for (const l of active.filter((l) => matches(l, rule.productIds, rule.categoryIds))) {
        const a = percentOf(roundHalfAwayFromZero(unit(l) * l.quantity), rule.percent);
        add(l.id, a);
        amount += a;
      }
    } else if (rule.type === "buy_x_get_y") {
      // sort units by price ascending; the cheapest get discounted
      const units: { id: string; price: Cents }[] = [];
      for (const l of active.filter((l) => matches(l, rule.productIds, rule.categoryIds))) {
        for (let i = 0; i < Math.floor(l.quantity); i++) units.push({ id: l.id, price: unit(l) });
      }
      const groupSize = rule.buy + rule.get;
      const freeCount = Math.floor(units.length / groupSize) * rule.get;
      units.sort((a, b) => a.price - b.price);
      for (const u of units.slice(0, freeCount)) {
        const a = percentOf(u.price, rule.percent);
        add(u.id, a);
        amount += a;
      }
    } else if (rule.type === "bundle_price") {
      const pool = active.flatMap((l) =>
        Array.from({ length: Math.floor(l.quantity) }, () => ({ line: l, price: unit(l), used: false })),
      );
      for (;;) {
        const picked: typeof pool = [];
        for (const g of rule.groups) {
          const cand = pool
            .filter((p) => !p.used && !picked.includes(p) && matches(p.line, g.productIds, g.categoryIds))
            .sort((a, b) => b.price - a.price)[0];
          if (!cand) break;
          picked.push(cand);
        }
        if (picked.length !== rule.groups.length) break;
        const full = sum(picked.map((p) => p.price));
        const saving = full - rule.price;
        if (saving <= 0) break;
        picked.forEach((p) => (p.used = true));
        const parts = allocate(saving, picked.map((p) => p.price));
        picked.forEach((p, i) => add(p.line.id, parts[i]));
        amount += saving;
      }
    }
    if (amount > 0) applied.push({ promotionId: rule.id, name: rule.name, amount });
  }
  return { perLine, applied };
}
