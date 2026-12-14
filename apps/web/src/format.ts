import { formatDateWith, formatMoneyIn, formatNumberIn } from "@payrio/core";
import { lang } from "./i18n";

/**
 * Formatting in the UI language. Georgian works even where the browser has no Georgian
 * locale data (Chrome, Android): see formatDateWith / formatNumberIn in @payrio/core.
 */

/** Money in the configured currency (EUR or GEL). */
export const money = (cents: number | null | undefined) => formatMoneyIn(lang(), cents ?? 0);

/** Any date/time with Intl options, e.g. fmtDate(iso, { weekday: "long", day: "numeric", month: "long" }). */
export const fmtDate = (value: string | Date, opts: Intl.DateTimeFormatOptions) => formatDateWith(lang(), value, opts);

export const dateTime = (iso: string | null | undefined) => (iso ? fmtDate(iso, { day: "2-digit", month: "2-digit", year: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : "");

export const date = (iso: string | null | undefined) => (iso ? fmtDate(iso, { day: "2-digit", month: "2-digit", year: "numeric" }) : "");

export const time = (iso: string | null | undefined) => (iso ? fmtDate(iso, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }) : "");

/** Weekday with day and month, e.g. "Mo., 14.12." / "Mon 14/12" / "ორშ, 14.12.". */
export const weekdayShort = (iso: string) => fmtDate(iso, { weekday: "short", day: "2-digit", month: "2-digit" });

/** A number in the UI language. */
export const num = (n: number | null | undefined, digits = 2) => (n == null ? "–" : formatNumberIn(lang(), n, { maximumFractionDigits: digits }));

export const minutesSince = (iso: string, now = Date.now()) => Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));

export const today = () => new Date().toISOString().slice(0, 10);

export function centsFromInput(value: string): number {
  const n = Number(value.replace(",", "."));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

export const centsToInput = (c: number | null | undefined) => (c == null ? "" : (c / 100).toFixed(2));
