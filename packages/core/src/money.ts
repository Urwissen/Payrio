/**
 * All monetary amounts are integer cents. This avoids floating point rounding errors.
 */
export type Cents = number;

export function assertCents(value: number, label = "Amount"): Cents {
  if (!Number.isInteger(value)) throw new Error(`${label} must be an integer number of cents (got ${value})`);
  return value;
}

/** Commercial rounding (half away from zero). */
export function roundHalfAwayFromZero(value: number): number {
  return Math.sign(value) * Math.round(Math.abs(value) + Number.EPSILON * Math.abs(value));
}

export function percentOf(amount: Cents, percent: number): Cents {
  return roundHalfAwayFromZero((amount * percent) / 100);
}

export function sum(values: Cents[]): Cents {
  return values.reduce((a, b) => a + b, 0);
}

/**
 * Distributes an amount proportionally to weights so the parts add up exactly
 * (largest remainder method). Used for discount allocation and bill splitting.
 */
export function allocate(amount: Cents, weights: number[]): Cents[] {
  if (weights.length === 0) return [];
  const total = weights.reduce((a, b) => a + b, 0);
  if (total === 0) {
    return allocate(amount, weights.map(() => 1));
  }
  const sign = amount < 0 ? -1 : 1;
  const abs = Math.abs(amount);
  const raw = weights.map((w) => (abs * w) / total);
  const floors = raw.map((r) => Math.floor(r));
  let remainder = abs - floors.reduce((a, b) => a + b, 0);
  const order = raw
    .map((r, i) => ({ i, frac: r - Math.floor(r) }))
    .sort((a, b) => b.frac - a.frac || a.i - b.i);
  for (let k = 0; remainder > 0; k = (k + 1) % order.length, remainder--) {
    floors[order[k].i] += 1;
  }
  return floors.map((f) => f * sign);
}

/** Splits an amount into n parts that are as equal as possible. */
export function splitEvenly(amount: Cents, parts: number): Cents[] {
  if (parts < 1 || !Number.isInteger(parts)) throw new Error("Number of parts must be a positive integer");
  return allocate(amount, Array.from({ length: parts }, () => 1));
}

let currentCurrency = "EUR";

/** Sets the process-wide currency (ISO 4217, e.g. EUR or GEL). */
export function setCurrency(code: string) {
  currentCurrency = code.toUpperCase();
}
export const currency = () => currentCurrency;

/** Formats cents in the configured currency. */
export function formatMoney(cents: Cents, locale = "de-DE", code = currentCurrency): string {
  return new Intl.NumberFormat(locale, { style: "currency", currency: code }).format(cents / 100);
}

/** Kept for compatibility: formats in the configured currency (EUR by default). */
export function formatEUR(cents: Cents, locale = "de-DE"): string {
  return formatMoney(cents, locale);
}

/** "12,50" oder "12.50" → 1250 */
export function parseEUR(input: string): Cents {
  const cleaned = input.replace(/[€\s]/g, "").replace(/\.(?=\d{3}(\D|$))/g, "").replace(",", ".");
  const value = Number(cleaned);
  if (!Number.isFinite(value)) throw new Error(`Invalid amount: ${input}`);
  return roundHalfAwayFromZero(value * 100);
}

/** Cash rounding (e.g. to 5 cents) for markets that use it. */
export function roundCash(amount: Cents, step = 1): Cents {
  if (step <= 1) return amount;
  return roundHalfAwayFromZero(amount / step) * step;
}
