import { backoffDelay, PendingOperation, replayQueue } from "@payrio/core";
import { lang } from "./i18n";

/**
 * HTTP client with offline support.
 *
 * Reads go to the network (the service worker answers from cache when offline).
 * Writes made with `mutate()` get an Idempotency-Key. If the network is down they are
 * stored in a local queue (localStorage) and replayed in order when the connection is back.
 */

const TOKEN_KEY = "payrio.token";
const QUEUE_KEY = "payrio.queue";
const CONFLICT_KEY = "payrio.conflicts";

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public details?: unknown,
  ) {
    super(message);
  }
}

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (t: string | null) => (t ? localStorage.setItem(TOKEN_KEY, t) : localStorage.removeItem(TOKEN_KEY));

type Listener = () => void;
const listeners = new Set<Listener>();
export function onQueueChange(l: Listener) {
  listeners.add(l);
  return () => listeners.delete(l);
}
const notify = () => listeners.forEach((l) => l());

export function getQueue(): PendingOperation[] {
  return JSON.parse(localStorage.getItem(QUEUE_KEY) ?? "[]");
}
function setQueue(q: PendingOperation[]) {
  localStorage.setItem(QUEUE_KEY, JSON.stringify(q));
  notify();
}
export function getConflicts(): PendingOperation[] {
  return JSON.parse(localStorage.getItem(CONFLICT_KEY) ?? "[]");
}
export function clearConflicts() {
  localStorage.removeItem(CONFLICT_KEY);
  notify();
}

async function raw(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Response> {
  const token = getToken();
  return fetch(path, {
    method,
    headers: {
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      // server texts (briefing, documents previews) follow the UI language
      "accept-language": lang(),
      ...headers,
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function parse<T>(res: Response): Promise<T> {
  if (res.status === 204) return undefined as T;
  const type = res.headers.get("content-type") ?? "";
  const data = type.includes("json") ? await res.json() : await res.text();
  if (!res.ok) {
    if (res.status === 401 && getToken()) {
      setToken(null);
      window.dispatchEvent(new Event("payrio:logout"));
    }
    throw new ApiError(res.status, (data as { error?: string })?.error ?? res.statusText, (data as { details?: unknown })?.details);
  }
  return data as T;
}

export const api = {
  get: async <T = any>(path: string) => parse<T>(await raw("GET", path)),
  post: async <T = any>(path: string, body?: unknown) => parse<T>(await raw("POST", path, body ?? {})),
  put: async <T = any>(path: string, body?: unknown) => parse<T>(await raw("PUT", path, body ?? {})),
  patch: async <T = any>(path: string, body?: unknown) => parse<T>(await raw("PATCH", path, body ?? {})),
  del: async <T = any>(path: string) => parse<T>(await raw("DELETE", path)),
};

export function isOffline() {
  return !navigator.onLine;
}

/**
 * Sends a write. When offline (or the server is unreachable) the operation is queued and
 * `{ queued: true }` is returned. Order matters: once something is queued, later writes are
 * queued too so they replay in sequence.
 */
export async function mutate<T = any>(method: PendingOperation["method"], path: string, body?: unknown): Promise<T | { queued: true; id: string }> {
  const id = crypto.randomUUID();
  const enqueue = () => {
    setQueue([...getQueue(), { id, method, path, body, createdAt: new Date().toISOString(), attempts: 0 }]);
    return { queued: true as const, id };
  };
  if (isOffline() || getQueue().length) return enqueue();
  let res: Response;
  try {
    res = await raw(method, path, body, { "idempotency-key": id });
  } catch {
    return enqueue();
  }
  if (res.status >= 500 && res.status !== 501) return enqueue();
  return parse<T>(res);
}

export const isQueued = (r: unknown): r is { queued: true; id: string } => !!r && typeof r === "object" && (r as { queued?: boolean }).queued === true;

let flushing = false;
export async function flushQueue() {
  if (flushing || isOffline()) return;
  const queue = getQueue();
  if (!queue.length) return;
  flushing = true;
  try {
    const result = await replayQueue(queue, async (op) => (await raw(op.method, op.path, op.body, { "idempotency-key": op.id })).status);
    if (result.conflicts.length) localStorage.setItem(CONFLICT_KEY, JSON.stringify([...getConflicts(), ...result.conflicts]));
    setQueue(result.remaining);
    if (result.remaining.length) setTimeout(flushQueue, backoffDelay(result.remaining[0].attempts));
  } finally {
    flushing = false;
  }
}

window.addEventListener("online", () => void flushQueue());
setInterval(() => void flushQueue(), 15_000);

// ---------------------------------------------------------------------------
// Realtime
// ---------------------------------------------------------------------------

export type RealtimeEvent = { type: string; [k: string]: unknown };

export function subscribe(handler: (e: RealtimeEvent) => void): () => void {
  let ws: WebSocket | null = null;
  let closed = false;
  let retry = 1;
  const connect = () => {
    const token = getToken();
    if (!token || closed) return;
    const proto = location.protocol === "https:" ? "wss" : "ws";
    ws = new WebSocket(`${proto}://${location.host}/ws?token=${encodeURIComponent(token)}`);
    ws.onmessage = (m) => handler(JSON.parse(m.data));
    ws.onopen = () => (retry = 1);
    ws.onclose = () => {
      if (!closed) setTimeout(connect, Math.min(30_000, 1000 * retry++));
    };
  };
  connect();
  return () => {
    closed = true;
    ws?.close();
  };
}

export function download(path: string, filename: string) {
  return raw("GET", path).then(async (res) => {
    if (!res.ok) throw new ApiError(res.status, (await res.json().catch(() => ({}))).error ?? res.statusText);
    const blob = await res.blob();
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
    URL.revokeObjectURL(a.href);
  });
}

/** Opens an authenticated HTML page (printable invoice) in a new tab. */
export async function openHtml(path: string) {
  const win = window.open("", "_blank");
  const res = await raw("GET", path);
  if (!res.ok) {
    win?.close();
    throw new ApiError(res.status, (await res.json().catch(() => ({}))).error ?? res.statusText);
  }
  const url = URL.createObjectURL(new Blob([await res.text()], { type: "text/html" }));
  if (win) win.location.href = url;
  else window.location.href = url;
}
