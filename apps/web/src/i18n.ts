/**
 * i18n: UI strings are written in English in the code and translated with t().
 * Supported: German (de), English (en, the source) and Georgian (ka).
 *
 * The language is chosen in this order:
 *  1. the signed-in employee's own setting (stored on the server, follows them to every device),
 *  2. the language picked on this device,
 *  3. the merchant default from the server (Germany → de, Georgia → ka),
 *  4. the browser language.
 * Missing keys fall back to English, so a forgotten entry never breaks the UI.
 */
import { isLang, Lang, LANGUAGES, LOCALE_TAGS, pickLang } from "@payrio/core";
import { DE } from "./i18n.de";
import { KA } from "./i18n.ka";

export type { Lang };
export { LANGUAGES };

const DICTS: Record<Lang, Record<string, string> | null> = { de: DE, en: null, ka: KA };
const DEVICE_KEY = "payrio.lang";

function readJson<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") as T | null;
  } catch {
    return null;
  }
}

/** The language of this device (no employee signed in). */
export function deviceLang(): Lang {
  const stored = localStorage.getItem(DEVICE_KEY);
  if (isLang(stored)) return stored;
  const serverDefault = readJson<{ language?: string }>("payrio.locale")?.language;
  return pickLang([serverDefault, ...(navigator.languages ?? [navigator.language])], "de");
}

function initial(): Lang {
  // a signed-in employee with an own language keeps it across reloads
  const cached = localStorage.getItem("payrio.token") ? readJson<{ language?: string | null }>("payrio.employee") : null;
  return isLang(cached?.language) ? cached.language : deviceLang();
}

let current: Lang = initial();
const listeners = new Set<(l: Lang) => void>();

export const lang = (): Lang => current;
/** BCP 47 locale for Intl (numbers, dates, money). */
export const locale = (): string => LOCALE_TAGS[current];

/**
 * Switches the language without a reload; the app re-renders.
 * `remember` stores it as the device language (used when nobody is signed in).
 */
export function setLang(l: Lang, opts: { remember?: boolean } = { remember: true }) {
  if (opts.remember) localStorage.setItem(DEVICE_KEY, l);
  if (l === current) return;
  current = l;
  document.documentElement.lang = l;
  listeners.forEach((fn) => fn(l));
}

export function onLangChange(fn: (l: Lang) => void) {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** Translates a string; `{name}` placeholders are replaced from vars. */
export function t(text: string, vars?: Record<string, string | number>): string {
  let out = DICTS[current]?.[text] ?? text;
  if (vars) for (const [k, v] of Object.entries(vars)) out = out.replaceAll(`{${k}}`, String(v));
  return out;
}

/**
 * Translates an error message from the server. Messages are English source strings;
 * "<thing> not found" and "Missing permission: …" are translated by pattern.
 */
export function tError(message: string): string {
  const dict = DICTS[current];
  if (!dict || dict[message]) return t(message);
  const notFound = /^(.+) not found$/.exec(message);
  if (notFound) return t("{what} not found", { what: t(notFound[1]) });
  const missing = /^Missing permission: (.+)$/.exec(message);
  if (missing) return t("Missing permission: {perm}", { perm: missing[1].split(/, | or /).map((p) => t(p)).join(" / ") });
  return message;
}

/** The dictionaries, for the coverage test. */
export const DICTIONARIES = DICTS;
