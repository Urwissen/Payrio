import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { TseProvider } from "@payrio/core";
import { Db } from "./db/index.js";
import { SoftwareTse } from "./fiscal/software-tse.js";
import { FiskalyTse, FiskalyConfig } from "./fiscal/fiskaly.js";

export interface AppConfig {
  dbFile: string;
  jwtSecret: string;
  port: number;
  host: string;
  /** Send print jobs directly to network printers via TCP (port 9100) */
  directPrint: boolean;
  webDist?: string;
  publicBaseUrl: string;
}

export function loadConfig(env = process.env): AppConfig {
  return {
    dbFile: env.PAYRIO_DB ?? "data/payrio.db",
    jwtSecret: env.PAYRIO_JWT_SECRET ?? "dev-secret-change-me",
    port: Number(env.PORT ?? 3000),
    host: env.HOST ?? "0.0.0.0",
    directPrint: env.PAYRIO_DIRECT_PRINT === "1",
    // Built web app served by the API server; defaults to apps/web/dist in the monorepo.
    webDist: resolve(env.PAYRIO_WEB_DIST ?? fileURLToPath(new URL("../../web/dist", import.meta.url))),
    publicBaseUrl: env.PAYRIO_PUBLIC_URL ?? "http://localhost:5173",
  };
}

export type RealtimeEvent =
  | { type: "order.updated"; locationId: string; orderId: string; tableId?: string | null; status: string }
  | { type: "kitchen.ticket"; locationId: string; ticketId: string; stationId: string | null; status: string }
  | { type: "kitchen.ready"; locationId: string; orderId: string; tableId?: string | null }
  | { type: "reservation.updated"; locationId: string; reservationId: string }
  | { type: "table.call_waiter"; locationId: string; tableId: string; tableName: string; reason: string }
  | { type: "print.job"; jobId: string; printerId: string | null }
  | { type: "catalog.updated" }
  | { type: "loss.alert"; locationId: string | null; alertId: string; severity: string }
  | { type: "control.assigned"; locationId: string; checkId: string; assignedTo: string | null }
  | { type: "delivery.order"; locationId: string; orderId: string; platform: string; status: string }
  | { type: "payment.online"; locationId: string; orderId: string; amount: number; status: string }
  | { type: "display.update"; registerId: string; payload: unknown }
  | { type: "task.due"; locationId: string; runId: string; name: string; employeeId?: string | null; category?: string }
  | { type: "schedule.updated"; locationId: string }
  | { type: "training.due"; employeeId: string; courseId: string; state: string }
  | { type: "cost.alert"; productId: string; changePercent: number }
  | { type: "conversation.updated"; conversationId: string; purpose: string; status: string; locationId?: string };

/** Business events for outgoing webhooks, platform callbacks and automations. */
export type DomainEventName =
  | "order.created" | "order.paid" | "order.refunded" | "order.cancelled"
  | "product.updated" | "stock.changed" | "customer.created" | "reservation.created" | "reservation.updated"
  | "delivery.received" | "shipment.created" | "waybill.received" | "review.received"
  | "purchase_order.confirmed" | "conversation.received"
  | "loss.alert" | "goods.received" | "control.completed";

export interface DomainEvent {
  id: string;
  type: DomainEventName;
  createdAt: string;
  data: Record<string, unknown>;
}

export class Events extends EventEmitter {
  publish(e: RealtimeEvent) {
    this.emit("event", e);
  }
  /** Emits a domain event; listeners must not throw (they run synchronously). */
  domain(type: DomainEventName, data: Record<string, unknown>) {
    const e: DomainEvent = { id: randomUUID(), type, createdAt: new Date().toISOString(), data };
    for (const l of this.listeners("domain")) {
      try {
        (l as (e: DomainEvent) => void)(e);
      } catch (err) {
        console.error(`domain event listener for ${type} failed`, err);
      }
    }
  }
}

export interface Ctx {
  db: Db;
  config: AppConfig;
  events: Events;
  tse(): TseProvider;
  tseDeviceId(): number;
}

export interface FiscalSettings {
  provider: "software" | "fiskaly";
  fiskaly?: FiskalyConfig;
}

export function createContext(config: AppConfig, db = new Db(config.dbFile)): Ctx {
  const events = new Events();
  let provider: TseProvider | undefined;
  let deviceId: number | undefined;
  const ctx: Ctx = {
    db,
    config,
    events,
    tseDeviceId() {
      if (deviceId === undefined) {
        const s = db.getSetting<FiscalSettings>("fiscal", { provider: "software" });
        if (s.provider === "fiskaly") {
          const row = db.get<{ id: number }>("SELECT id FROM tse_devices WHERE provider = 'fiskaly' ORDER BY id DESC LIMIT 1");
          if (!row) throw new Error("fiskaly TSE is configured but not registered. Run the fiscal setup first.");
          deviceId = row.id;
        } else deviceId = SoftwareTse.ensureDevice(db);
      }
      return deviceId;
    },
    tse() {
      if (!provider) {
        const s = db.getSetting<FiscalSettings>("fiscal", { provider: "software" });
        provider = s.provider === "fiskaly" && s.fiskaly ? new FiskalyTse(s.fiskaly) : new SoftwareTse(db, ctx.tseDeviceId());
      }
      return provider;
    },
  };
  // reset cached provider when fiscal settings change
  events.on("fiscal.reconfigured", () => {
    provider = undefined;
    deviceId = undefined;
  });
  return ctx;
}
