import { DEFAULT_LOYALTY, DEFAULT_ROLES, generateInStoreEan } from "@payrio/core";
import { hashSecret } from "./auth.js";
import { createContext, Ctx, loadConfig } from "./context.js";
import { Row } from "./db/index.js";
import { SoftwareTse } from "./fiscal/software-tse.js";
import { moveStock } from "./services/inventory.js";
import { generateWeek, publishWeek } from "./services/staff.js";
import { recordExternal, seedCompletion, syncAssignments } from "./services/training.js";
import { weekStart } from "@payrio/core";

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
    for (const [key, r] of Object.entries(DEFAULT_ROLES)) roles[key] = db.insert<{ id: string }>("roles", { id: `role_${key}`, name: r.name, permissions: r.permissions, profile: r.profile }).id;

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
    emp("Nino", "Bar", "bartender", "1337", { location_ids: [bistro.id], language: "ka" });
    emp("Lena", "Lager", "stock", "6060", { email: "stock@payrio.local", password_hash: hashSecret("payrio-stock") });
    emp("Tamar", "Buchhaltung", "accountant", "1338", { email: "accountant@payrio.local", password_hash: hashSecret("payrio-accountant"), hourly_wage: 0, language: "en" });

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

    seedOperations(ctx, { bistro: bistro.id, store: store.id, roles, foodSupplier: foodSupplier.id, beef, bun, potato, burger, fries, mains, starters });
    seedBusiness(ctx, { bistro: bistro.id, beer, softDrinks, foodSupplier: foodSupplier.id, barStation: bar.id });
    seedControl(ctx, bistro.id);
    seedTraining(ctx);
  });
  // a published shift plan for the current week, generated from the forecast
  const bistroId = db.get<{ id: string }>("SELECT id FROM locations WHERE name = 'Payrio Bistro'")!.id;
  const monday = weekStart(new Date().toISOString().slice(0, 10));
  generateWeek(ctx, bistroId, monday);
  publishWeek(ctx, bistroId, monday);
  SoftwareTse.ensureDevice(db);
}

/**
 * Demo data for cost control and team operations: recipes with a sub-recipe, supplier
 * prices, staff with positions and availability, staffing rules and checklists for
 * check-in, check-out, hand washing, HACCP temperatures, opening and closing.
 */
