import { randomBytes } from "node:crypto";
import type { Ctx, DomainEvent } from "../context.js";
import { conflict, notFound } from "../errors.js";
import { getIntegration } from "../integrations/config.js";
import { fillTemplate, queueMessage } from "./messaging.js";

/**
 * Customer marketing: segments (rules on tags, spend, visits, recency, birthday),
 * one-off and automated campaigns (birthday, win-back, welcome, after visit) and
 * review requests with a private feedback page (good ratings are sent on to Google).
 * Only customers with marketing consent (opt-in) receive campaigns.
 */

export interface SegmentRules {
  tags?: string[];
  minSpend?: number;
  maxSpend?: number;
  minVisits?: number;
  lastVisitBeforeDays?: number;
  lastVisitWithinDays?: number;
  birthdayInDays?: number;
  tier?: string;
  locationId?: string;
}

type CustomerRow = { id: string; first_name: string | null; last_name: string | null; email: string | null; phone: string | null; loyalty_points: number; lifetime_spend: number; visit_count: number; birthday: string | null; tags: string[] };

export function segmentCustomers(ctx: Ctx, rules: SegmentRules, opts: { optInOnly?: boolean } = { optInOnly: true }) {
  const where = ["1 = 1"];
  const p: unknown[] = [];
  if (opts.optInOnly) where.push("c.marketing_opt_in = 1");
  if (rules.minSpend != null) (where.push("c.lifetime_spend >= ?"), p.push(rules.minSpend));
  if (rules.maxSpend != null) (where.push("c.lifetime_spend <= ?"), p.push(rules.maxSpend));
  if (rules.minVisits != null) (where.push("c.visit_count >= ?"), p.push(rules.minVisits));
  const lastVisit = "(SELECT MAX(o.closed_at) FROM orders o WHERE o.customer_id = c.id AND o.status = 'paid')";
  if (rules.lastVisitBeforeDays != null) (where.push(`${lastVisit} < ?`), p.push(new Date(Date.now() - rules.lastVisitBeforeDays * 86_400_000).toISOString()));
  if (rules.lastVisitWithinDays != null) (where.push(`${lastVisit} >= ?`), p.push(new Date(Date.now() - rules.lastVisitWithinDays * 86_400_000).toISOString()));
  if (rules.locationId) (where.push("EXISTS (SELECT 1 FROM orders o WHERE o.customer_id = c.id AND o.location_id = ?)"), p.push(rules.locationId));
  if (rules.tags?.length) (where.push(`EXISTS (SELECT 1 FROM json_each(c.tags_json) t WHERE t.value IN (${rules.tags.map(() => "?").join(",")}))`), p.push(...rules.tags));
  let rows = ctx.db.all<CustomerRow>(`SELECT c.* FROM customers c WHERE ${where.join(" AND ")}`, ...p);
  if (rules.birthdayInDays != null) {
    const today = new Date();
    rows = rows.filter((c) => {
      if (!c.birthday) return false;
      const [, m, d] = c.birthday.split("-").map(Number);
      for (let i = 0; i <= rules.birthdayInDays!; i++) {
        const x = new Date(today.getTime() + i * 86_400_000);
        if (x.getMonth() + 1 === m && x.getDate() === d) return true;
      }
      return false;
    });
  }
  return rows;
}

type CampaignRow = { id: string; name: string; channel: "email" | "sms"; segment_id: string | null; subject: string | null; body: string; trigger: string; trigger_days: number | null; status: string; sent_count: number };

function sendTo(ctx: Ctx, c: CampaignRow, customers: CustomerRow[]) {
  const company = ctx.db.getSetting<{ name?: string }>("company", {});
  let n = 0;
  for (const cu of customers) {
    const recipient = c.channel === "email" ? cu.email : cu.phone;
    if (!recipient) continue;
    const vars = { first_name: cu.first_name ?? "", last_name: cu.last_name ?? "", points: cu.loyalty_points, company: company.name ?? "" };
    const footer = c.channel === "email" ? `\n\n—\nSie erhalten diese Nachricht, weil Sie Werbung von ${company.name ?? "uns"} zugestimmt haben. Abmelden: ${ctx.config.publicBaseUrl}/unsubscribe/${cu.id}` : "";
    queueMessage(ctx, { channel: c.channel, recipient, subject: c.subject ? fillTemplate(c.subject, vars) : undefined, body: fillTemplate(c.body, vars) + footer, purpose: "campaign", referenceId: c.id });
    ctx.db.insert("campaign_recipients", { campaign_id: c.id, customer_id: cu.id, sent_at: new Date().toISOString() });
    n++;
  }
  ctx.db.run("UPDATE campaigns SET sent_count = sent_count + ? WHERE id = ?", n, c.id);
  return n;
}

function campaignSegment(ctx: Ctx, c: CampaignRow): SegmentRules {
  return c.segment_id ? (ctx.db.byId<{ rules: SegmentRules }>("customer_segments", c.segment_id)?.rules ?? {}) : {};
}

