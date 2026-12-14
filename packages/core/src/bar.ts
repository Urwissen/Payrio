/**
 * Bar helpers: counting open bottles by weight, youth protection and sales commission.
 */

/**
 * Stock units of a bottle from its weight: full bottles count 1, an open bottle the
 * share of liquid left, (weight − empty) / (full − empty), rounded to 0.01.
 */
export function bottleUnits(weightGrams: number, fullGrams: number, emptyGrams: number): number {
  if (!(fullGrams > emptyGrams)) throw new Error("Full weight must be above the empty weight");
  const share = (weightGrams - emptyGrams) / (fullGrams - emptyGrams);
  return Math.round(Math.min(1, Math.max(0, share)) * 100) / 100;
}

/** Age in full years on a date (YYYY-MM-DD). */
export function ageOn(birthDate: string, on: string): number {
  const [by, bm, bd] = birthDate.slice(0, 10).split("-").map(Number);
  const [y, m, d] = on.slice(0, 10).split("-").map(Number);
  let age = y - by;
  if (m < bm || (m === bm && d < bd)) age--;
  return age;
}

/** Latest birth date that is old enough to buy a product with a minimum age today. */
export function latestBirthDate(minAge: number, on: string): string {
  const [y, m, d] = on.slice(0, 10).split("-").map(Number);
  // 29 February: legally the birthday is on 1 March in non-leap years
  const date = new Date(Date.UTC(y - minAge, m - 1, d));
  return date.toISOString().slice(0, 10);
}

/** Commission in cents for a net amount and a percentage. */
export function commissionFor(netAmount: number, percent: number): number {
  return Math.round((netAmount * percent) / 100);
}
