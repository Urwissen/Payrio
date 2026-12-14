import type { FastifyInstance, FastifyRequest } from "fastify";
import { z } from "zod";
import { requirePermission } from "../auth.js";
import type { Ctx } from "../context.js";
import { notFound } from "../errors.js";
import { requestLang } from "../i18n.js";
import { ensureSignals, importSignalAsEvent, listSignals, productTrends, refreshSignals, setSignalStatus, signalSources } from "../services/market.js";
import { recommendations, setRecommendationState } from "../services/recommendations.js";
import { getPost, listPosts, publishPost, savePost, socialSuggestions } from "../services/social.js";
import { body, param, query, user } from "./util.js";

/** Market signals, recommendations and the social media planner. */
export function registerMarketRoutes(app: FastifyInstance, ctx: Ctx) {
  const { db } = ctx;
  const view = { preHandler: requirePermission("reports.view") };
  const marketing = { preHandler: requirePermission("marketing.manage") };

  const locationOf = (req: FastifyRequest) => {
    const id = query(req).location_id || req.user?.loc || db.get<{ id: string }>("SELECT id FROM locations WHERE active = 1 ORDER BY kind = 'retail', name LIMIT 1")?.id;
    if (!id) throw notFound("location");
    return id;
  };

  // ---------------------------------------------------------------- signals
  app.get("/api/market/signals", view, async (req) => {
    const loc = locationOf(req);
    await ensureSignals(ctx, loc);
    const kinds = query(req).kind?.split(",");
    return { sources: signalSources(ctx), signals: listSignals(ctx, loc, { kinds: kinds as never, includeIgnored: true }), product_trends: productTrends(ctx, loc) };
  });
  app.post("/api/market/refresh", marketing, async (req) => refreshSignals(ctx, locationOf(req)));
  app.put("/api/market/signals/:id", view, async (req) => {
    const b = body(z.object({ status: z.enum(["active", "ignored"]).optional(), impact_percent: z.number().min(0).max(100).nullish() }), req.body);
    return setSignalStatus(ctx, param(req, "id"), b);
  });
  app.post("/api/market/signals/:id/event", view, async (req) => importSignalAsEvent(ctx, param(req, "id"), user(req).sub));

  // ---------------------------------------------------------------- recommendations
  app.get("/api/market/recommendations", view, async (req) => {
    const loc = locationOf(req);
    await ensureSignals(ctx, loc);
    const lang = requestLang(ctx, req);
    const ready = (await socialSuggestions(ctx, loc, { lang })).filter((s) => !s.planned).length;
    return recommendations(ctx, loc, { lang, socialReady: ready });
  });
  app.put("/api/market/recommendations/state", view, async (req) => {
    const b = body(z.object({ key: z.string().min(1), status: z.enum(["done", "dismissed"]).nullable() }), req.body);
    return setRecommendationState(ctx, locationOf(req), b.key, b.status, user(req).sub);
  });

  // ---------------------------------------------------------------- social media
  app.get("/api/social/suggestions", view, async (req) => {
    const loc = locationOf(req);
    await ensureSignals(ctx, loc);
    return { publishing: signalSources(ctx).publishing, suggestions: await socialSuggestions(ctx, loc, { lang: requestLang(ctx, req) }) };
  });
  app.get("/api/social/posts", view, async (req) => listPosts(ctx, locationOf(req), { from: query(req).from }));
  const postSchema = z.object({
    suggestion_key: z.string().nullish(),
    scheduled_at: z.string().nullish(),
    channels: z.array(z.enum(["instagram", "facebook", "tiktok", "google"])).min(1).optional(),
    format: z.enum(["post", "reel", "story", "carousel"]).optional(),
    topic: z.string().optional(),
    caption: z.string().min(1).max(2200),
    hashtags: z.array(z.string()).max(30).optional(),
    image_idea: z.string().nullish(),
    image_url: z.string().url().nullish(),
    reason: z.string().nullish(),
    product_id: z.string().nullish(),
    status: z.enum(["draft", "scheduled", "cancelled"]).optional(),
  });
  app.post("/api/social/posts", marketing, async (req) => {
    const b = body(postSchema, req.body);
    return savePost(ctx, { ...b, location_id: locationOf(req), status: b.status ?? (b.scheduled_at ? "scheduled" : "draft") } as never, undefined, user(req).sub);
  });
  app.put("/api/social/posts/:id", marketing, async (req) => {
    const b = body(postSchema.partial(), req.body);
    const old = getPost(ctx, param(req, "id"));
    return savePost(ctx, { ...b, location_id: old.location_id, ...(b.scheduled_at && !b.status && old.status === "draft" ? { status: "scheduled" } : {}) } as never, old.id);
  });
  app.delete("/api/social/posts/:id", marketing, async (req, reply) => {
    savePost(ctx, { location_id: getPost(ctx, param(req, "id")).location_id, status: "cancelled" } as never, param(req, "id"));
    reply.code(204);
  });
  app.post("/api/social/posts/:id/publish", marketing, async (req) => publishPost(ctx, param(req, "id")));
}
