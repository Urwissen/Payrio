import { isLang, Lang, languageForCountry, pickLang } from "@payrio/core";
import type { FastifyRequest } from "fastify";
import type { Ctx } from "./context.js";
import { getIntegration } from "./integrations/config.js";

/** The merchant's default language (Settings → Country & currency). */
export function defaultLang(ctx: Ctx): Lang {
  const l = getIntegration(ctx.db, "locale");
  return isLang(l.language) ? l.language : languageForCountry(l.country);
}

/**
 * Language of documents for a location (receipts, kitchen tickets, guest messages):
 * the location's own language if set, otherwise the merchant default.
 */
export function documentLang(ctx: Ctx, locationId?: string | null): Lang {
  if (locationId) {
    const loc = ctx.db.get<{ language: string | null }>("SELECT language FROM locations WHERE id = ?", locationId);
    if (isLang(loc?.language)) return loc.language;
  }
  return defaultLang(ctx);
}

/** Language of an employee (own setting, otherwise the merchant default). */
export function employeeLang(ctx: Ctx, employeeId?: string | null): Lang {
  if (employeeId) {
    const e = ctx.db.get<{ language: string | null }>("SELECT language FROM employees WHERE id = ?", employeeId);
    if (isLang(e?.language)) return e.language;
  }
  return defaultLang(ctx);
}

/** Language for a request: ?lang=, then the signed-in employee, then Accept-Language, then the default. */
export function requestLang(ctx: Ctx, req: FastifyRequest): Lang {
  const q = (req.query as Record<string, unknown> | undefined)?.lang;
  if (isLang(q)) return q;
  if (req.user?.sub) {
    const e = ctx.db.get<{ language: string | null }>("SELECT language FROM employees WHERE id = ?", req.user.sub);
    if (isLang(e?.language)) return e.language;
  }
  return pickLang([req.headers["accept-language"] as string | undefined], defaultLang(ctx));
}
