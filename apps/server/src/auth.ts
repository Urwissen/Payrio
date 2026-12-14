import { createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { hasAnyPermission, hasPermission, Permission } from "@payrio/core";
import type { Db } from "./db/index.js";
import { HttpError } from "./errors.js";

/** scrypt password/PIN hash in the form "scrypt$<salt>$<hash>". */
export function hashSecret(secret: string): string {
  const salt = randomBytes(16).toString("base64url");
  const hash = scryptSync(secret, salt, 32).toString("base64url");
  return `scrypt$${salt}$${hash}`;
}

export function verifySecret(secret: string, stored: string | null | undefined): boolean {
  if (!stored) return false;
  const [algo, salt, hash] = stored.split("$");
  if (algo !== "scrypt" || !salt || !hash) return false;
  const actual = scryptSync(secret, salt, 32);
  const expected = Buffer.from(hash, "base64url");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export interface TokenClaims {
  sub: string; // employee id
  role: string;
  perms: string[];
  loc?: string; // active location
  reg?: string; // register id
  exp: number; // unix seconds
}

/** Compact HS256 JWT. */
export function signToken(claims: Omit<TokenClaims, "exp">, secret: string, ttlSeconds = 60 * 60 * 12): string {
  const header = b64(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = b64(JSON.stringify({ ...claims, exp: Math.floor(Date.now() / 1000) + ttlSeconds }));
  const sig = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${sig}`;
}

export function verifyToken(token: string, secret: string): TokenClaims | null {
  const [header, payload, sig] = token.split(".");
  if (!header || !payload || !sig) return null;
  const expected = createHmac("sha256", secret).update(`${header}.${payload}`).digest();
  const given = Buffer.from(sig, "base64url");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as TokenClaims;
  if (claims.exp < Date.now() / 1000) return null;
  return claims;
}

const b64 = (s: string) => Buffer.from(s).toString("base64url");

declare module "fastify" {
  interface FastifyRequest {
    user?: TokenClaims;
  }
}

export function authenticate(secret: string) {
  return async (req: FastifyRequest) => {
    const header = req.headers.authorization;
    const token = header?.startsWith("Bearer ") ? header.slice(7) : (req.query as Record<string, string> | undefined)?.token;
    if (!token) throw new HttpError(401, "Authentication required");
    const claims = verifyToken(token, secret);
    if (!claims) throw new HttpError(401, "Invalid or expired token");
    req.user = claims;
  };
}

/** Route guard: `preHandler: requirePermission("catalog.manage")` */
export function requirePermission(...perms: Permission[]) {
  return async (req: FastifyRequest, _reply: FastifyReply) => {
    if (!req.user) throw new HttpError(401, "Authentication required");
    const missing = perms.filter((p) => !hasPermission(req.user!.perms, p));
    if (missing.length) throw new HttpError(403, `Missing permission: ${missing.join(", ")}`);
  };
}

/** Route guard that passes with any one of the permissions. */
export function requireAnyPermission(...perms: Permission[]) {
  return async (req: FastifyRequest, _reply: FastifyReply) => {
    if (!req.user) throw new HttpError(401, "Authentication required");
    if (!hasAnyPermission(req.user.perms, perms)) throw new HttpError(403, `Missing permission: ${perms.join(" or ")}`);
  };
}

/**
 * Manager override: actions like voids or large discounts can be approved on the spot
 * by a manager entering their PIN. Returns the approving employee id.
 */
export function checkOverride(db: Db, granted: string[], perm: Permission, managerPin?: string): string | null {
  if (hasPermission(granted, perm)) return null;
  if (!managerPin) throw new HttpError(403, `Manager approval required (${perm})`);
  const candidates = db.all<{ id: string; pin_hash: string; permissions: string[] }>(
    "SELECT e.id, e.pin_hash, r.permissions_json FROM employees e JOIN roles r ON r.id = e.role_id WHERE e.active = 1 AND e.pin_hash IS NOT NULL",
  );
  const approver = candidates.find((c) => verifySecret(managerPin, c.pin_hash) && c.permissions.includes(perm));
  if (!approver) throw new HttpError(403, "Manager PIN invalid or lacks permission");
  return approver.id;
}