/** Sends a manual campaign now. */
export function sendCampaign(ctx: Ctx, id: string) {
  const c = ctx.db.byId<CampaignRow>("campaigns", id);
  if (!c) throw notFound("campaign");
  if (c.trigger !== "manual") throw conflict("Automated campaigns run by themselves. Set them to active.");
  if (c.status === "sent") throw conflict("Campaign was already sent");
  ctx.db.update("campaigns", id, { status: "sending" });
  const n = sendTo(ctx, c, segmentCustomers(ctx, campaignSegment(ctx, c)));
  ctx.db.update("campaigns", id, { status: "sent", sent_at: new Date().toISOString() });
  return { sent: n };
}

/** Runs automated campaigns once per day (job). Each customer gets each automation at most once per period. */
export function runAutomatedCampaigns(ctx: Ctx) {
  const active = ctx.db.all<CampaignRow>("SELECT * FROM campaigns WHERE status = 'active' AND trigger != 'manual'");
  const scheduled = ctx.db.all<CampaignRow & { scheduled_at: string }>("SELECT * FROM campaigns WHERE status = 'scheduled' AND trigger = 'manual' AND scheduled_at <= ?", new Date().toISOString());
  let total = 0;
  for (const c of scheduled) total += sendCampaign(ctx, c.id).sent;
  for (const c of active) {
    const base = campaignSegment(ctx, c);
    const days = c.trigger_days ?? 0;
    let rules: SegmentRules = base;
    let cooldownDays = 365;
    if (c.trigger === "birthday") rules = { ...base, birthdayInDays: days };
    if (c.trigger === "win_back") (rules = { ...base, lastVisitBeforeDays: days || 60 }), (cooldownDays = days || 60);
    if (c.trigger === "after_visit") (rules = { ...base, lastVisitWithinDays: 1 }), (cooldownDays = days || 30);
    let customers = segmentCustomers(ctx, rules);
    if (c.trigger === "welcome") customers = customers.filter((cu) => cu.visit_count <= 1);
    const since = new Date(Date.now() - cooldownDays * 86_400_000).toISOString();
    customers = customers.filter((cu) => !ctx.db.get("SELECT 1 FROM campaign_recipients WHERE campaign_id = ? AND customer_id = ? AND sent_at >= ?", c.id, cu.id, since));
    total += sendTo(ctx, c, customers);
  }
  return total;
}

// ---- reviews ----

/** Queues review requests for paid orders a few hours after the visit (job). */
export function requestReviews(ctx: Ctx) {
  const s = getIntegration(ctx.db, "reviews");
  if (!s.enabled) return 0;
  const hours = s.requestAfterHours ?? 3;
  const until = new Date(Date.now() - hours * 3600_000).toISOString();
  const since = new Date(Date.now() - (hours + 24) * 3600_000).toISOString();
  const due = ctx.db.all<{ id: string; location_id: string; customer_id: string; email: string | null; first_name: string | null; location_name: string }>(
    `SELECT o.id, o.location_id, o.customer_id, c.email, c.first_name, l.name AS location_name FROM orders o JOIN customers c ON c.id = o.customer_id JOIN locations l ON l.id = o.location_id
      WHERE o.status = 'paid' AND o.refund_of IS NULL AND o.closed_at < ? AND o.closed_at >= ? AND c.email IS NOT NULL AND c.marketing_opt_in = 1
        AND NOT EXISTS (SELECT 1 FROM reviews r WHERE r.customer_id = o.customer_id AND r.created_at >= ?)`,
    until, since, new Date(Date.now() - 30 * 86_400_000).toISOString(),
  );
  for (const o of due) {
    const token = randomBytes(16).toString("base64url");
    ctx.db.insert("reviews", { location_id: o.location_id, customer_id: o.customer_id, order_id: o.id, token });
    queueMessage(ctx, { channel: "email", recipient: o.email!, subject: `Wie war Ihr Besuch im ${o.location_name}?`, purpose: "review_request", referenceId: o.id, body: `Hallo ${o.first_name ?? ""},\n\nwir freuen uns über Ihre Meinung: ${ctx.config.publicBaseUrl}/review/${token}\n\nDanke!` });
  }
  return due.length;
}

/** Stores a guest's rating. Ratings of 4-5 return the Google review link to share publicly. */
export function submitReview(ctx: Ctx, token: string, rating: number, comment?: string | null) {
  const r = ctx.db.get<{ id: string; status: string; location_id: string }>("SELECT * FROM reviews WHERE token = ?", token);
  if (!r) throw notFound("review");
  if (r.status === "received") throw conflict("Thank you, we already have your rating");
  ctx.db.update("reviews", r.id, { rating, comment: comment ?? null, status: "received", received_at: new Date().toISOString() });
  ctx.events.domain("review.received", { id: r.id, rating, locationId: r.location_id });
  const google = getIntegration(ctx.db, "reviews").googleReviewUrl;
  return { ok: true, shareUrl: rating >= 4 && google ? google : null };
}

/** Welcome/after-visit automations react to paid orders without waiting for the daily job. */
export function registerMarketingListeners(ctx: Ctx) {
  ctx.events.on("domain", (e: DomainEvent) => {
    if (e.type !== "customer.created") return;
    const c = ctx.db.byId<CustomerRow & { marketing_opt_in: boolean }>("customers", String(e.data.id));
    if (!c?.marketing_opt_in) return;
    for (const camp of ctx.db.all<CampaignRow>("SELECT * FROM campaigns WHERE status = 'active' AND trigger = 'welcome'")) sendTo(ctx, camp, [c]);
  });
}