function seedOperations(ctx: Ctx, ids: { bistro: string; store: string; roles: Record<string, string>; foodSupplier: string; beef: string; bun: string; potato: string; burger: string; fries: string; mains: string; starters: string }) {
  const { db } = ctx;
  const p = (name: string) => db.get<{ id: string }>("SELECT id FROM products WHERE name = ?", name)!.id;
  const ingredient = (name: string, unit: string, cost: number, reorderPoint: number, opening: number, packSize = 1) => {
    const id = db.insert<{ id: string }>("products", { name, category_id: ids.mains, kind: "ingredient", unit, cost, track_stock: true, reorder_point: reorderPoint, available_online: false, default_supplier_id: ids.foodSupplier, vat_in_house: 2, vat_takeaway: 2 }).id;
    db.run("INSERT INTO product_location_prices (product_id, location_id, price, available) VALUES (?, ?, 0, 0)", id, ids.store);
    db.run("INSERT INTO supplier_products (supplier_id, product_id, cost, pack_size) VALUES (?, ?, ?, ?)", ids.foodSupplier, id, cost, packSize);
    moveStock(ctx, { productId: id, locationId: ids.bistro, type: "receipt", quantity: opening, unitCost: cost, note: "Opening stock" });
    return id;
  };
  const cheddar = ingredient("Cheddar (Scheibe)", "Stück", 18, 60, 150, 50);
  const salad = ingredient("Eisbergsalat (kg)", "kg", 290, 2, 4, 1);
  const tomatoes = ingredient("Tomaten (kg)", "kg", 320, 5, 12, 5);
  const mayo = ingredient("Mayonnaise (kg)", "kg", 480, 2, 5, 5);
  const ketchup = ingredient("Ketchup (kg)", "kg", 360, 2, 5, 5);
  const oil = ingredient("Frittieröl (l)", "l", 260, 10, 20, 10);
  for (const [id, pack] of [[ids.beef, 2.5], [ids.bun, 24], [ids.potato, 10]] as const) {
    const cost = db.byId<{ cost: number }>("products", id)!.cost;
    db.run("INSERT INTO supplier_products (supplier_id, product_id, cost, pack_size) VALUES (?, ?, ?, ?)", ids.foodSupplier, id, cost, pack);
  }
  // sub-recipe: house burger sauce, made in batches (not a stock item itself)
  const sauce = db.insert<{ id: string }>("products", { name: "Burgersauce (kg, hausgemacht)", category_id: ids.mains, kind: "ingredient", unit: "kg", available_online: false, vat_in_house: 2, vat_takeaway: 2 }).id;
  db.run("INSERT INTO product_location_prices (product_id, location_id, price, available) VALUES (?, ?, 0, 0)", sauce, ids.store);
  const recipe = (productId: string, componentId: string, quantity: number, waste = 0) => db.insert("product_components", { product_id: productId, component_id: componentId, quantity, waste_percent: waste, kind: "recipe" });
  recipe(sauce, mayo, 0.6);
  recipe(sauce, ketchup, 0.4);
  recipe(ids.burger, cheddar, 1);
  recipe(ids.burger, salad, 0.03, 20);
  recipe(ids.burger, tomatoes, 0.04, 10);
  recipe(ids.burger, sauce, 0.03);
  recipe(ids.fries, oil, 0.05);
  recipe(p("Tomatensuppe"), tomatoes, 0.35, 10);
  recipe(p("Bruschetta"), tomatoes, 0.12, 10);

  // shelf life of perishables caps automatic orders (less spoilage)
  for (const [id, days] of [[ids.beef, 3], [ids.bun, 4], [salad, 4], [tomatoes, 6], [ids.potato, 21]] as const) db.run("UPDATE products SET shelf_life_days = ? WHERE id = ?", days, id);
  // a second, cheaper supplier for some items (price comparison on the order list)
  const market = db.insert<{ id: string }>("suppliers", { name: "Großmarkt Abholung", lead_time_days: 1, min_order_value: 5000 }).id;
  for (const [id, cost] of [[tomatoes, 280], [ketchup, 320], [cheddar, 16]] as const) db.run("INSERT INTO supplier_products (supplier_id, product_id, cost, pack_size) VALUES (?, ?, ?, 1)", market, id, cost);

  db.setSetting("food_cost", { targetPercent: 30, alertThresholdPercent: 5 });
  db.setSetting("reordering", { lookbackWeeks: 4, coverageDays: 2, safetyPercent: 20, autoRun: false, autoSend: false, runAt: "06:00", preferCheapest: false });

  // staff: positions, contract hours and a few more people for the shift plan
  const setEmp = (first: string, data: Row) => db.run(`UPDATE employees SET ${Object.keys(data).map((k) => `${k} = ?`).join(", ")} WHERE first_name = ?`, ...Object.values(data), first);
  setEmp("Maria", { positions_json: JSON.stringify(["Service", "Bar"]), contract_hours_week: 40, max_hours_week: 48, vacation_days_year: 28 });
  setEmp("Sam", { positions_json: JSON.stringify(["Service", "Bar"]), contract_hours_week: 30, max_hours_week: 40, vacation_days_year: 26, email: "sam@payrio.local" });
  setEmp("Chris", { positions_json: JSON.stringify(["Küche"]), contract_hours_week: 40, max_hours_week: 48, vacation_days_year: 26 });
  setEmp("Kim", { positions_json: JSON.stringify(["Kasse"]), contract_hours_week: 30, max_hours_week: 40, vacation_days_year: 26 });
  const more: [string, string, string, string, string[], number, number][] = [
    ["Lea", "Lindner", "server", "5555", ["Service"], 20, 1350],
    ["Jonas", "Becker", "bartender", "6666", ["Bar", "Service"], 25, 1400],
    ["Ayla", "Demir", "kitchen", "7777", ["Küche"], 35, 1550],
    ["Noah", "Wolf", "kitchen", "8888", ["Küche"], 12, 1300],
    ["Mia", "Krause", "server", "5678", ["Service"], 12, 1300],
    ["Elif", "Kaya", "server", "4545", ["Service"], 25, 1350],
    ["Paul", "Richter", "kitchen", "4747", ["Küche"], 30, 1500],
  ];
  for (const [first, last, role, pin, positions, hours, wage] of more) {
    db.insert("employees", { first_name: first, last_name: last, role_id: ids.roles[role], pin_hash: hashSecret(pin), hourly_wage: wage, location_ids: [ids.bistro], positions, contract_hours_week: hours, max_hours_week: Math.max(hours + 8, 12), vacation_days_year: 24 });
  }
  const empId = (first: string) => db.get<{ id: string }>("SELECT id FROM employees WHERE first_name = ?", first)!.id;
  // availability: students only evenings and weekends, Lea never on Mondays
  for (const wd of [1, 2, 3, 4, 5]) db.insert("employee_availability", { employee_id: empId("Mia"), weekday: wd, start_time: "17:00", end_time: "23:59", kind: "available" });
  db.insert("employee_availability", { employee_id: empId("Lea"), weekday: 1, kind: "unavailable", note: "Uni" });
  db.insert("employee_availability", { employee_id: empId("Noah"), weekday: 0, kind: "unavailable" });

  // checklists for quality and hygiene
  const list = (name: string, data: Row) => db.insert("task_lists", { name, location_id: ids.bistro, active: true, ...data });
  const item = (text: string, proof = "none", extra: Row = {}) => ({ id: crypto.randomUUID().slice(0, 8), text, proof, ...extra });
  list("Schichtbeginn (Check-in)", {
    run_on: "clock_in", category: "shift",
    items: [
      item("Ich bin gesund und frei von Symptomen ansteckender Krankheiten (IfSG § 42/43)", "signature", { hint: "Bei Durchfall, Erbrechen, Fieber oder infizierten Wunden: nicht arbeiten, Schichtleitung informieren." }),
      item("Saubere Arbeitskleidung, Haare zusammengebunden, Schmuck abgelegt"),
      item("Hände gewaschen und desinfiziert"),
      item("Tagesinfos und Allergene der Tageskarte gelesen"),
    ],
  });
  list("Schichtende (Check-out)", {
    run_on: "clock_out", category: "shift", blocking: true,
    items: [
      item("Arbeitsplatz gereinigt und desinfiziert"),
      item("Offene Lebensmittel abgedeckt, beschriftet und gekühlt"),
      item("Übergabe an die nächste Schicht (Notiz)", "signature"),
    ],
  });
  list("Händewaschen", { run_on: "interval", interval_minutes: 60, category: "hygiene", items: [item("Hände gewaschen und desinfiziert", "none", { hint: "30 Sekunden mit Seife, danach desinfizieren. Immer nach Pause, Toilette, rohem Fleisch und Müll." })] });
  list("HACCP Temperaturen", {
    category: "haccp", run_on: "schedule", schedule: { days: [0, 1, 2, 3, 4, 5, 6], time: "10:30" },
    items: [
      item("Kühlraum", "number", { min: 0, max: 7, unit: "°C" }),
      item("Tiefkühler", "number", { min: -25, max: -18, unit: "°C" }),
      item("Kühlschrank Bar", "number", { min: 0, max: 7, unit: "°C" }),
      item("Spülmaschine Nachspülen", "number", { min: 80, max: 95, unit: "°C" }),
      item("Fritteuse Ölqualität (TPM)", "number", { min: 0, max: 24, unit: "%" }),
    ],
  });
  list("Öffnung", { category: "opening", run_on: "schedule", schedule: { days: [0, 1, 2, 3, 4, 5, 6], time: "10:45" }, items: [item("Gastraum und Toiletten kontrolliert"), item("Mise en place vollständig"), item("Kasse und Kartenterminal geprüft"), item("Wareneingang kontrolliert (Temperatur, MHD)", "photo")] });
  list("Schließung", { category: "closing", run_on: "schedule", schedule: { days: [0, 1, 2, 3, 4, 5, 6], time: "22:30" }, items: [item("Küche gereinigt (Reinigungsplan)"), item("Kühlraum Temperatur", "number", { min: 0, max: 7, unit: "°C" }), item("Müll entsorgt"), item("Fenster, Türen, Herd und Fritteuse aus", "signature")] });
}

