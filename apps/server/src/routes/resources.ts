import type { FastifyInstance } from "fastify";
import { randomBytes } from "node:crypto";
import { z, ZodType } from "zod";
import { LANGUAGES, PROFILE_IDS } from "@payrio/core";
import type { Ctx } from "../context.js";
import { Row } from "../db/index.js";
import { hashSecret } from "../auth.js";
import { registerCrud, CrudResource } from "./crud.js";
import { badRequest } from "../errors.js";

const str = z.string().trim();
const optStr = str.nullish();
const cents = z.number().int();
const vatId = z.number().int().min(1).max(7);
const bool = z.boolean();
const json = z.any();

/** Select fields: an empty choice is stored as NULL. */
const optEnum = <T extends readonly [string, ...string[]]>(values: T) => z.preprocess((v) => (v === "" ? null : v), z.enum(values).nullish());
const obj = (shape: z.ZodRawShape) => z.object(shape) as unknown as ZodType<Row>;

const notifyCatalog = (ctx: Ctx) => ctx.events.publish({ type: "catalog.updated" });

export const RESOURCES: CrudResource[] = [
  {
    path: "locations",
    table: "locations",
    permission: "locations.manage",
    softDelete: true,
    orderBy: "name",
    schema: obj({
      name: str.min(1),
      kind: z.enum(["hospitality", "retail", "hybrid"]).optional(),
      street: optStr, zip: optStr, city: optStr, country: optStr, phone: optStr, email: optStr,
      timezone: optStr, vat_id: optStr, tax_number: optStr,
      service_charge_percent: z.number().min(0).max(100).optional(),
      language: z.enum(LANGUAGES).nullish(),
      opening_hours: json.optional(),
      active: bool.optional(),
    }),
  },
  {
    path: "registers",
    table: "registers",
    permission: "locations.manage",
    softDelete: true,
    filters: ["location_id"],
    orderBy: "name",
    schema: obj({
      location_id: str, name: str.min(1), serial: str.min(1),
      tse_client_id: optStr, receipt_printer_id: optStr,
      mode: z.enum(["hospitality", "retail", "quick_service"]).optional(),
      training_mode: bool.optional(), active: bool.optional(),
    }),
  },
  {
    path: "printers",
    table: "printers",
    permission: "settings.manage",
    softDelete: true,
    filters: ["location_id", "kind"],
    schema: obj({
      location_id: str, name: str.min(1),
      kind: z.enum(["receipt", "kitchen", "bar", "label"]).optional(),
      host: optStr, port: z.number().int().optional(), width: z.number().int().min(24).max(64).optional(),
      active: bool.optional(),
    }),
  },
  {
    path: "kitchen-stations",
    table: "kitchen_stations",
    permission: "settings.manage",
    filters: ["location_id"],
    orderBy: "sort, name",
    schema: obj({ location_id: str, name: str.min(1), printer_id: optStr, has_display: bool.optional(), color: optStr, sort: z.number().int().optional() }),
  },
  {
    path: "roles",
    table: "roles",
    permission: "employees.manage",
    orderBy: "name",
    schema: obj({ name: str.min(1), permissions: z.array(z.string()), profile: z.enum(PROFILE_IDS).nullish() }),
  },
  {
    path: "employees",
    table: "employees",
    permission: "employees.manage",
    softDelete: true,
    filters: ["role_id"],
    search: ["first_name", "last_name", "email"],
    orderBy: "first_name",
    schema: obj({
      first_name: str.min(1), last_name: optStr, email: z.email().nullish(), phone: optStr,
      role_id: str, pin: z.string().regex(/^\d{4,8}$/, "PIN must have 4-8 digits").optional(),
      password: z.string().min(8).optional(), hourly_wage: cents.optional(), tip_weight: z.number().min(0).optional(),
      personnel_number: optStr, commission_percent: z.number().min(0).max(100).optional(),
      location_ids: z.array(z.string()).optional(), color: optStr, active: bool.optional(), language: z.enum(LANGUAGES).nullish(),
      positions: z.array(z.string()).optional(), contract_hours_week: z.number().min(0).max(60).nullish(),
      max_hours_week: z.number().min(0).max(60).nullish(), vacation_days_year: z.number().min(0).max(60).optional(),
      // team notifications: Telegram (linked with a code), WhatsApp or SMS to the phone number, e-mail
      notify_channel: optEnum(["telegram", "whatsapp", "sms", "email", "none"] as const), telegram_chat_id: optStr,
    }),
    beforeWrite: (_ctx, data) => {
      const { pin, password, ...rest } = data as Row & { pin?: string; password?: string };
      if (pin) rest.pin_hash = hashSecret(pin);
      if (password) rest.password_hash = hashSecret(password);
      return rest;
    },
    afterRead: (_ctx, row) => {
      const { pin_hash, password_hash, ...rest } = row;
      return { ...rest, has_pin: !!pin_hash, has_password: !!password_hash };
    },
  },
  {
    path: "shifts",
    table: "shifts",
    permission: "timeclock.manage",
    filters: ["employee_id", "location_id"],
    orderBy: "starts_at",
    schema: obj({ employee_id: optStr, location_id: str, starts_at: str, ends_at: str, position: optStr, note: optStr, published: bool.optional(), break_minutes: z.number().int().min(0).max(180).optional(), source: z.enum(["manual", "generated"]).optional() }),
    beforeWrite: (_ctx, data, existing) => {
      const starts = (data.starts_at ?? existing?.starts_at) as string | undefined;
      const ends = (data.ends_at ?? existing?.ends_at) as string | undefined;
      if (starts && ends && Date.parse(ends) <= Date.parse(starts)) throw badRequest("End must be after start");
      return data;
    },
  },
  {
    path: "categories",
    table: "categories",
    permission: "catalog.manage",
    filters: ["parent_id"],
    orderBy: "sort, name",
    onChange: notifyCatalog,
    schema: obj({
      name: str.min(1), parent_id: optStr, color: optStr, sort: z.number().int().optional(),
      kitchen_station_id: optStr, default_course: z.number().int().nullish(),
      visible_pos: bool.optional(), visible_online: bool.optional(), commission_percent: z.number().min(0).max(100).nullish(),
    }),
  },
  {
    path: "products",
    table: "products",
    permission: "catalog.manage",
    softDelete: true,
    filters: ["category_id", "kind", "parent_id", "barcode", "sku", "default_supplier_id", "track_stock", "is_deposit", "track_lots"],
    search: ["name", "sku", "barcode", "brand", "plu"],
    orderBy: "sort, name",
    onChange: notifyCatalog,
    schema: obj({
      kind: z.enum(["standard", "variant", "weighted", "service", "gift_card", "combo", "ingredient"]).optional(),
      parent_id: optStr, name: str.min(1), short_name: optStr, description: optStr, category_id: optStr,
      sku: optStr, barcode: optStr, plu: optStr, brand: optStr,
      price: cents.optional(), takeaway_price: cents.nullish(), cost: cents.optional(),
      vat_in_house: vatId.optional(), vat_takeaway: vatId.optional(), unit: optStr,
      open_price: bool.optional(), track_stock: bool.optional(), serial_tracking: bool.optional(),
      reorder_point: z.number().nullish(), reorder_quantity: z.number().nullish(), max_stock: z.number().nullish(),
      default_supplier_id: optStr, kitchen_station_id: optStr, default_course: z.number().int().nullish(),
      prep_minutes: z.number().int().nullish(), shelf_life_days: z.number().int().min(1).max(3650).nullish(), color: optStr, image_url: optStr,
      allergens: z.array(z.string()).optional(), attributes: z.record(z.string(), z.string()).optional(), tags: z.array(z.string()).optional(),
      available_online: bool.optional(), sold_out: bool.optional(), active: bool.optional(), sort: z.number().int().optional(),
      min_age: z.preprocess((v) => (v === "" || v == null ? null : Number(v)), z.union([z.literal(16), z.literal(18)]).nullable()).optional(), deposit_product_id: optStr, is_deposit: bool.optional(), track_lots: bool.optional(),
      full_weight_g: z.number().positive().nullish(), empty_weight_g: z.number().min(0).nullish(), commission_percent: z.number().min(0).max(100).nullish(),
    }),
  },
  {
    path: "modifier-groups",
    table: "modifier_groups",
    permission: "catalog.manage",
    orderBy: "sort, name",
    onChange: notifyCatalog,
    schema: obj({ name: str.min(1), min_select: z.number().int().min(0).optional(), max_select: z.number().int().nullish(), sort: z.number().int().optional() }),
  },
  {
    path: "modifiers",
    table: "modifiers",
    permission: "catalog.manage",
    filters: ["group_id"],
    orderBy: "sort, name",
    onChange: notifyCatalog,
    schema: obj({ group_id: str, name: str.min(1), price: cents.optional(), product_id: optStr, is_default: bool.optional(), sort: z.number().int().optional(), active: bool.optional() }),
  },
  {
    path: "discounts",
    table: "preset_discounts",
    permission: "catalog.manage",
    softDelete: true,
    schema: obj({ name: str.min(1), type: z.enum(["percent", "amount"]), value: z.number().int().min(0), scope: z.enum(["order", "line"]).optional(), requires_manager: bool.optional(), active: bool.optional() }),
  },
  {
    path: "promotions",
    table: "promotions",
    permission: "catalog.manage",
    softDelete: true,
    schema: obj({ name: str.min(1), rule: z.record(z.string(), z.any()), location_ids: z.array(z.string()).optional(), active: bool.optional() }),
  },
  {
    path: "suppliers",
    table: "suppliers",
    permission: "purchasing.manage",
    readPermission: "purchasing.manage",
    softDelete: true,
    search: ["name", "contact_name", "email"],
    orderBy: "name",
    schema: obj({
      name: str.min(1), contact_name: optStr, email: optStr, phone: optStr, street: optStr, zip: optStr, city: optStr, country: optStr,
      customer_number: optStr, vat_id: optStr, lead_time_days: z.number().int().optional(), min_order_value: cents.optional(), notes: optStr, active: bool.optional(),
      // purchase orders over chat
      whatsapp: optStr, telegram_chat_id: optStr, order_channel: optEnum(["whatsapp", "telegram", "email"] as const), language: optEnum(LANGUAGES),
    }),
  },
  {
    path: "floors",
    table: "floors",
    permission: "settings.manage",
    filters: ["location_id"],
    orderBy: "sort, name",
    schema: obj({ location_id: str, name: str.min(1), sort: z.number().int().optional(), width: z.number().int().optional(), height: z.number().int().optional() }),
  },
  {
    path: "tables",
    table: "tables",
    permission: "settings.manage",
    softDelete: true,
    filters: ["floor_id"],
    orderBy: "name",
    schema: obj({
      floor_id: str, name: str.min(1), seats: z.number().int().min(1).optional(),
      shape: z.enum(["square", "round", "rect", "bar"]).optional(),
      x: z.number().int().optional(), y: z.number().int().optional(), w: z.number().int().optional(), h: z.number().int().optional(),
      rotation: z.number().int().optional(), reservable: bool.optional(), active: bool.optional(),
    }),
    beforeWrite: (_ctx, data, existing) => (existing?.qr_token ? data : { ...data, qr_token: randomBytes(12).toString("base64url") }),
  },
  {
    path: "customer-groups",
    table: "customer_groups",
    permission: "customers.manage",
    softDelete: true,
    orderBy: "name",
    schema: obj({ name: str.min(1), discount_percent: z.number().min(0).max(100).optional(), payment_terms_days: z.number().int().min(0).max(120).nullish(), active: bool.optional() }),
  },
  {
    path: "customers",
    table: "customers",
    permission: "customers.manage",
    search: ["first_name", "last_name", "company", "email", "phone", "customer_number"],
    orderBy: "last_name, first_name",
    schema: obj({
      first_name: optStr, last_name: optStr, company: optStr, email: optStr, phone: optStr, birthday: optStr,
      street: optStr, zip: optStr, city: optStr, country: optStr, vat_id: optStr, notes: optStr, allergies: optStr,
      tags: z.array(z.string()).optional(), credit_limit: cents.optional(), marketing_opt_in: bool.optional(),
      group_id: optStr, buyer_reference: optStr, invoice_email: optStr,
    }),
    beforeWrite: (ctx, data, existing) => (existing ? data : { ...data, customer_number: `K${String(ctx.db.nextNumber("customer")).padStart(6, "0")}` }),
  },
];

export function registerResources(app: FastifyInstance, ctx: Ctx) {
  for (const r of RESOURCES) registerCrud(app, ctx, r);
}
