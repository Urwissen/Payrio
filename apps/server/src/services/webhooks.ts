import { createHmac, createHash, randomBytes } from "node:crypto";
import type { Ctx, DomainEvent } from "../context.js";
import { logIntegration } from "../integrations/config.js";

/**
 * Outgoing webhooks: every domain event is queued for the endpoints that subscribed to it
 * and delivered by the job runner with retries (1m, 5m, 30m, 2h, 12h).
 * Each request carries `Payrio-Signature: t=<unix>,v1=<hex HMAC-SHA256 of "t.body">`.
 */

const BACKOFF_MINUTES = [1, 5, 30, 120, 720];

export function registerWebhookListener(ctx: Ctx) {
  ctx.events.on("domain", (e: DomainEvent) => {
    const endpoints = ctx.db.all<{ id: string; events: string[] }>("SELECT id, events_json FROM webhook_endpoints WHERE active = 1");
    for (const ep of endpoints) {
      if (!ep.events.includes("*") && !ep.events.includes(e.type) && !ep.events.includes(`${e.type.split(".")[0]}.*`)) continue;
      ctx.db.insert("webhook_deliveries", { endpoint_id: ep.id, event: e.type, payload: e });
    }
  });
}

export function signWebhook(secret: string, body: string, t = Math.floor(Date.now() / 1000)) {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${body}`).digest("hex")}`;
}

export async function deliverWebhooks(ctx: Ctx, limit = 50) {
  const due = ctx.db.all<{ id: string; endpoint_id: string; event: string; payload: unknown; attempts: number; url: string; secret: string }>(
    `SELECT d.*, e.url, e.secret FROM webhook_deliveries d JOIN webhook_endpoints e ON e.id = d.endpoint_id
      WHERE d.status = 'pending' AND d.next_attempt_at <= ? ORDER BY d.created_at LIMIT ?`,
    new Date().toISOString(),
    limit,
  );
  for (const d of due) {
    const body = JSON.stringify(d.payload);
    let status: number | undefined;
    let error: string | null = null;
    try {
      const res = await fetch(d.url, {
        method: "POST",
        headers: { "content-type": "application/json", "user-agent": "Payrio-Webhooks/1.0", "payrio-event": d.event, "payrio-delivery": d.id, "payrio-signature": signWebhook(d.secret, body) },
        body,
        signal: AbortSignal.timeout(10_000),
      });
      status = res.status;
      if (!res.ok) error = `HTTP ${res.status}`;
    } catch (e) {
      error = String((e as Error).message);
    }
    const attempts = d.attempts + 1;
    if (!error) ctx.db.update("webhook_deliveries", d.id, { status: "delivered", attempts, response_status: status, error: null });
    else {
      const failed = attempts > BACKOFF_MINUTES.length;
      const next = new Date(Date.now() + (BACKOFF_MINUTES[attempts - 1] ?? 0) * 60_000).toISOString();
      ctx.db.update("webhook_deliveries", d.id, { status: failed ? "failed" : "pending", attempts, response_status: status ?? null, error, next_attempt_at: next });
      if (failed) logIntegration(ctx.db, "webhooks", "out", d.event, "error", `${d.url}: ${error}`);
    }
  }
  return due.length;
}

// ---- API keys for the public REST / Storefront API ----

export const hashKey = (key: string) => createHash("sha256").update(key).digest("hex");

/** Creates an API key; the plain key is returned once and only its hash is stored. */
export function createApiKey(ctx: Ctx, data: { name: string; permissions: string[]; locationId?: string | null }) {
  const key = `pk_${randomBytes(24).toString("base64url")}`;
  const row = ctx.db.insert<{ id: string }>("api_keys", { name: data.name, prefix: key.slice(0, 10), key_hash: hashKey(key), permissions: data.permissions, location_id: data.locationId ?? null });
  return { ...row, key };
}

export function verifyApiKey(ctx: Ctx, key: string | undefined) {
  if (!key) return null;
  const row = ctx.db.get<{ id: string; name: string; permissions: string[]; location_id: string | null; active: boolean }>("SELECT * FROM api_keys WHERE key_hash = ?", hashKey(key));
  if (!row || !row.active) return null;
  ctx.db.run("UPDATE api_keys SET last_used_at = ? WHERE id = ?", new Date().toISOString(), row.id);
  return row;
}