// CLI: `pnpm seed` resets nothing, only seeds an empty database
if (import.meta.url === `file://${process.argv[1]}`) {
  const ctx = createContext(loadConfig());
  console.log(seedIfEmpty(ctx) ? "Demo data created." : "Database already contains data, nothing to do.");
}

/**
 * Demo data for bar and business features: deposit items and bottled drinks with Pfand,
 * age-restricted drinks, a spirit counted by bottle weight, lot-tracked fresh milk with
 * best-before dates, customer groups with prices, personnel numbers and invoice details.
 */
function seedBusiness(ctx: Ctx, ids: { bistro: string; beer: string; softDrinks: string; foodSupplier: string; barStation: string }) {
  const { db } = ctx;
  const deposit = (name: string, price: number) => db.insert<{ id: string }>("products", { name, price, is_deposit: true, vat_in_house: 1, vat_takeaway: 1, available_online: false, kind: "service" }).id;
  const bottleDeposit = deposit("Pfand Mehrwegflasche", 8);
  deposit("Pfand Bierkasten", 150);
  deposit("Pfand Mehrwegbecher", 100);
  const drink = { vat_in_house: 1, vat_takeaway: 1, kitchen_station_id: ids.barStation };
  db.insert("products", { name: "Helles 0,5l Flasche", category_id: ids.beer, price: 450, cost: 95, min_age: 16, deposit_product_id: bottleDeposit, ...drink });
  db.insert("products", { name: "Gin Tonic", category_id: ids.beer, price: 950, cost: 210, min_age: 18, ...drink });
  db.insert("products", { name: "Limonade 0,33l Flasche", category_id: ids.softDrinks, price: 380, cost: 55, deposit_product_id: bottleDeposit, ...drink });
  // spirit bottle for the bar count by weight (0,7 l bottle: 1150 g full, 450 g empty)
  const gin = db.insert<{ id: string }>("products", { name: "London Dry Gin 0,7l", kind: "ingredient", unit: "Flasche", price: 0, cost: 1890, track_stock: true, full_weight_g: 1150, empty_weight_g: 450, available_online: false });
  moveStock(ctx, { productId: gin.id, locationId: ids.bistro, type: "receipt", quantity: 6, unitCost: 1890, note: "Opening stock" });
  // fresh milk with lots and best-before dates
  const milk = db.insert<{ id: string }>("products", { name: "Frischmilch 1l", kind: "ingredient", unit: "l", price: 0, cost: 119, track_stock: true, track_lots: true, shelf_life_days: 10, available_online: false, default_supplier_id: ids.foodSupplier });
  const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  moveStock(ctx, { productId: milk.id, locationId: ids.bistro, type: "receipt", quantity: 6, unitCost: 119, lotNumber: "L-4711", bestBefore: day(1), note: "Opening stock" });
  moveStock(ctx, { productId: milk.id, locationId: ids.bistro, type: "receipt", quantity: 12, unitCost: 119, lotNumber: "L-4790", bestBefore: day(8), note: "Opening stock" });
  // customer groups
  const business = db.insert<{ id: string }>("customer_groups", { name: "Firmenkunden", discount_percent: 0, payment_terms_days: 14 });
  db.insert("customer_groups", { name: "Personal", discount_percent: 50, payment_terms_days: 0 });
  const espresso = db.get<{ id: string }>("SELECT id FROM products WHERE name = 'Espresso'");
  if (espresso) db.run("INSERT INTO customer_group_prices (group_id, product_id, price) VALUES (?, ?, ?)", business.id, espresso.id, 220);
  db.insert("customers", { customer_number: "K000004", company: "Eventagentur Nord GmbH", first_name: "Sara", last_name: "Nord", email: "buchhaltung@eventagentur-nord.example", street: "Hafenstraße 12", zip: "20457", city: "Hamburg", country: "DE", vat_id: "DE811111111", group_id: business.id, buyer_reference: "PO-2026-118", credit_limit: 500_000 });
  db.run("INSERT OR REPLACE INTO counters (name, value) VALUES ('customer', 4)");
  // personnel numbers for the payroll export, invoice settings
  db.all<{ id: string }>("SELECT id FROM employees ORDER BY created_at, first_name").forEach((e, i) => db.run("UPDATE employees SET personnel_number = ? WHERE id = ?", String(1001 + i), e.id));
  db.setSetting("company", { ...db.getSetting<Record<string, unknown>>("company", {}), email: "rechnung@payrio.example", phone: "030 1234567" });
  db.setSetting("integration.einvoice", { iban: "DE02120300000000202051", bic: "BYLADEM1001", contactName: "Buchhaltung", paymentTermsDays: 14, prefix: "RE", profile: "xrechnung" });
}

