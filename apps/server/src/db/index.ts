import { readFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { Database, type SQLQueryBindings } from "bun:sqlite";

const here = dirname(fileURLToPath(import.meta.url));

/** Columns stored as INTEGER 0/1 that the API exposes as booleans. */
const BOOLEAN_COLUMNS = new Set([
  "active", "track_stock", "serial_tracking", "open_price", "available_online", "sold_out", "has_display",
  "training_mode", "reservable", "is_default", "requires_manager", "marketing_opt_in", "visible_pos",
  "visible_online", "published", "rush", "training", "certified", "available", "blocking",
  "is_deposit", "track_lots", "age_verified", "blind", "checked", "booked",
  "builtin", "mandatory", "requires_signature", "passed", "simulated",
]);

/** Columns added after the first release: [table, column, definition]. */
const MIGRATION_COLUMNS: [string, string, string][] = [
  // languages: per employee (UI) and per location (receipts, tickets, guest messages); NULL = merchant default
  ["employees", "language", "TEXT"],
  ["locations", "language", "TEXT"],
  // role workspace (owner, manager, server, bartender, kitchen, cashier, stock, accountant); NULL = derived from permissions
  ["roles", "profile", "TEXT"],
  ["employees", "positions_json", "TEXT NOT NULL DEFAULT '[]'"],
  ["employees", "contract_hours_week", "REAL"],
  ["employees", "max_hours_week", "REAL"],
  ["employees", "vacation_days_year", "REAL NOT NULL DEFAULT 0"],
  ["shifts", "break_minutes", "INTEGER NOT NULL DEFAULT 0"],
  ["shifts", "source", "TEXT NOT NULL DEFAULT 'manual'"],
  ["stock_movements", "reason", "TEXT"],
  // perishables: never order more than can be used within the shelf life
  ["products", "shelf_life_days", "INTEGER"],
  ["order_lines", "unit_cost", "INTEGER"],
  // checklists: when a run is created (schedule, manual, clock_in, clock_out, interval)
  ["task_lists", "run_on", "TEXT NOT NULL DEFAULT 'schedule'"],
  ["task_lists", "interval_minutes", "INTEGER"],
  ["task_lists", "blocking", "INTEGER NOT NULL DEFAULT 0"],
  ["task_lists", "category", "TEXT NOT NULL DEFAULT 'general'"],
  ["task_runs", "time_entry_id", "TEXT"],
  ["task_runs", "deviations", "INTEGER NOT NULL DEFAULT 0"],
  // youth protection: minimum age to buy the product (16 for beer/wine, 18 for spirits and tobacco)
  ["products", "min_age", "INTEGER"],
  // container deposit (Pfand): the deposit item added automatically with this product
  ["products", "deposit_product_id", "TEXT"],
  ["products", "is_deposit", "INTEGER NOT NULL DEFAULT 0"],
  // lots and best-before dates
  ["products", "track_lots", "INTEGER NOT NULL DEFAULT 0"],
  // bar inventory by weight: a full and an empty bottle in grams; one stock unit = one bottle
  ["products", "full_weight_g", "REAL"],
  ["products", "empty_weight_g", "REAL"],
  // sales commission in percent of the net line total (overrides the category rate)
  ["products", "commission_percent", "REAL"],
  ["categories", "commission_percent", "REAL"],
  // item, deposit (Pfand), deposit_return (Leergut)
  ["order_lines", "line_kind", "TEXT NOT NULL DEFAULT 'item'"],
  ["order_lines", "parent_line_id", "TEXT"],
  ["order_lines", "age_verified", "INTEGER NOT NULL DEFAULT 0"],
  // bar tab: name and limit while the card is pre-authorised
  ["orders", "tab_limit", "INTEGER"],
  ["employees", "personnel_number", "TEXT"],
  ["employees", "commission_percent", "REAL NOT NULL DEFAULT 0"],
  ["customers", "group_id", "TEXT"],
  ["customers", "buyer_reference", "TEXT"],
  ["customers", "invoice_email", "TEXT"],
  // messaging channels: how a supplier receives orders and how staff get notifications
  ["suppliers", "whatsapp", "TEXT"],
  ["suppliers", "telegram_chat_id", "TEXT"],
  ["suppliers", "order_channel", "TEXT"],
  ["suppliers", "language", "TEXT"],
  ["employees", "telegram_chat_id", "TEXT"],
  ["employees", "notify_channel", "TEXT"],
  // supplier confirmation of purchase orders (via chat reply or the supplier page)
  ["purchase_orders", "sent_via", "TEXT"],
  ["purchase_orders", "supplier_token", "TEXT"],
  ["purchase_orders", "confirmation", "TEXT"],
  ["purchase_orders", "confirmed_at", "TEXT"],
  ["purchase_orders", "supplier_note", "TEXT"],
  ["purchase_order_lines", "confirmed_quantity", "REAL"],
  ["purchase_order_lines", "availability", "TEXT"],
  // channel of reservations made by chat, phone agent or website widget
  ["reservations", "channel", "TEXT"],
  ["reservations", "conversation_id", "TEXT"],
  // goods receiving: storage temperature in °C checked on delivery (e.g. chilled 0–7, frozen max −18)
  ["products", "storage_temp_min", "REAL"],
  ["products", "storage_temp_max", "REAL"],
  // bar reconciliation: bottle and pour size to show missing stock in pours
  ["products", "bottle_ml", "REAL"],
  ["products", "pour_ml", "REAL"],
  // tamper-evident audit trail: every row carries the hash of the previous one
  ["audit_log", "prev_hash", "TEXT"],
  ["audit_log", "hash", "TEXT"],
];

export type Row = Record<string, unknown>;

/**
 * Thin wrapper around bun:sqlite (Bun's built-in SQLite driver). Converts between API objects and table rows:
 *  - `foo_json` columns are exposed as `foo` (parsed JSON)
 *  - boolean columns are exposed as true/false
 */
export class Db {
  readonly raw: Database;
  private columnCache = new Map<string, Set<string>>();

  constructor(file = ":memory:") {
    if (file !== ":memory:") mkdirSync(dirname(file), { recursive: true });
    this.raw = new Database(file, { create: true });
    this.raw.exec("PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;");
    this.raw.exec(readFileSync(join(here, "schema.sql"), "utf8"));
    this.raw.exec(readFileSync(join(here, "schema-planning.sql"), "utf8"));
    this.raw.exec(readFileSync(join(here, "schema-business.sql"), "utf8"));
    this.raw.exec(readFileSync(join(here, "schema-channels.sql"), "utf8"));
    this.raw.exec(readFileSync(join(here, "schema-control.sql"), "utf8"));
    this.raw.exec(readFileSync(join(here, "schema-training.sql"), "utf8"));
    this.raw.exec(readFileSync(join(here, "schema-signals.sql"), "utf8"));
    this.migrate();
  }

  /**
   * Additive migrations for databases created by an older schema.sql: new columns on
   * existing tables, and open shifts (shifts.employee_id became nullable).
   */
  private migrate() {
    const has = (table: string, col: string) => (this.raw.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as { name: string }[]).some((c) => c.name === col);
    for (const [table, col, def] of MIGRATION_COLUMNS) {
      if (!has(table, col)) this.raw.exec(`ALTER TABLE ${quoteIdent(table)} ADD COLUMN ${quoteIdent(col)} ${def}`);
    }
    const shiftCols = this.raw.prepare("PRAGMA table_info(shifts)").all() as { name: string; notnull: number }[];
    if (shiftCols.find((c) => c.name === "employee_id")?.notnull) {
      this.raw.exec(`PRAGMA foreign_keys = OFF;
        BEGIN;
        CREATE TABLE shifts_new (
          id TEXT PRIMARY KEY, employee_id TEXT REFERENCES employees(id), location_id TEXT NOT NULL REFERENCES locations(id),
          starts_at TEXT NOT NULL, ends_at TEXT NOT NULL, position TEXT, note TEXT, published INTEGER NOT NULL DEFAULT 0,
          break_minutes INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'manual');
        INSERT INTO shifts_new (id, employee_id, location_id, starts_at, ends_at, position, note, published, break_minutes, source)
          SELECT id, employee_id, location_id, starts_at, ends_at, position, note, published, break_minutes, source FROM shifts;
        DROP TABLE shifts;
        ALTER TABLE shifts_new RENAME TO shifts;
        COMMIT;
        PRAGMA foreign_keys = ON;`);
    }
    this.raw.exec("CREATE INDEX IF NOT EXISTS idx_shifts_time ON shifts(location_id, starts_at)");
  }

  static id(): string {
    return randomUUID();
  }

  columns(table: string): Set<string> {
    let cols = this.columnCache.get(table);
    if (!cols) {
      const info = this.raw.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as { name: string }[];
      if (!info.length) throw new Error(`Unknown table ${table}`);
      cols = new Set(info.map((c) => c.name));
      this.columnCache.set(table, cols);
    }
    return cols;
  }

  all<T = Row>(sql: string, ...params: unknown[]): T[] {
    return (this.raw.prepare(sql).all(...(params.map(toSql) as SQLQueryBindings[])) as Row[]).map(fromRow) as T[];
  }

  get<T = Row>(sql: string, ...params: unknown[]): T | undefined {
    const row = this.raw.prepare(sql).get(...(params.map(toSql) as SQLQueryBindings[])) as Row | null;
    return row ? (fromRow(row) as T) : undefined;
  }

  run(sql: string, ...params: unknown[]) {
    return this.raw.prepare(sql).run(...(params.map(toSql) as SQLQueryBindings[]));
  }

  /** Runs fn inside a transaction (nested calls use savepoints). */
  private depth = 0;
  tx<T>(fn: () => T): T {
    const sp = `sp${this.depth}`;
    this.raw.exec(this.depth === 0 ? "BEGIN IMMEDIATE" : `SAVEPOINT ${sp}`);
    this.depth++;
    try {
      const result = fn();
      this.depth--;
      this.raw.exec(this.depth === 0 ? "COMMIT" : `RELEASE ${sp}`);
      return result;
    } catch (e) {
      this.depth--;
      this.raw.exec(this.depth === 0 ? "ROLLBACK" : `ROLLBACK TO ${sp}; RELEASE ${sp}`);
      throw e;
    }
  }

  /** Converts an API object into column values for a table, dropping unknown keys. */
  toColumns(table: string, data: Row): Row {
    const cols = this.columns(table);
    const out: Row = {};
    for (const [k, v] of Object.entries(data)) {
      if (v === undefined) continue;
      if (cols.has(`${k}_json`)) out[`${k}_json`] = v === null ? null : JSON.stringify(v);
      else if (cols.has(k)) out[k] = v;
    }
    return out;
  }

  insert<T = Row>(table: string, data: Row): T {
    const row = this.toColumns(table, { id: Db.id(), ...data });
    const keys = Object.keys(row);
    this.run(
      `INSERT INTO ${quoteIdent(table)} (${keys.map(quoteIdent).join(", ")}) VALUES (${keys.map(() => "?").join(", ")})`,
      ...keys.map((k) => row[k]),
    );
    return this.get<T>(`SELECT * FROM ${quoteIdent(table)} WHERE rowid = last_insert_rowid()`)!;
  }

  update<T = Row>(table: string, id: string, data: Row): T | undefined {
    const row = this.toColumns(table, data);
    delete row.id;
    const keys = Object.keys(row);
    if (keys.length) {
      this.run(`UPDATE ${quoteIdent(table)} SET ${keys.map((k) => `${quoteIdent(k)} = ?`).join(", ")} WHERE id = ?`, ...keys.map((k) => row[k]), id);
    }
    return this.get<T>(`SELECT * FROM ${quoteIdent(table)} WHERE id = ?`, id);
  }

  byId<T = Row>(table: string, id: string): T | undefined {
    return this.get<T>(`SELECT * FROM ${quoteIdent(table)} WHERE id = ?`, id);
  }

  /** Atomically increments a named counter and returns the new value. */
  nextNumber(name: string): number {
    this.run("INSERT INTO counters (name, value) VALUES (?, 1) ON CONFLICT(name) DO UPDATE SET value = value + 1", name);
    return (this.get<{ value: number }>("SELECT value FROM counters WHERE name = ?", name))!.value;
  }

  getSetting<T>(key: string, fallback: T): T {
    const row = this.raw.prepare("SELECT value_json FROM settings WHERE key = ?").get(key) as { value_json: string } | null;
    return row ? (JSON.parse(row.value_json) as T) : fallback;
  }

  setSetting(key: string, value: unknown) {
    this.run("INSERT INTO settings (key, value_json) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value_json = excluded.value_json", key, JSON.stringify(value));
  }

  close() {
    this.raw.close();
  }
}

export function quoteIdent(name: string): string {
  if (!/^[a-z_][a-z0-9_]*$/i.test(name)) throw new Error(`Invalid identifier ${name}`);
  return `"${name}"`;
}

function toSql(v: unknown): unknown {
  if (typeof v === "boolean") return v ? 1 : 0;
  if (v === undefined) return null;
  if (v !== null && typeof v === "object" && !(v instanceof Uint8Array)) return JSON.stringify(v);
  return v;
}

function fromRow(row: Row): Row {
  const out: Row = {};
  for (const [k, v] of Object.entries(row)) {
    if (k.endsWith("_json")) out[k.slice(0, -5)] = typeof v === "string" ? JSON.parse(v) : v;
    else if (BOOLEAN_COLUMNS.has(k) && typeof v === "number") out[k] = v === 1;
    else out[k] = v;
  }
  return out;
}

export function nowIso(): string {
  return new Date().toISOString();
}
