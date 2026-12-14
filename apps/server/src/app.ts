import Fastify, { FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import websocket from "@fastify/websocket";
import fastifyStatic from "@fastify/static";
import { existsSync } from "node:fs";
import type { Ctx, RealtimeEvent } from "./context.js";
import { authenticate, verifyToken } from "./auth.js";
import { HttpError } from "./errors.js";
import { registerAuthRoutes } from "./routes/auth.js";
import { registerResources } from "./routes/resources.js";
import { registerPosRoutes } from "./routes/pos.js";
import { registerBackofficeRoutes } from "./routes/backoffice.js";
import { registerPublicRoutes } from "./routes/public.js";
import { registerIntegrationRoutes } from "./routes/integrations.js";
import { registerStorefrontRoutes } from "./routes/storefront.js";
import { registerWebhookRoutes } from "./routes/webhooks.js";
import { registerPlanningRoutes } from "./routes/planning.js";
import { registerMarketRoutes } from "./routes/market.js";
import { registerBusinessRoutes } from "./routes/business.js";
import { registerOperationsRoutes } from "./routes/operations.js";
import { registerChannelRoutes } from "./routes/channels.js";
import { registerControlRoutes } from "./routes/control.js";
import { registerTrainingRoutes } from "./routes/training.js";
import { registerListeners } from "./listeners.js";

declare module "fastify" {
  interface FastifyContextConfig {
    public?: boolean;
  }
}

export async function buildApp(ctx: Ctx, opts: { logger?: boolean } = {}): Promise<FastifyInstance> {
  const app = Fastify({ logger: opts.logger ?? false, bodyLimit: 10 * 1024 * 1024 });
  await app.register(cors, { origin: true });
  await app.register(websocket);

  // Keep the raw JSON body: webhook signatures are computed over the exact bytes
  app.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
    (req as { rawBody?: string }).rawBody = body as string;
    if (!body) return done(null, {});
    try {
      done(null, JSON.parse(body as string));
    } catch (e) {
      (e as { statusCode?: number }).statusCode = 400;
      done(e as Error, undefined);
    }
  });
  // Form posts (Twilio voice/SMS webhooks, inbound e-mail): parsed to an object, raw body kept for signatures
  app.addContentTypeParser("application/x-www-form-urlencoded", { parseAs: "string" }, (req, body, done) => {
    (req as { rawBody?: string }).rawBody = body as string;
    done(null, Object.fromEntries(new URLSearchParams(body as string)));
  });
  registerListeners(ctx);

  app.setErrorHandler((err: Error & { statusCode?: number; details?: unknown; validation?: unknown }, _req, reply) => {
    const status = err instanceof HttpError ? err.statusCode : (err.statusCode ?? 500);
    if (status >= 500) {
      app.log.error(err);
      if (process.env.PAYRIO_DEBUG) console.error(err);
    }
    const sqliteConstraint = /UNIQUE constraint failed: (\w+)\.(\w+)/.exec(err.message);
    if (sqliteConstraint) return reply.code(409).send({ error: `${sqliteConstraint[2]} already exists` });
    reply.code(status).send({ error: status >= 500 && !(err instanceof HttpError) ? "Internal server error" : err.message, details: (err as HttpError).details });
  });

  // Authentication for everything under /api except routes marked public
  const auth = authenticate(ctx.config.jwtSecret);
  app.addHook("preHandler", async (req) => {
    if (!req.url.startsWith("/api/") || req.routeOptions.config?.public || req.url.startsWith("/api/health")) return;
    await auth(req);
  });

  // Idempotency for offline replays: the same Idempotency-Key returns the stored response
  app.addHook("preHandler", async (req, reply) => {
    const key = req.headers["idempotency-key"];
    if (typeof key !== "string" || req.method === "GET") return;
    const hit = ctx.db.get<{ status_code: number; response: unknown }>("SELECT status_code, response_json FROM idempotency_keys WHERE key = ?", key);
    if (hit) return reply.code(hit.status_code).header("idempotent-replay", "true").send(hit.response);
  });
  app.addHook("onSend", async (req, reply, payload) => {
    const key = req.headers["idempotency-key"];
    if (typeof key === "string" && req.method !== "GET" && reply.statusCode < 300 && !reply.getHeader("idempotent-replay") && typeof payload === "string") {
      ctx.db.run("INSERT OR IGNORE INTO idempotency_keys (key, status_code, response_json) VALUES (?, ?, ?)", key, reply.statusCode, payload || "null");
    }
    return payload;
  });

  app.get("/api/health", async () => ({ ok: true, time: new Date().toISOString() }));

  registerAuthRoutes(app, ctx);
  registerResources(app, ctx);
  registerPosRoutes(app, ctx);
  registerBackofficeRoutes(app, ctx);
  registerPublicRoutes(app, ctx);
  registerIntegrationRoutes(app, ctx);
  registerStorefrontRoutes(app, ctx);
  registerWebhookRoutes(app, ctx);
  registerPlanningRoutes(app, ctx);
  registerMarketRoutes(app, ctx);
  registerBusinessRoutes(app, ctx);
  registerOperationsRoutes(app, ctx);
  registerChannelRoutes(app, ctx);
  registerControlRoutes(app, ctx);
  registerTrainingRoutes(app, ctx);

  // Realtime updates for POS, kitchen displays and floor plans
  app.get("/ws", { websocket: true, config: { public: true } }, (socket, req) => {
    const token = (req.query as Record<string, string>).token;
    const claims = token ? verifyToken(token, ctx.config.jwtSecret) : null;
    if (!claims) {
      socket.close(4401, "unauthorized");
      return;
    }
    const listener = (e: RealtimeEvent) => {
      if ("locationId" in e && claims.loc && e.locationId !== claims.loc) return;
      socket.send(JSON.stringify(e));
    };
    ctx.events.on("event", listener);
    socket.on("close", () => ctx.events.off("event", listener));
  });

  if (ctx.config.webDist && existsSync(ctx.config.webDist)) {
    await app.register(fastifyStatic, { root: ctx.config.webDist, wildcard: false });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/")) return reply.code(404).send({ error: "Not found" });
      return reply.sendFile("index.html");
    });
  }
  return app;
}