/**
 * Demo data for goods receiving and loss prevention: storage temperatures checked on delivery,
 * bottle and pour sizes for the bar reconciliation, and a drinks delivery expected today.
 */
function seedControl(ctx: Ctx, bistro: string) {
  const { db } = ctx;
  const chilled = ["Rinderhack (kg)", "Cheddar (Scheibe)", "Eisbergsalat (kg)", "Mayonnaise (kg)", "Frischmilch 1l"];
  for (const name of chilled) db.run("UPDATE products SET storage_temp_min = 0, storage_temp_max = ? WHERE name = ?", name.startsWith("Rinderhack") ? 4 : 7, name);
  db.run("UPDATE products SET bottle_ml = 700, pour_ml = 40, barcode = '5000289020701' WHERE name = 'London Dry Gin 0,7l'");
  const supplier = db.insert<{ id: string }>("suppliers", { name: "Getränke Kontor", email: "auftrag@getraenke-kontor.example", lead_time_days: 2 });
  const gin = db.get<{ id: string }>("SELECT id FROM products WHERE name = 'London Dry Gin 0,7l'")!.id;
  const cream = db.insert<{ id: string }>("products", {
    name: "Sahne 30 % 1l", kind: "ingredient", unit: "l", price: 0, cost: 349, track_stock: true, track_lots: true, shelf_life_days: 14, barcode: "4008452011005",
    storage_temp_min: 0, storage_temp_max: 7, available_online: false, vat_in_house: 2, vat_takeaway: 2,
  }).id;
  db.run("INSERT INTO supplier_products (supplier_id, product_id, supplier_sku, cost, pack_size) VALUES (?, ?, 'GK-1001', 1890, 6), (?, ?, 'GK-2040', 349, 6)", supplier.id, gin, supplier.id, cream);
  const number = `PO-${String(db.nextNumber("purchase_order")).padStart(5, "0")}`;
  const po = db.insert<{ id: string }>("purchase_orders", {
    number, supplier_id: supplier.id, location_id: bistro, status: "ordered", ordered_at: new Date().toISOString(), expected_at: new Date().toISOString().slice(0, 10), notes: "Demo delivery",
  });
  db.insert("purchase_order_lines", { purchase_order_id: po.id, product_id: gin, quantity: 6, unit_cost: 1890 });
  db.insert("purchase_order_lines", { purchase_order_id: po.id, product_id: cream, quantity: 12, unit_cost: 349 });
}

