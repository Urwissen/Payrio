/**
 * Local print agent.
 *
 * Runs on a machine inside the restaurant or store network, polls the Payrio server for queued
 * print jobs and sends the ESC/POS bytes to the network printers (raw TCP, usually port 9100).
 * Use it when the server runs in the cloud and cannot reach the printers directly.
 *
 *   PAYRIO_URL=https://pos.example.com PAYRIO_EMAIL=... PAYRIO_PASSWORD=... bun run --filter @payrio/server print-agent
 */
import { connect } from "node:net";

const BASE = process.env.PAYRIO_URL ?? "http://localhost:3000";
const INTERVAL = Number(process.env.PAYRIO_PRINT_INTERVAL_MS ?? 2000);

interface Printer {
  id: string;
  name: string;
  host: string | null;
  port: number | null;
}
interface PrintJob {
  id: string;
  printer_id: string | null;
  payload_base64: string;
}

let token = "";

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(BASE + path, {
    method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 401 && path !== "/api/auth/login") {
    await login();
    return request(method, path, body);
  }
  if (!res.ok) throw new Error(`${method} ${path}: HTTP ${res.status}`);
  return (await res.json()) as T;
}

async function login() {
  const r = await request<{ token: string }>("POST", "/api/auth/login", { email: process.env.PAYRIO_EMAIL, password: process.env.PAYRIO_PASSWORD });
  token = r.token;
}

function sendRaw(host: string, port: number, data: Buffer): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port, timeout: 5000 }, () => socket.end(data));
    socket.on("close", (hadError) => (hadError ? undefined : resolve()));
    socket.on("timeout", () => socket.destroy(new Error("Printer timeout")));
    socket.on("error", reject);
  });
}

async function tick(printers: Map<string, Printer>) {
  const jobs = await request<PrintJob[]>("GET", "/api/print-jobs?status=queued");
  for (const job of jobs) {
    const printer = job.printer_id ? printers.get(job.printer_id) : undefined;
    if (!printer?.host) continue; // not a network printer handled by this agent
    try {
      await sendRaw(printer.host, printer.port ?? 9100, Buffer.from(job.payload_base64, "base64"));
      await request("POST", `/api/print-jobs/${job.id}/ack`, { status: "printed" });
      console.log(`printed ${job.id} on ${printer.name}`);
    } catch (e) {
      await request("POST", `/api/print-jobs/${job.id}/ack`, { status: "failed", error: String((e as Error).message) });
      console.error(`failed ${job.id} on ${printer.name}:`, (e as Error).message);
    }
  }
}

async function main() {
  await login();
  let printers = new Map<string, Printer>();
  let lastRefresh = 0;
  console.log(`Payrio print agent polling ${BASE}`);
  for (;;) {
    try {
      if (Date.now() - lastRefresh > 60_000) {
        printers = new Map((await request<Printer[]>("GET", "/api/printers")).map((p) => [p.id, p]));
        lastRefresh = Date.now();
      }
      await tick(printers);
    } catch (e) {
      console.error((e as Error).message);
    }
    await new Promise((r) => setTimeout(r, INTERVAL));
  }
}

void main();
