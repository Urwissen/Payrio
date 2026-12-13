/**
 * Minimal i18n: UI strings are written in English in the code and translated with t().
 * German is the default language for the German market; English is the fallback.
 */
import { DE } from "./i18n.de";

export type Lang = "de" | "en";

export function lang(): Lang {
  return (localStorage.getItem("payrio.lang") as Lang) ?? "de";
}

export function setLang(l: Lang) {
  localStorage.setItem("payrio.lang", l);
  location.reload();
}

/** Translates a string; `{name}` placeholders are replaced from vars. */
export function t(text: string, vars?: Record<string, string | number>): string {
  let out = lang() === "de" ? (DE[text] ?? text) : text;
  if (vars) for (const [k, v] of Object.entries(vars)) out = out.replaceAll(`{${k}}`, String(v));
  return out;
}
