import type { FastifyRequest } from "fastify";
import { ZodType } from "zod";
import { badRequest, HttpError } from "../errors.js";

export function body<T>(schema: ZodType<T>, data: unknown): T {
  const r = schema.safeParse(data ?? {});
  if (!r.success) throw badRequest("Validation failed", r.error.issues);
  return r.data;
}

export const param = (req: FastifyRequest, name: string) => (req.params as Record<string, string>)[name];
export const query = (req: FastifyRequest) => req.query as Record<string, string | undefined>;

/** Date range from ?from=YYYY-MM-DD&to=YYYY-MM-DD (to is inclusive), defaults to today. */
export function range(req: FastifyRequest) {
  const q = query(req);
  const today = new Date().toISOString().slice(0, 10);
  const from = q.from ?? today;
  const toDay = q.to ?? from;
  const to = new Date(new Date(`${toDay}T00:00:00Z`).getTime() + 86_400_000).toISOString();
  return { from: new Date(`${from}T00:00:00Z`).toISOString(), to, locationId: q.location_id };
}

export function user(req: FastifyRequest) {
  if (!req.user) throw new HttpError(401, "Authentication required");
  return req.user;
}
