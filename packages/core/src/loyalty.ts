import { Cents, roundHalfAwayFromZero } from "./money.js";

/**
 * Loyalty program: customers earn points per euro spent, climb tiers and
 * redeem points for discounts.
 */
export interface LoyaltyTier {
  id: string;
  name: string;
  /** Lifetime spend (cents) required to reach this tier */
  minSpend: Cents;
  /** Multiplier on earned points, e.g. 1.5 for gold */
  multiplier: number;
  /** Optional automatic discount in percent for this tier */
  discountPercent?: number;
}

export interface LoyaltyConfig {
  enabled: boolean;
  /** Points per full euro spent */
  pointsPerEuro: number;
  /** Value of a single point in cents when redeemed */
  pointValue: Cents;
  /** Minimum points needed before a redemption is allowed */
  minRedeem: number;
  tiers: LoyaltyTier[];
}

export const DEFAULT_LOYALTY: LoyaltyConfig = {
  enabled: true,
  pointsPerEuro: 1,
  pointValue: 5,
  minRedeem: 100,
  tiers: [
    { id: "basic", name: "Basic", minSpend: 0, multiplier: 1 },
    { id: "silver", name: "Silver", minSpend: 50_000, multiplier: 1.25, discountPercent: 2 },
    { id: "gold", name: "Gold", minSpend: 200_000, multiplier: 1.5, discountPercent: 5 },
  ],
};

export function tierFor(config: LoyaltyConfig, lifetimeSpend: Cents): LoyaltyTier | undefined {
  return [...config.tiers].sort((a, b) => b.minSpend - a.minSpend).find((t) => lifetimeSpend >= t.minSpend);
}

export function pointsEarned(config: LoyaltyConfig, amount: Cents, lifetimeSpend: Cents): number {
  if (!config.enabled || amount <= 0) return 0;
  const tier = tierFor(config, lifetimeSpend);
  return Math.floor(Math.floor(amount / 100) * config.pointsPerEuro * (tier?.multiplier ?? 1));
}

/** Returns the discount value for redeeming `points`, capped by the amount due. */
export function redemptionValue(config: LoyaltyConfig, points: number, balance: number, amountDue: Cents): { points: number; value: Cents } {
  if (points > balance) throw new Error("Not enough loyalty points");
  if (points < config.minRedeem) throw new Error(`At least ${config.minRedeem} points are required to redeem`);
  const maxPoints = Math.floor(amountDue / config.pointValue);
  const used = Math.min(points, maxPoints);
  return { points: used, value: roundHalfAwayFromZero(used * config.pointValue) };
}
