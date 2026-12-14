import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { isLang, LANGUAGES, profileFor } from "@payrio/core";
import type { Ctx } from "../context.js";
import { signToken, verifySecret } from "../auth.js";
import { HttpError } from "../errors.js";
import { body } from "./util.js";

interface EmployeeAuthRow {
  id: string;
  first_name: string;
  last_name: string | null;
  role_id: string;
  pin_hash: string | null;
  password_hash: string | null;
  location_ids: string[];
  active: boolean;
  role_name: string;
  role_profile: string | null;
  language: string | null;
  permissions: string[];
}

const EMP_SQL = "SELECT e.*, r.name AS role_name, r.profile AS role_profile, r.permissions_json FROM employees e JOIN roles r ON r.id = e.role_id WHERE e.active = 1";

function session(ctx: Ctx, e: EmployeeAuthRow, locationId?: string, registerId?: string) {
  const token = signToken({ sub: e.id, role: e.role_id, perms: e.permissions, loc: locationId, reg: registerId }, ctx.config.jwtSecret);
  return {
    token,
    employee: {
      id: e.id, first_name: e.first_name, last_name: e.last_name, role: e.role_name, permissions: e.permissions, location_ids: e.location_ids,
      // workspace (home screen and navigation) and UI language (null = merchant default)
      profile: profileFor({ id: e.role_id, profile: e.role_profile }, e.permissions),
      language: isLang(e.language) ? e.language : null,
    },
  };
}

export function registerAuthRoutes(app: FastifyInstance, ctx: Ctx) {
  /** Back office login with e-mail and password. */
  app.post("/api/auth/login", { config: { public: true } }, async (req) => {
    const b = body(z.object({ email: z.string(), password: z.string() }), req.body);
    const e = ctx.db.get<EmployeeAuthRow>(`${EMP_SQL} AND lower(e.email) = lower(?)`, b.email);
    if (!e || !verifySecret(b.password, e.password_hash)) throw new HttpError(401, "Invalid e-mail or password");
    return session(ctx, e);
  });

  /** POS login with a PIN on a register. */
  app.post("/api/auth/pin", { config: { public: true } }, async (req) => {
    const b = body(z.object({ pin: z.string().regex(/^\d{4,8}$/), registerId: z.string().optional(), locationId: z.string().optional() }), req.body);
    const register = b.registerId ? ctx.db.byId<{ location_id: string; active: boolean }>("registers", b.registerId) : undefined;
    if (b.registerId && (!register || !register.active)) throw new HttpError(404, "Register not found");
    const locationId = register?.location_id ?? b.locationId;
    const candidates = ctx.db.all<EmployeeAuthRow>(`${EMP_SQL} AND e.pin_hash IS NOT NULL`);
    const e = candidates.find((c) => verifySecret(b.pin, c.pin_hash));
    if (!e) throw new HttpError(401, "Invalid PIN");
    if (locationId && e.location_ids.length && !e.location_ids.includes(locationId)) throw new HttpError(403, "Employee is not assigned to this location");
    return session(ctx, e, locationId, b.registerId);
  });

  app.get("/api/auth/me", async (req) => {
    const e = ctx.db.get<EmployeeAuthRow>(`${EMP_SQL} AND e.id = ?`, req.user!.sub);
    if (!e) throw new HttpError(401, "Employee no longer active");
    return { ...session(ctx, e, req.user!.loc, req.user!.reg).employee, location_id: req.user!.loc, register_id: req.user!.reg };
  });

  /** Own preferences: UI language (null = merchant default). */
  app.patch("/api/auth/me", async (req) => {
    const b = body(z.object({ language: z.enum(LANGUAGES).nullable() }), req.body);
    ctx.db.update("employees", req.user!.sub, { language: b.language });
    return { language: b.language };
  });
}
