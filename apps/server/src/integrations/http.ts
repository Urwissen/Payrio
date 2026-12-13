import { createHmac, timingSafeEqual } from "node:crypto";

/** Error from a third-party API call, with the HTTP status and response body for the log. */
export class IntegrationError extends Error {
  constructor(
    message: string,
    public status?: number,
    public body?: unknown,
  ) {
    super(message);
  }
}

export interface HttpOptions {
  method?: string;
  headers?: Record<string, string>;
  /** JSON body */
  json?: unknown;
  /** application/x-www-form-urlencoded body */
  form?: Record<string, string | number | boolean | undefined>;
  /** raw body (e.g. SOAP XML) */
  body?: string;
  timeoutMs?: number;
}

/**
 * Small fetch wrapper for integrations: JSON/form/raw bodies, timeout, and an
 * IntegrationError with status and body on non-2xx responses.
 */
export async function http<T = unknown>(url: string, opts: HttpOptions = {}): Promise<{ status: number; data: T; text: string; headers: Headers }> {
  const headers: Record<string, string> = { accept: "application/json", ...opts.headers };
  let body: string | undefined = opts.body;
  if (opts.json !== undefined) {
    body = JSON.stringify(opts.json);
    headers["content-type"] ??= "application/json";
  } else if (opts.form) {
    body = new URLSearchParams(Object.entries(opts.form).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)] as [string, string])).toString();
    headers["content-type"] ??= "application/x-www-form-urlencoded";
  }
  const res = await fetch(url, { method: opts.method ?? (body ? "POST" : "GET"), headers, body, signal: AbortSignal.timeout(opts.timeoutMs ?? 20_000) });
  const text = await res.text();
  let data: unknown = text;
  if (text && (res.headers.get("content-type") ?? "").includes("json")) {
    try {
      data = JSON.parse(text);
    } catch {
      /* keep text */
    }
  }
  if (!res.ok) throw new IntegrationError(`${opts.method ?? "GET"} ${new URL(url).host}${new URL(url).pathname} failed with HTTP ${res.status}`, res.status, data);
  return { status: res.status, data: data as T, text, headers: res.headers };
}

export const hmacHex = (secret: string, payload: string | Buffer, algo = "sha256") => createHmac(algo, secret).update(payload).digest("hex");
export const hmacBase64 = (secret: string, payload: string | Buffer, algo = "sha256") => createHmac(algo, secret).update(payload).digest("base64");

/** Constant time string comparison. */
export function safeEqual(a: string | undefined | null, b: string | undefined | null): boolean {
  if (!a || !b) return false;
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Header value as a single string. */
export const header = (headers: Record<string, string | string[] | undefined>, name: string) => {
  const v = headers[name.toLowerCase()];
  return Array.isArray(v) ? v[0] : v;
};

/** Caches OAuth2 client-credentials tokens until shortly before they expire. */
export class TokenCache {
  private token?: string;
  private expires = 0;
  constructor(private fetchToken: () => Promise<{ token: string; expiresIn: number }>) {}
  async get(): Promise<string> {
    if (this.token && Date.now() < this.expires - 60_000) return this.token;
    const t = await this.fetchToken();
    this.token = t.token;
    this.expires = Date.now() + t.expiresIn * 1000;
    return this.token;
  }
}
