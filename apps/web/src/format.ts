import { formatEUR } from "@payrio/core";
import { lang } from "./i18n";

export const money = (cents: number | null | undefined) => formatEUR(cents ?? 0, lang() === "de" ? "de-DE" : "en-IE");

export const dateTime = (iso: string | null | undefined) =>
  iso ? new Date(iso).toLocaleString(lang() === "de" ? "de-DE" : "en-GB", { dateStyle: "short", timeStyle: "short" }) : "";

export const date = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleDateString(lang() === "de" ? "de-DE" : "en-GB") : "");

export const time = (iso: string | null | undefined) => (iso ? new Date(iso).toLocaleTimeString(lang() === "de" ? "de-DE" : "en-GB", { hour: "2-digit", minute: "2-digit" }) : "");

export const minutesSince = (iso: string, now = Date.now()) => Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));

export const today = () => new Date().toISOString().slice(0, 10);

export function centsFromInput(value: string): number {
  const n = Number(value.replace(",", "."));
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

export const centsToInput = (c: number | null | undefined) => (c == null ? "" : (c / 100).toFixed(2));
