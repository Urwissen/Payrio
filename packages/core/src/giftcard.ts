import { Cents } from "./money.js";

/**
 * Gift cards / vouchers.
 *
 * Fiscal note (Germany): multi-purpose vouchers ("Mehrzweckgutscheine") are not taxable
 * when sold; VAT applies when they are redeemed. Single-purpose vouchers are taxed at sale.
 * The sale is booked with DSFinV-K business case "MehrzweckgutscheinKauf" and VAT id 5.
 */
export type VoucherKind = "multi_purpose" | "single_purpose";

const ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no ambiguous characters

/** Generates a code like "PAYR-7K2M-QX9D-4H3T" with a mod-32 check character. */
export function generateGiftCardCode(prefix = "PAYR"): string {
  const body = Array.from({ length: 11 }, () => ALPHABET[randomIndex(ALPHABET.length)]).join("");
  const full = body + checkChar(body);
  return `${prefix}-${full.slice(0, 4)}-${full.slice(4, 8)}-${full.slice(8, 12)}`;
}

function randomIndex(n: number): number {
  const buf = new Uint32Array(1);
  globalThis.crypto.getRandomValues(buf);
  return buf[0] % n;
}

function checkChar(body: string): string {
  let acc = 0;
  for (let i = 0; i < body.length; i++) acc = (acc * 31 + ALPHABET.indexOf(body[i]) * (i + 1)) % ALPHABET.length;
  return ALPHABET[acc];
}

export function isValidGiftCardCode(code: string): boolean {
  const parts = code.toUpperCase().split("-");
  if (parts.length !== 4) return false;
  const full = parts.slice(1).join("");
  if (full.length !== 12 || [...full].some((c) => !ALPHABET.includes(c))) return false;
  return checkChar(full.slice(0, 11)) === full[11];
}

export interface GiftCardState {
  balance: Cents;
  status: "active" | "blocked" | "expired";
  expiresAt?: string | null;
}

export function assertRedeemable(card: GiftCardState, amount: Cents, now = new Date()): Cents {
  if (card.status !== "active") throw new Error(`Gift card is ${card.status}`);
  if (card.expiresAt && new Date(card.expiresAt) < now) throw new Error("Gift card has expired");
  if (amount <= 0) throw new Error("Amount must be positive");
  return Math.min(amount, card.balance);
}