/**
 * Demo training records: most of the team has valid HACCP, IfSG and area rules; Mia is new
 * (courses due), Noah's HACCP certificate has expired and Paul's onboarding is overdue, so both
 * are blocked at check-in; Elif's IfSG instruction runs out soon.
 */
function seedTraining(ctx: Ctx) {
  const { db } = ctx;
  const id = (first: string) => db.get<{ id: string }>("SELECT id FROM employees WHERE first_name = ?", first)!.id;
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const owner = id("Alex");
  syncAssignments(ctx);
  const team: [string, number][] = [["Alex", 100], ["Maria", 80], ["Sam", 120], ["Kim", 90], ["Chris", 60], ["Nino", 75], ["Lena", 110], ["Lea", 40], ["Jonas", 130], ["Ayla", 30], ["Elif", 95]];
  for (const [first, days] of team) {
    const e = id(first);
    const keys = db.all<{ key: string }>("SELECT c.key FROM training_assignments a JOIN training_courses c ON c.id = a.course_id WHERE a.employee_id = ?", e).map((r) => r.key);
    for (const key of keys) {
      if (key === "ifsg-certificate") recordExternal(ctx, owner, { employeeId: e, courseId: "crs_ifsg-certificate", issuedAt: ago(days + 400), issuer: "Gesundheitsamt Berlin-Mitte", note: "Bescheinigung liegt im Personalordner" });
      else if (key === "ifsg-43") seedCompletion(ctx, e, key, first === "Elif" ? ago(165) : ago(days), 100);
      else if (key.startsWith("app-") && days < 60) continue;
      else seedCompletion(ctx, e, key, ago(Math.min(days + (key.length % 7), 140)), key === "haccp-basic" ? 90 : 100);
    }
  }
  // Noah: HACCP from seven months ago has expired; Paul: started, never finished, overdue
  const noah = id("Noah");
  recordExternal(ctx, owner, { employeeId: noah, courseId: "crs_ifsg-certificate", issuedAt: ago(500), issuer: "Gesundheitsamt Berlin-Mitte" });
  seedCompletion(ctx, noah, "haccp-basic", ago(200), 80);
  seedCompletion(ctx, noah, "ifsg-43", ago(60));
  const paul = id("Paul");
  db.run("UPDATE training_assignments SET due_at = ?, started_at = ?, progress_json = '[\"what\",\"hygiene\"]' WHERE employee_id = ? AND course_id = 'crs_haccp-basic'", ago(5), ago(9), paul);
  db.run("UPDATE training_assignments SET due_at = ? WHERE employee_id = ? AND course_id IN ('crs_ifsg-certificate', 'crs_rules-general')", ago(2), paul);
}
