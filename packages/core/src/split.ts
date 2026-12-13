import { allocate, Cents, percentOf, splitEvenly, sum } from "./money.js";

/**
 * Bill splitting: by items, by seat, evenly or by amount.
 */

export interface SplittableLine {
  id: string;
  total: Cents;
  quantity: number;
  seat?: number | null;
}

/** One part of a split bill with the line shares assigned to it. */
export interface SplitPart {
  index: number;
  items: { lineId: string; quantity: number; amount: Cents }[];
  amount: Cents;
}

/** Evenly across n guests. Each line is shared so VAT rates stay correct. */
export function splitEqual(lines: SplittableLine[], guests: number): SplitPart[] {
  const parts: SplitPart[] = Array.from({ length: guests }, (_, index) => ({ index, items: [], amount: 0 }));
  // rotating start index spreads leftover cents fairly
  lines.forEach((line, li) => {
    const amounts = splitEvenly(line.total, guests);
    for (let g = 0; g < guests; g++) {
      const amount = amounts[(g + li) % guests];
      parts[g].items.push({ lineId: line.id, quantity: line.quantity / guests, amount });
      parts[g].amount += amount;
    }
  });
  return parts;
}

/** By seat. Lines without a seat are shared evenly across all seats. */
export function splitBySeat(lines: SplittableLine[]): SplitPart[] {
  const seats = [...new Set(lines.filter((l) => l.seat != null).map((l) => l.seat as number))].sort((a, b) => a - b);
  if (seats.length === 0) return splitEqual(lines, 1);
  const parts: SplitPart[] = seats.map((_, index) => ({ index, items: [], amount: 0 }));
  for (const line of lines) {
    if (line.seat != null) {
      const p = parts[seats.indexOf(line.seat)];
      p.items.push({ lineId: line.id, quantity: line.quantity, amount: line.total });
      p.amount += line.total;
    } else {
      const amounts = splitEvenly(line.total, seats.length);
      amounts.forEach((amount, i) => {
        parts[i].items.push({ lineId: line.id, quantity: line.quantity / seats.length, amount });
        parts[i].amount += amount;
      });
    }
  }
  return parts;
}

/**
 * By items: assignments map quantities of lines to a bill part.
 * Partial quantities are allowed (e.g. 2 of 4 beers).
 */
export function splitByItems(
  lines: SplittableLine[],
  assignments: { partIndex: number; lineId: string; quantity: number }[],
): SplitPart[] {
  const byLine = new Map(lines.map((l) => [l.id, l]));
  const used = new Map<string, number>();
  const partCount = Math.max(0, ...assignments.map((a) => a.partIndex)) + 1;
  const parts: SplitPart[] = Array.from({ length: partCount }, (_, index) => ({ index, items: [], amount: 0 }));
  // allocate amounts exactly per line
  for (const line of lines) {
    const asg = assignments.filter((a) => a.lineId === line.id);
    if (!asg.length) continue;
    const qty = sum(asg.map((a) => a.quantity));
    if (qty - line.quantity > 1e-9) throw new Error(`Line ${line.id}: assigned quantity exceeds the ordered quantity`);
    const assignedAmount = qty === line.quantity ? line.total : Math.round((line.total * qty) / line.quantity);
    const amounts = allocate(assignedAmount, asg.map((a) => a.quantity));
    asg.forEach((a, i) => {
      parts[a.partIndex].items.push({ lineId: line.id, quantity: a.quantity, amount: amounts[i] });
      parts[a.partIndex].amount += amounts[i];
    });
    used.set(line.id, qty);
  }
  for (const a of assignments) if (!byLine.has(a.lineId)) throw new Error(`Unknown line ${a.lineId}`);
  return parts;
}

/** By custom amounts (e.g. "I pay 20"). The rest stays open. */
export function splitByAmounts(total: Cents, amounts: Cents[]): { parts: Cents[]; remaining: Cents } {
  const paid = sum(amounts);
  if (paid > total) throw new Error("Sum of the parts exceeds the bill total");
  return { parts: amounts, remaining: total - paid };
}

// ---------------------------------------------------------------------------
// Tips
// ---------------------------------------------------------------------------

export type TipInput = { type: "percent"; value: number } | { type: "amount"; value: Cents } | { type: "round_up_to"; value: Cents };

export function computeTip(base: Cents, tip: TipInput): Cents {
  switch (tip.type) {
    case "percent":
      return percentOf(base, tip.value);
    case "amount":
      return Math.max(0, tip.value);
    case "round_up_to":
      return Math.max(0, tip.value - base);
  }
}

/** Suggestions for the tip prompt on the terminal. */
export function tipSuggestions(base: Cents, percents = [5, 10, 15]): { label: string; amount: Cents }[] {
  const s = percents.map((p) => ({ label: `${p} %`, amount: percentOf(base, p) }));
  const roundUp = Math.ceil(base / 100) * 100;
  if (roundUp > base) s.push({ label: "Round up", amount: roundUp - base });
  return s;
}

/**
 * Tip pool: distribution by hours worked times a weight (e.g. service 1.0, kitchen 0.5).
 */
export function distributeTipPool(
  pool: Cents,
  employees: { employeeId: string; hours: number; weight?: number }[],
): { employeeId: string; amount: Cents }[] {
  const weights = employees.map((e) => e.hours * (e.weight ?? 1));
  const amounts = allocate(pool, weights);
  return employees.map((e, i) => ({ employeeId: e.employeeId, amount: amounts[i] }));
}

// ---------------------------------------------------------------------------
// Split Pay: guests pay their share of an open bill from their own phone.
// ---------------------------------------------------------------------------

/** A guest payment that covers specific items, or an amount without items. */
export interface GuestShare {
  amount: Cents;
  items?: { lineId: string; quantity: number }[] | null;
}

/** Quantity of each line that no guest payment has claimed yet. */
export function unclaimedQuantities(lines: SplittableLine[], shares: GuestShare[]): Map<string, number> {
  const left = new Map(lines.map((l) => [l.id, l.quantity]));
  for (const s of shares) for (const i of s.items ?? []) left.set(i.lineId, Math.max(0, (left.get(i.lineId) ?? 0) - i.quantity));
  return left;
}

/**
 * Price of the selected items. Partial quantities are priced pro rata on the cumulative
 * claimed quantity, so all shares of a line add up exactly to the line total.
 */
export function amountForItems(lines: SplittableLine[], shares: GuestShare[], selection: { lineId: string; quantity: number }[]): Cents {
  const left = unclaimedQuantities(lines, shares);
  let total = 0;
  for (const sel of selection) {
    const line = lines.find((l) => l.id === sel.lineId);
    if (!line) throw new Error(`Unknown line ${sel.lineId}`);
    const available = left.get(line.id) ?? 0;
    if (sel.quantity <= 0 || sel.quantity > available + 1e-9) throw new Error(`Only ${available} left of this item`);
    // cumulative pricing: shares always add up exactly to the line total
    const claimed = line.quantity - available;
    total += Math.round((line.total * (claimed + sel.quantity)) / line.quantity) - Math.round((line.total * claimed) / line.quantity);
  }
  return total;
}

/** Equal share: the bill is split into `parts` and the guest pays `count` of them (last share gets the remainder). */
export function equalShare(total: Cents, parts: number, count: number, alreadyPaid: Cents): Cents {
  if (parts < 1 || count < 1 || count > parts) throw new Error("Invalid split");
  const per = Math.floor(total / parts);
  const remaining = Math.max(0, total - alreadyPaid);
  return Math.min(remaining, count === parts ? remaining : per * count);
}
