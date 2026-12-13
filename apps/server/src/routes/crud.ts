import type { FastifyInstance } from "fastify";
import { z, ZodType } from "zod";
import type { Permission } from "@payrio/core";
import { requirePermission } from "../auth.js";
import type { Ctx } from "../context.js";
import { quoteIdent, Row } from "../db/index.js";
import { badRequest, notFound } from "../errors.js";
import { audit } from "../services/audit.js";

export interface CrudResource {
  /** URL segment, e.g. "suppliers" */
  path: string;
  table: string;
  schema: ZodType<Row>;
  /** Permission needed for write operations (reads only need authentication unless readPermission is set) */
  permission: Permission;
  readPermission?: Permission;
  /** Columns usable as ?column=value filters */
  filters?: string[];
  /** Columns searched by ?q= */
  search?: string[];
  orderBy?: string;
  /** Soft delete by setting active = 0 instead of deleting */
  softDelete?: boolean;
  beforeWrite?: (ctx: Ctx, data: Row, existing?: Row) => Row;
  afterRead?: (ctx: Ctx, row: Row) => Row;
  onChange?: (ctx: Ctx) => void;
}

const parse = <T>(schema: ZodType<T>, data: unknown): T => {
  const r = schema.safeParse(data);
  if (!r.success) throw badRequest("Validation failed", r.error.issues);
  return r.data;
};

/** Registers list/get/create/update/delete routes for a simple resource. */
export function registerCrud(app: FastifyInstance, ctx: Ctx, res: CrudResource) {
  const { db } = ctx;
  const t = quoteIdent(res.table);
  const read = res.readPermission ? { preHandler: requirePermission(res.readPermission) } : {};
  const write = { preHandler: requirePermission(res.permission) };
  const out = (row: Row) => (res.afterRead ? res.afterRead(ctx, row) : row);

  app.get(`/api/${res.path}`, read, async (req) => {
    const q = req.query as Record<string, string>;
    const where: string[] = [];
    const params: unknown[] = [];
    for (const f of res.filters ?? []) {
      if (q[f] !== undefined) {
        where.push(`${quoteIdent(f)} = ?`);
        params.push(q[f] === "true" ? 1 : q[f] === "false" ? 0 : q[f]);
      }
    }
    if (q.q && res.search?.length) {
      where.push(`(${res.search.map((c) => `${quoteIdent(c)} LIKE ?`).join(" OR ")})`);
      res.search.forEach(() => params.push(`%${q.q}%`));
    }
    if (res.softDelete && q.include_inactive !== "true") where.push("active = 1");
    const limit = Math.min(Number(q.limit ?? 500), 5000);
    const offset = Number(q.offset ?? 0);
    const rows = db.all(
      `SELECT * FROM ${t} ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY ${res.orderBy ?? "rowid"} LIMIT ? OFFSET ?`,
      ...params,
      limit,
      offset,
    );
    return rows.map(out);
  });

  app.get(`/api/${res.path}/:id`, read, async (req) => {
    const row = db.byId(res.table, (req.params as { id: string }).id);
    if (!row) throw notFound(res.path);
    return out(row);
  });

  app.post(`/api/${res.path}`, write, async (req, reply) => {
    let data = parse(res.schema, req.body);
    if (res.beforeWrite) data = res.beforeWrite(ctx, data);
    const row = db.insert(res.table, data);
    audit(ctx, req.user?.sub, "create", res.table, row.id as string);
    res.onChange?.(ctx);
    reply.code(201);
    return out(row);
  });

  const update = async (req: { params: unknown; body: unknown; user?: { sub: string } }) => {
    const id = (req.params as { id: string }).id;
    const existing = db.byId(res.table, id);
    if (!existing) throw notFound(res.path);
    let data = parse((res.schema as unknown as z.ZodObject).partial() as unknown as ZodType<Row>, req.body);
    if (res.beforeWrite) data = res.beforeWrite(ctx, data, existing);
    const row = db.update(res.table, id, data)!;
    audit(ctx, req.user?.sub, "update", res.table, id);
    res.onChange?.(ctx);
    return out(row);
  };
  app.put(`/api/${res.path}/:id`, write, update);
  app.patch(`/api/${res.path}/:id`, write, update);

  app.delete(`/api/${res.path}/:id`, write, async (req, reply) => {
    const id = (req.params as { id: string }).id;
    if (!db.byId(res.table, id)) throw notFound(res.path);
    if (res.softDelete) db.run(`UPDATE ${t} SET active = 0 WHERE id = ?`, id);
    else {
      try {
        db.run(`DELETE FROM ${t} WHERE id = ?`, id);
      } catch (e) {
        if (String(e).includes("FOREIGN KEY")) throw badRequest(`${res.path} is still in use and cannot be deleted`);
        throw e;
      }
    }
    audit(ctx, req.user?.sub, "delete", res.table, id);
    res.onChange?.(ctx);
    reply.code(204);
  });
}
