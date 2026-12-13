import { DEFAULT_LOYALTY, DEFAULT_ROLES, generateInStoreEan } from "@payrio/core";
import { hashSecret } from "./auth.js";
import { createContext, Ctx, loadConfig } from "./context.js";
import { Row } from "./db/index.js";
import { SoftwareTse } from "./fiscal/software-tse.js";
import { moveStock } from "./services/inventory.js";

/**
 * Demo data: one restaurant and one retail store with catalog, floor plan, staff and stock.
 *
 * Logins:
 *   Back office: admin@payrio.local / payrio-admin
 *   POS PINs:    1234 owner, 2222 manager, 1111 server, 4444 cashier, 3333 kitchen
 */
export function seedIfEmpty(ctx: Ctx) {
  if (ctx.db.get("SELECT id FROM locations LIMIT 1")) return false;
  seed(ctx);
  return true;
}

export function seed(ctx: Ctx) {
  const { db } = ctx;
  db.tx(() => {
    db.setSetting("company", { name: "Payrio Demo GmbH", street: "Torstraße 1", zip: "10119", city: "Berlin", taxNumber: "30/123/45678", vatId: "DE123456789", footer: ["Vielen Dank für Ihren Besuch!", "www.payrio.example"] });
    db.setSetting("loyalty", DEFAULT_LOYALTY);
    db.setSetting("online_ordering", { autoSend: true, allowPayAtTable: false });
    db.setSetting("reservations", { slotMinutes: 30, durationMinutes: 120, from: "11:30", to: "21:30", maxPartySize: 12 });
    db.setSetting("fiscal", { provider: "software" });

    const roles: Record<string, string> = {};
    for (const [key, r] of Object.entries(DEFAULT_ROLES)) roles[key] = db.insert<{ id: string }>("roles", { id: `role_${key}`, name: r.name, permissions: r.permissions }).id;

    const bistro = db.insert<Row & { id: string }>("locations", { name: "Payrio Bistro", kind: "hospitality", street: "Torstraße 1", zip: "10119", city: "Berlin", phone: "030 1234567", vat_id: "DE123456789", tax_number: "30/123/45678" });
    const store = db.insert<Row & { id: string }>("locations", { name: "Payrio Store", kind: "retail", street: "Kastanienallee 20", zip: "10435", city: "Berlin", phone: "030 7654321", vat_id: "DE123456789", tax_number: "30/123/45678" });

    const receiptPrinter = db.insert<{ id: string }>("printers", { location_id: bistro.id, name: "Bon-Drucker Theke", kind: "receipt", host: "192.168.1.50" });
    const kitchenPrinter = db.insert<{ id: string }>("printers", { location_id: bistro.id, name: "Küchendrucker", kind: "kitchen", host: "192.168.1.51" });
    const barPrinter = db.insert<{ id: string }>("printers", { location_id: bistro.id, name: "Bardrucker", kind: "bar", host: "192.168.1.52" });
    const storePrinter = db.insert<{ id: string }>("printers", { location_id: store.id, name: "Bon-Drucker Kasse", kind: "receipt", host: "192.168.2.50" });

    db.insert("registers", { id: "reg_bistro_1", location_id: bistro.id, name: "Theke", serial: "PAYRIO-BISTRO-01", receipt_printer_id: receiptPrinter.id, mode: "hospitality" });
    db.insert("registers", { id: "reg_bistro_2", location_id: bistro.id, name: "Handheld Service", serial: "PAYRIO-BISTRO-02", receipt_printer_id: receiptPrinter.id, mode: "hospitality" });
    db.insert("registers", { id: "reg_store_1", location_id: store.id, name: "Kasse 1", serial: "PAYRIO-STORE-01", receipt_printer_id: storePrinter.id, mode: "retail" });

    const kitchen = db.insert<{ id: string }>("kitchen_stations", { location_id: bistro.id, name: "Küche", printer_id: kitchenPrinter.id, color: "#e76f51", sort: 1 });
    const bar = db.insert<{ id: string }>("kitchen_stations", { location_id: bistro.id, name: "Bar", printer_id: barPrinter.id, color: "#2a9d8f", sort: 2 });

    const emp = (first: string, last: string, role: string, pin: string, extra: Row = {}) =>
      db.insert("employees", { first_name: first, last_name: last, role_id: roles[role], pin_hash: hashSecret(pin), hourly_wage: 1450, ...extra });
    emp("Alex", "Owner", "owner", "1234", { email: "admin@payrio.local", password_hash: hashSecret("payrio-admin"), hourly_wage: 0 });
    emp("Maria", "Manager", "manager", "2222", { email: "manager@payrio.local", password_hash: hashSecret("payrio-manager"), hourly_wage: 2200 });
    emp("Sam", "Service", "server", "1111", { location_ids: [bistro.id] });
    emp("Kim", "Kasse", "cashier", "4444", { location_ids: [store.id] });
    emp("Chris", "Koch", "kitchen", "3333", { location_ids: [bistro.id], tip_weight: 0.5 });

    // ---- Hospitality catalog ----
    const cat = (name: string, color: string, sort: number, extra: Row = {}) => db.insert<{ id: string }>("categories", { name, color, sort, ...extra }).id;
    const starters = cat("Vorspeisen", "#f4a261", 1, { kitchen_station_id: kitchen.id, default_course: 1 });
    const mains = cat("Hauptgerichte", "#e76f51", 2, { kitchen_station_id: kitchen.id, default_course: 2 });
    const desserts = cat("Desserts", "#e9c46a", 3, { kitchen_station_id: kitchen.id, default_course: 3 });
    const softDrinks = cat("Alkoholfrei", "#2a9d8f", 4, { kitchen_station_id: bar.id });
    const beer = cat("Bier & Wein", "#264653", 5, { kitchen_station_id: bar.id });
    const coffee = cat("Kaffee", "#8d6e63", 6, { kitchen_station_id: bar.id });
    const vouchers = cat("Gutscheine", "#6c757d", 20, { visible_online: false });

    const food = { vat_in_house: 2, vat_takeaway: 2 };
    const drink = { vat_in_house: 1, vat_takeaway: 1 };
    const prod = (name: string, category_id: string, price: number, extra: Row = {}) => db.insert<{ id: string }>("products", { name, category_id, price, ...food, ...extra }).id;

    // ingredients with stock (recipe based inventory)
    const beef = prod("Rinderhack (kg)", mains, 0, { kind: "ingredient", unit: "kg", cost: 1190, track_stock: true, reorder_point: 5, available_online: false });
    const bun = prod("Brioche Bun", mains, 0, { kind: "ingredient", unit: "Stück", cost: 45, track_stock: true, reorder_point: 40, available_online: false });
    const potato = prod("Kartoffeln (kg)", mains, 0, { kind: "ingredient", unit: "kg", cost: 150, track_stock: true, reorder_point: 10, available_online: false });

    prod("Tomatensuppe", starters, 690, { cost: 120, allergens: ["Sellerie"], tags: ["vegan"] });
    prod("Bruschetta", starters, 790, { cost: 150, allergens: ["Gluten"] });
    const burger = prod("Payrio Burger", mains, 1490, { cost: 380, allergens: ["Gluten", "Milch", "Senf"], prep_minutes: 12 });
    prod("Wiener Schnitzel", mains, 2190, { cost: 520, allergens: ["Gluten", "Ei"] });
    prod("Gemüse-Curry", mains, 1390, { cost: 260, tags: ["vegan"] });
    const fries = prod("Pommes Frites", mains, 450, { cost: 60 });
    prod("Tagesgericht", mains, 0, { open_price: true });
    prod("Apfelstrudel", desserts, 690, { cost: 130, allergens: ["Gluten", "Milch"] });
    prod("Mousse au Chocolat", desserts, 750, { cost: 140, allergens: ["Milch", "Ei"] });

    prod("Cola 0,33l", softDrinks, 390, { ...drink, cost: 60, takeaway_price: 350, track_stock: true, reorder_point: 48 });
    prod("Apfelschorle 0,4l", softDrinks, 420, { ...drink, cost: 50 });
    prod("Mineralwasser 0,75l", softDrinks, 650, { ...drink, cost: 80 });
    const pils = prod("Pils vom Fass 0,4l", beer, 480, { ...drink, cost: 90 });
    prod("Hauswein rot 0,2l", beer, 620, { ...drink, cost: 120 });
    prod("Cappuccino", coffee, 390, { ...drink, vat_in_house: 1, vat_takeaway: 1, cost: 45 });
    prod("Espresso", coffee, 250, { ...drink, cost: 30 });

    prod("Geschenkgutschein", vouchers, 0, { kind: "gift_card", vat_in_house: 5, vat_takeaway: 5, available_online: false, kitchen_station_id: null });

    db.insert("product_components", { product_id: burger, component_id: beef, quantity: 0.18, waste_percent: 5, kind: "recipe" });
    db.insert("product_components", { product_id: burger, component_id: bun, quantity: 1, kind: "recipe" });
    db.insert("product_components", { product_id: fries, component_id: potato, quantity: 0.25, waste_percent: 10, kind: "recipe" });

    const doneness = db.insert<{ id: string }>("modifier_groups", { name: "Garstufe", min_select: 1, max_select: 1, sort: 1 });
    for (const [i, n] of ["rare", "medium", "well done"].entries()) db.insert("modifiers", { group_id: doneness.id, name: n, sort: i, is_default: n === "medium" });
    const extras = db.insert<{ id: string }>("modifier_groups", { name: "Extras", min_select: 0, max_select: 5, sort: 2 });
    db.insert("modifiers", { group_id: extras.id, name: "Extra Käse", price: 100 });
    db.insert("modifiers", { group_id: extras.id, name: "Bacon", price: 150 });
    db.insert("modifiers", { group_id: extras.id, name: "Ohne Zwiebeln", price: 0 });
    db.insert("modifiers", { group_id: extras.id, name: "Pommes dazu", price: 350, product_id: fries });
    db.run("INSERT INTO product_modifier_groups (product_id, group_id, sort) VALUES (?, ?, 0), (?, ?, 1)", burger, doneness.id, burger, extras.id);
    const size = db.insert<{ id: string }>("modifier_groups", { name: "Größe", min_select: 0, max_select: 1, sort: 3 });
    db.insert("modifiers", { group_id: size.id, name: "0,5l", price: 120 });
    db.run("INSERT INTO product_modifier_groups (product_id, group_id, sort) VALUES (?, ?, 0)", pils, size.id);

    db.insert("promotions", { name: "Happy Hour Bier", rule: { type: "percent_off", percent: 30, categoryIds: [beer], schedule: { weekdays: [1, 2, 3, 4, 5], from: "17:00", to: "19:00" } }, location_ids: [bistro.id] });
    db.insert("preset_discounts", { name: "Mitarbeiter 20 %", type: "percent", value: 20, requires_manager: true });
    db.insert("preset_discounts", { name: "Stammgast 10 %", type: "percent", value: 10 });

    // Floor plan
    const floor = db.insert<{ id: string }>("floors", { location_id: bistro.id, name: "Gastraum", sort: 1 });
    const terrace = db.insert<{ id: string }>("floors", { location_id: bistro.id, name: "Terrasse", sort: 2 });
    const tbl = (floor_id: string, name: string, seats: number, x: number, y: number, shape = "square", w = 90, h = 90) =>
      db.insert("tables", { floor_id, name, seats, x, y, shape, w, h, qr_token: `qr-${name.toLowerCase().replace(/\s+/g, "")}-${Math.random().toString(36).slice(2, 8)}` });
    [1, 2, 3, 4].forEach((n, i) => tbl(floor.id, `${n}`, 2, 60 + i * 140, 60, "round", 80, 80));
    [5, 6, 7].forEach((n, i) => tbl(floor.id, `${n}`, 4, 60 + i * 180, 230));
    tbl(floor.id, "8", 8, 60, 400, "rect", 260, 100);
    tbl(floor.id, "Bar", 6, 420, 420, "bar", 300, 60);
    [10, 11, 12].forEach((n, i) => tbl(terrace.id, `T${n}`, 4, 60 + i * 180, 80));

    // ---- Retail catalog ----
    const apparel = cat("Bekleidung", "#6d597a", 10);
    const electronics = cat("Elektronik", "#355070", 11);
    const deli = cat("Feinkost", "#b56576", 12);
    const supplier = db.insert<{ id: string }>("suppliers", { name: "Textil Großhandel Nord", contact_name: "Frau Weber", email: "order@textil-nord.example", phone: "040 111222", lead_time_days: 5, customer_number: "PAY-778" });
    const techSupplier = db.insert<{ id: string }>("suppliers", { name: "TechDistri GmbH", email: "sales@techdistri.example", lead_time_days: 2 });
    const foodSupplier = db.insert<{ id: string }>("suppliers", { name: "Frischemarkt Berlin", email: "bestellung@frischemarkt.example", lead_time_days: 1 });
    for (const id of [beef, bun, potato]) db.run("UPDATE products SET default_supplier_id = ? WHERE id = ?", foodSupplier.id, id);

    const retail = { vat_in_house: 1, vat_takeaway: 1, track_stock: true, available_online: false };
    const shirt = db.insert<{ id: string; price: number }>("products", { name: "Payrio T-Shirt", category_id: apparel, price: 2490, cost: 800, sku: "TS", brand: "Payrio", ...retail, default_supplier_id: supplier.id });
    let ean = 1;
    for (const s of ["S", "M", "L", "XL"])
      for (const c of ["Schwarz", "Weiß"]) {
        const v = db.insert<{ id: string }>("products", {
          name: `Payrio T-Shirt ${s} / ${c}`, kind: "variant", parent_id: shirt.id, category_id: apparel, price: 2490, cost: 800, sku: `TS-${s}-${c.toUpperCase()}`,
          barcode: generateInStoreEan(ean++), attributes: { Größe: s, Farbe: c }, ...retail, reorder_point: 3, max_stock: 20, default_supplier_id: supplier.id,
        });
        db.run("INSERT INTO supplier_products (supplier_id, product_id, supplier_sku, cost, pack_size) VALUES (?, ?, ?, 800, 5)", supplier.id, v.id, `TN-${s}-${c}`);
      }
    db.run("UPDATE products SET track_stock = 0 WHERE id = ?", shirt.id);
    const headphones = db.insert<{ id: string }>("products", { name: "Bluetooth Kopfhörer X1", category_id: electronics, price: 12900, cost: 6500, sku: "BT-X1", barcode: "4006381333931", brand: "Sonora", serial_tracking: true, ...retail, reorder_point: 2, default_supplier_id: techSupplier.id });
    db.insert("products", { name: "USB-C Ladekabel 1m", category_id: electronics, price: 1490, cost: 300, sku: "USBC-1M", barcode: generateInStoreEan(100), ...retail, reorder_point: 10, default_supplier_id: techSupplier.id });
    const cheese = db.insert<{ id: string }>("products", { name: "Bergkäse (kg)", kind: "weighted", category_id: deli, price: 2980, cost: 1500, plu: "12345", unit: "kg", vat_in_house: 2, vat_takeaway: 2, track_stock: true, available_online: false });
    db.insert("products", { name: "Olivenöl 0,5l", category_id: deli, price: 1190, cost: 550, sku: "OIL-05", barcode: generateInStoreEan(101), vat_in_house: 2, vat_takeaway: 2, track_stock: true, available_online: false, reorder_point: 6 });

    // Location assortment: retail goods only in the store, food and drinks only in the bistro (gift cards everywhere).
    const retailCats = [apparel, electronics, deli];
    for (const p of db.all<{ id: string; price: number; category_id: string | null; kind: string }>("SELECT id, price, category_id, kind FROM products")) {
      if (p.kind === "gift_card") continue;
      const hiddenAt = retailCats.includes(p.category_id ?? "") ? bistro.id : store.id;
      db.run("INSERT INTO product_location_prices (product_id, location_id, price, available) VALUES (?, ?, ?, 0)", p.id, hiddenAt, p.price);
    }

    // Opening stock
    const stockUp = (productId: string, locationId: string, qty: number, cost: number) => moveStock(ctx, { productId, locationId, type: "receipt", quantity: qty, unitCost: cost, note: "Opening stock" });
    for (const v of db.all<{ id: string }>("SELECT id FROM products WHERE parent_id = ?", shirt.id)) stockUp(v.id, store.id, 8, 800);
    stockUp(cheese.id, store.id, 6.5, 1500);
    for (const p of db.all<{ id: string; cost: number }>("SELECT id, cost FROM products WHERE category_id IN (?, ?) AND parent_id IS NULL AND track_stock = 1 AND serial_tracking = 0", electronics, deli)) stockUp(p.id, store.id, 25, p.cost);
    for (const s of ["SN-X1-0001", "SN-X1-0002", "SN-X1-0003"]) db.insert("serial_numbers", { product_id: headphones.id, serial: s, location_id: store.id, received_at: new Date().toISOString() });
    stockUp(headphones.id, store.id, 3, 6500);
    stockUp(beef, bistro.id, 12, 1190);
    stockUp(bun, bistro.id, 120, 45);
    stockUp(potato, bistro.id, 40, 150);
    for (const p of db.all<{ id: string; cost: number }>("SELECT id, cost FROM products WHERE category_id = ? AND track_stock = 1", softDrinks)) stockUp(p.id, bistro.id, 96, p.cost);

    // Customers
    // web shop: a few retail products are sold online as well
    db.run("UPDATE products SET available_online = 1, slug = lower(replace(replace(sku, '_', '-'), ' ', '-')) WHERE sku IN ('USBC-1M', 'OIL-05') OR parent_id = ? OR id = ?", shirt.id, shirt.id);
    db.insert("customers", { customer_number: "K000001", first_name: "Julia", last_name: "Schneider", email: "julia@example.com", phone: "0170 1234567", loyalty_points: 340, lifetime_spend: 61_000, visit_count: 23, allergies: "Nüsse", marketing_opt_in: true });
    db.insert("customers", { customer_number: "K000002", company: "Agentur Blau GmbH", first_name: "Tom", last_name: "Blau", email: "office@agentur-blau.example", credit_limit: 100_000, vat_id: "DE987654321" });
    db.insert("customers", { customer_number: "K000003", first_name: "Lena", last_name: "Fischer", phone: "0151 7654321", loyalty_points: 1200, lifetime_spend: 250_000, visit_count: 80 });
    db.run("UPDATE counters SET value = 3 WHERE name = 'customer'");
    db.run("INSERT OR REPLACE INTO counters (name, value) VALUES ('customer', 3)");
  });
  SoftwareTse.ensureDevice(db);
}

// CLI: `pnpm seed` resets nothing, only seeds an empty database
if (import.meta.url === `file://${process.argv[1]}`) {
  const ctx = createContext(loadConfig());
  console.log(seedIfEmpty(ctx) ? "Demo data created." : "Database already contains data, nothing to do.");
}
