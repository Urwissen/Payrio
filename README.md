# Payrio

Payrio is a point of sale and back office platform for **hospitality** (restaurants, cafés, bars) and **retail** (shops, multi-location stores). One system covers table service, quick service, the kitchen, the shop floor, inventory, purchasing, customers, staff, reporting and German fiscal compliance (KassenSichV / TSE, DSFinV-K).

It runs as a single [Bun](https://bun.sh) server with an SQLite database and a browser app (PWA) that works on tablets, desktop tills and phones, including offline. It connects to online payments (Stripe, BTCPay, Coinbase Commerce), delivery platforms (Wolt, Glovo, Bolt Food, Uber Eats, Lieferando), web shops (own storefront, Shopify, WooCommerce, Shopware), accounting (DATEV, lexoffice) and the Georgian revenue service (RS.ge waybills).

---

## Contents

- [Quick start](#quick-start)
- [Demo logins](#demo-logins)
- [Features](#features)
- [Architecture](#architecture)
- [Configuration](#configuration)
- [Hardware](#hardware)
- [Fiscal compliance (Germany)](#fiscal-compliance-germany)
- [Development](#development)
- [Further docs](#further-docs)

---

## Quick start

Requirements: Bun 1.4 or newer (runtime, package manager and test runner; SQLite is built in as `bun:sqlite`).

```bash
bun install
bun run build   # build the browser app
bun run start   # API + web app on http://localhost:3000
```

On first start an empty database is filled with demo data (two locations: a bistro and a store). Set `PAYRIO_SEED=0` to start with an empty database, or run `bun run seed` to reset the demo data.

For development with hot reload:

```bash
bun run dev   # API on :3000 (bun --watch), web app on :5173 (Vite, proxies /api and /ws)
```

With Docker:

```bash
docker build -t payrio .
docker run -p 3000:3000 -v payrio-data:/app/data -e PAYRIO_JWT_SECRET=change-me payrio
```

## Demo logins

| Where | Login | Role |
| --- | --- | --- |
| Back office | `admin@payrio.local` / `payrio-admin` | Owner |
| Back office | `manager@payrio.local` / `payrio-manager` | Manager |
| Back office | `stock@payrio.local` / `payrio-stock` | Stock & purchasing |
| Back office | `accountant@payrio.local` / `payrio-accountant` | Accountant (English) |
| POS (PIN) | `1234` | Owner |
| POS (PIN) | `2222` | Manager |
| POS (PIN) | `1111` | Server (bistro) |
| POS (PIN) | `4444` | Cashier (store) |
| Kitchen display (PIN) | `3333` | Kitchen |
| POS (PIN) | `1337` | Bartender (Georgian) |
| Back office (PIN) | `6060` Stock, `1338` Accountant | |
| Team app `/team` (PIN) | `5555` Lea, `6666` Jonas, `7777` Ayla, `8888` Noah, `5678` Mia, `4545` Elif, `4747` Paul | Staff |

Each role gets its own workspace: a start screen at `/home` with the tasks it needs, and on phones a bottom tab bar. Owners see everything, other roles see their workspace first and all other permitted functions under **All functions**. The workspace can be set per role under **People → Roles**.

The app speaks **German, English and Georgian**. Every employee has a language (People), every location a receipt language (Setup → Locations), and guests can switch on every public page. Amounts use the location currency (EUR or GEL).

A device is assigned to a register or kitchen station once under **Device setup** (log in with a back office account). After that, staff sign in with their PIN.

Guest pages (no login), with ids from the back office:

- QR ordering at the table: `/t/<table-qr-token>` (print the codes under **Setup → Floor plan & QR**)
- Online shop for pickup and delivery: `/shop/<location-id>`
- Online table booking: `/book/<location-id>`
- Pay at the table (Split Pay) from the QR page; test checkouts run through `/pay/simulate/<id>` until a payment provider is set up
- Digital receipt `/receipt/<order-id>`, review page `/review/<token>`, newsletter opt-out `/unsubscribe/<customer-id>`
- Customer display for a second screen: `/display/<register-id>` (staff login)

## Features

### Hospitality
- **Floor plans** with rooms, drag-and-drop table editor, table shapes, live status (free, occupied, reserved, bill printed), waiting times and per-table totals.
- **Table service**: open tables, guests and seats, courses with hold and fire, notes, modifiers with min/max rules, open prices, transfer and merge tables, move items to a new check, park orders.
- **Quick service and takeaway** with eat-in/takeaway VAT switching (separate VAT rate and price per product).
- **Kitchen display (KDS)** per station with timers, rush flags, bumping single items or tickets, recall, recently ready list, sound on new tickets, "food ready" notifications to the POS.
- **Kitchen and bar printers** with routing per category or product, ESC/POS tickets with courses, modifiers and notes.
- **Split bills**: evenly, by seat, by items or by amounts; multiple payments per order.
- **Tips** with suggestions (percentages and round up), declared tips, **tip pool** distribution by hours and weight.
- **Service charge** per location for dine-in.
- **Reservations**: day and timeline view, automatic table suggestion (including table combinations), conflict detection, statuses from booked to seated and no-show, waitlist, walk-ins, online booking with time slots.
- **QR ordering at the table**: guests browse the menu, order (optionally straight to the kitchen), call staff, ask for water or the bill. Staff see calls live on the POS.
- **Online ordering** for pickup and delivery with order status for the guest, optional online payment and kitchen pacing (maximum orders per time slot).
- **Split Pay at the table**: guests pay the whole bill, their own items, an equal share or a custom amount, with tip, by card, wallet or crypto. Several guests can pay one bill in parallel.
- **Delivery platforms**: Wolt, Glovo, Bolt Food, Uber Eats and Lieferando orders arrive in a POS inbox and in the kitchen, with accept and reject, preparation time, menu sync, sold-out sync and "ready" status back to the platform.
- **WhatsApp, Telegram, phone and website chat**: an AI reservation agent books, moves and cancels tables for guests (DE/EN/KA) against capacity and forecast, purchase orders go to suppliers by WhatsApp, Telegram or e-mail with a confirmation page and their replies are read back into the order, the team gets notifications, everything in one inbox.
- **Reserve with Google** booking server, reservation reminders by e-mail or SMS.
- **Checklists** for opening, closing and HACCP with schedules and proof (measured value, initials, photo).
- **Bar tabs** with card pre-authorisation: open a tab with a limit, the card is reserved on the terminal (ZVT, SumUp, Stripe Terminal), the POS warns near the limit and the final amount is captured on close, unused reservations are released.
- **Youth protection**: products marked 16+ or 18+ ask for an ID check (optional date of birth) before they can be added; refusals and checks are logged.
- **Bottle deposit (Pfand)**: deposit items are added automatically with the drink, empties are taken back as negative lines with cash payout, deposits are excluded from discounts and service charge and exported with their own DSFinV-K business case types.
- **Entertainment receipts (Bewirtungsbeleg)** with occasion and guests, printed from any paid order.
- **Pickup board** (`/board/:locationId`) with "in preparation" and "ready" order numbers and a **digital menu board** (`/menu-board/:locationId`, optional rotation) for TVs.

### Cost control and team operations
- **Recipes with live food cost**: nested sub-recipes, trim loss, cost per dish from the current average purchase price, margin, food cost % against a target, suggested price for the target and price-increase alerts on goods receipt.
- **Menu engineering** (stars, plowhorses, puzzles, dogs) with a recommendation per dish.
- **Waste and shrinkage**: waste booked in two taps on a phone with reason, photo and employee; waste report with trend and tips; expected vs. counted stock after each stock count shows unexplained loss per item.
- **Loss prevention**: risk score per employee from voids after sending, discounts, refunds, no-sale drawer openings and cash differences, compared with the team and with your limits; automatic alerts (drawer opened often, refund of own sale without manager, large cash refunds, late voids, cash shortages, bar gaps) with review by a manager; **blind cash counts** (staff do not see the expected amount); **no-sale** drawer opening with reason and manager PIN; **bar reconciliation** between two counts (poured vs. sold, in bottles and pours); a tamper-evident **audit trail** (append-only, hash chain, verification); CSV export.
- **Control checks (four-eyes principle)**: random stock samples (valuable and theft-prone items more often) counted blind by someone else, re-checks of deliveries by a second person, unannounced cash audits and management audits with a checklist, photos and findings; deviations raise an alert and can be booked as stock correction.
- **Goods receiving** on phone or tablet: expected deliveries, scan with hand scanner or camera (barcode, SKU, supplier article number), count against the order (optionally blind), checks on arrival, core temperature against the product limits, best-before date and lot, damage photos, rejection with reason, price on the delivery note, signatures of driver and receiver; accepted goods are booked into stock, temperatures go into the HACCP log, differences become a **supplier claim** (e-mail, credit note tracking) and a supplier reliability score.
- **Automatic reorder**: order quantities from the consumption forecast (same weekdays of past weeks, recipe usage and waste), delivery time and order cycle, safety stock and full packs, capped at what can be used within the shelf life; cheapest supplier per item; daily run that creates drafts or e-mails orders to suppliers.
- **Market signals and recommended actions** (**Planning → Market & actions**): events nearby with expected visitors and distance (PredictHQ or Ticketmaster), school holidays (OpenHolidays), Google search trends (SerpApi) and food, drink and social media trends (Claude with web search). Events scale the day in the **forecast**, trends shift the expected quantities of the matching menu items in the **purchasing and prep needs**. From that come prioritised **recommendations** (staff, purchasing, menu, marketing, operations) with steps, reasons and revenue at stake that the team marks done or dismissed; events can be copied into the event planner. Without API keys a deterministic **simulator** shows demo data (marked "demo").
- **Social media planner** (**Planning → Social media**): post suggestions with caption, hashtags, image idea, channel, format (post, reel, story, carousel) and the best time (two hours before the peak) for own events, events nearby, holidays, weather, quiet days, trends linked to the menu and working content formats. Suggestions are taken over into a plan, edited, scheduled and published to Facebook and Instagram via the Meta Graph API (demo mode without a token; TikTok and Google are prepared for manual posting). The AI assistant knows the signals, recommendations and the plan.
- **Prep list** from the sales forecast to avoid overproduction.
- **Staff planner**: hourly need from the revenue forecast per position, automatic week plan that respects availability, leave, skills, contract and maximum hours, 11 h rest, 10 h per day and statutory breaks; open shifts, publishing with notifications, copy last week, live labour cost ratio against the target.
- **Leave, sick notes, availability and shift swaps** requested in the team app and approved by managers.
- **Check-in and check-out checklists** (health declaration, hygiene, handover); check-out is only possible once blocking lists are done. **Hand-washing reminders** during the shift, **HACCP** checks with limits and required corrective action, HACCP log and a team quality score.
- **Staff training** (`/learn`, **Staff → Training & HACCP**): onboarding courses with the rules for every area (house rules, service, bar, kitchen, shop and till, stock, management), **HACCP** basic training for everyone who works with food and HACCP for kitchen and stock, the **instruction under § 43 IfSG** (Germany, signed; by law at least every two years) and the health authority certificate; **interactive app tutorials** per role that walk through the real screens. Lessons and quizzes in German, English and Georgian, certificates with a public verification code. Courses are assigned by role and country with due dates and refreshers every six months (adjustable per course); reminders to staff and a daily digest to managers; overdue or expired HACCP/IfSG training **blocks the check-in** (exemptions up to 31 days). The dashboard shows the HACCP and IfSG quota towards 100 %, a matrix of employees and courses, external proof (photo of the certificate), revocation, a CSV evidence list for the food inspector, and own courses. In the demo, Noah (`8888`) and Paul (`4747`) are blocked until they finish HACCP.
- **Team app** (`/team`) for smartphones and tablets: check in and out, my shifts, tasks, requests, waste, prep list; **kiosk mode** (`/kiosk`) for self-ordering.

### Retail
- **Catalog** with categories, variants (matrix generator from attributes such as size and colour), barcodes (EAN/GTIN with check digit), PLU, SKUs, brands, weighted items, services, combos and recipes, images, allergens and tags, location prices.
- **Barcode scanning** (keyboard wedge scanners) including in-store EAN-13 labels with embedded price or weight (prefixes 21/22, 28/29) and gift card codes.
- **Multi-location inventory** with stock levels, reorder points, max stock, average cost, stock movements, waste, recipes deducting ingredients.
- **Purchase orders** and **suppliers** (supplier SKUs, pack sizes, lead times), automatic reorder suggestions, partial goods receipts.
- **Stock transfers** between locations (send and receive) and **stock counts** (scan to count, variance booking).
- **Serial numbers** captured on goods receipt and sale, with warranty dates and returns.
- **Returns and refunds** with reference to the original receipt, return to stock, refund to cash, card or store credit.
- **Quotes** that convert into a sale, **special orders** from suppliers, **repairs and service orders** with status history, **layaways** and **deposits**.
- **Supplier returns** with stock booking and credit tracking.
- **Invoice and delivery note import**: Claude reads a PDF or photo, matches the lines to products and books the goods receipt after review.
- **Lots and best-before dates**: lot number and date captured on goods receipt, stock is used first-expiry-first-out, expiry list, write-off of a lot and traceability from a lot to the orders that used it.
- **Bar count by weight**: open bottles are weighed during a stock count and converted to units from the full and empty weight.
- **Customer groups** with group discount, group prices per product and payment terms, for B2B and staff prices.
- **Labels** with EAN-13, EAN-8 or Code 128 barcodes, printed from the product list.
- **Web shop**: headless Storefront API for an own shop (catalogue, carts, checkout, customer accounts, subscriptions, sitemap and product feed), shipments with tracking, abandoned cart reminders; two-way sync with Shopify, WooCommerce and Shopware.
- **RS.ge waybills (Georgia)**: incoming waybills are imported and booked as goods receipt, outgoing waybills are created and closed.

### Shared
- **Payments**: cash (with change and denominations), card via ZVT terminals (TCP) or external terminals, gift cards, vouchers, house accounts with credit limits, loyalty points, QR code payments and payment links (Stripe), crypto (BTCPay Server, Coinbase Commerce).
- **Customers** with history, notes, allergies, marketing consent, **loyalty program** with tiers, points multipliers and tier discounts.
- **Gift cards**: sell, reload, redeem, block, balance check; card codes with a check character.
- **Discounts and promotions**: preset discounts, line and order discounts with manager approval, percent off, buy X get Y, bundle prices (menus), happy hour schedules.
- **Employees and roles** with fine-grained permissions, PINs, manager PIN overrides for voids, discounts and refunds, multi-location access.
- **Time clock** with breaks, German working time warnings (ArbZG), timesheets, labour cost, **shift planning**.
- **Multi-location** for everything: catalog availability and prices, stock, registers, printers, reports.
- **Reporting**: dashboard, revenue by hour/day/weekday, product mix, categories, ABC analysis, employees, payment methods, order types and channels, top customers, voids and discounts (loss prevention), kitchen times, labour cost, reservations, inventory value, VAT breakdown; CSV and Excel export for every report, drill-down to the orders behind a figure, saved reports sent by e-mail on a schedule, and questions about the figures answered by Claude.
- **Cash management**: opening float, deposits, withdrawals, tip payouts, X report, Z report (end of day) with denomination count and cash difference.
- **Receipts**: printed (ESC/POS), on screen, with fiscal QR code; reprints marked as copies.
- **Offline mode**: the app shell and catalog are cached by a service worker, new orders get client-side ids, all writes are queued with idempotency keys and replayed in order when the connection returns.
- **Realtime**: a WebSocket stream keeps the floor plan, KDS, reservations and order lists in sync between devices.
- **Audit log** of sensitive actions.
- **Marketing**: customer segments, e-mail and SMS campaigns, automations (birthday, win-back, welcome, after visit), review requests, Meta Conversions API.
- **Accounting**: DATEV booking batch export, daily revenue to lexoffice.
- **E-invoices**: invoices from orders or written by hand, credit notes, XRechnung 3.0 (CII) and ZUGFeRD/EN 16931 XML, sent by e-mail with the XML attached, open items and overdue list; incoming XRechnung, UBL and ZUGFeRD PDFs are read without AI and booked as goods receipt.
- **Payroll export**: monthly hours per employee with Sunday, holiday and night premiums according to § 3b EStG, export to DATEV LODAS or CSV; **sales commission** per product, category or employee.
- **Digital receipts** by e-mail or SMS, gift receipts without prices.
- **Developer platform**: REST API with API keys, signed outgoing webhooks for orders, products, stock, customers and reservations.
- **Countries**: Germany (VAT, TSE, DSFinV-K) and Georgia (VAT 18 %, GEL, RS.ge, no TSE).
- **German and English** UI (German default).

## Architecture

```
packages/core   Pure TypeScript domain logic shared by server and browser:
                money and rounding, VAT, pricing and promotions, splits and tips,
                loyalty, gift cards, barcodes, inventory, time clock, RBAC,
                receipt rendering (text and ESC/POS), offline queue, TSE interface,
                DSFinV-K export
apps/server     Fastify 5 API on Bun, SQLite (bun:sqlite), WebSocket events,
                fiscal providers (software TSE, fiskaly), ZVT card terminal client,
                print job queue, local print agent, background jobs,
                integrations (payments, delivery, shops, RS.ge, accounting, AI)
apps/web        React 19 + Vite PWA: POS, floor plan, KDS, reservations,
                back office, guest pages (QR ordering, online shop, booking)
```

More detail in [docs/architecture.md](docs/architecture.md).

## Configuration

Environment variables for the server:

| Variable | Default | Purpose |
| --- | --- | --- |
| `PORT` | `3000` | HTTP port |
| `HOST` | `0.0.0.0` | Bind address |
| `PAYRIO_DB` | `data/payrio.db` | SQLite database file |
| `PAYRIO_JWT_SECRET` | `dev-secret-change-me` | Secret for login tokens. **Required** when `NODE_ENV=production` |
| `PAYRIO_SEED` | `1` | Set to `0` to skip demo data on an empty database |
| `PAYRIO_DIRECT_PRINT` | off | `1` sends print jobs straight to network printers from the server |
| `PAYRIO_WEB_DIST` | `apps/web/dist` | Folder of the built web app served by the server |
| `PAYRIO_PUBLIC_URL` | `http://localhost:5173` | Public base URL used in links, payment redirects and webhook URLs |
| `PAYRIO_JOBS` | `1` | Set to `0` to turn off background jobs (outbox, webhooks, reminders, waybill polling…) |
| `PAYRIO_DEBUG` | off | `1` logs unexpected server errors to the console |

API keys and credentials for external services are entered in the back office under **Integrations**, not in environment variables. See [docs/integrations.md](docs/integrations.md).

Print agent (`bun run --filter @payrio/server print-agent`): `PAYRIO_URL`, `PAYRIO_EMAIL`, `PAYRIO_PASSWORD`, `PAYRIO_PRINT_INTERVAL_MS`.

## Hardware

- **Receipt, kitchen and bar printers**: any ESC/POS network printer (raw TCP, port 9100). Either the server prints directly (`PAYRIO_DIRECT_PRINT=1`) or the local print agent polls the job queue. Without a configured printer, jobs stay in the queue and can be previewed in the back office.
- **Card terminals**: ZVT over TCP (registration, authorisation, pre-authorisation and capture, status parsing), SumUp Solo through the SumUp Cloud API and Stripe Terminal readers driven from the server, configured per register under **Setup → Registers & terminals**. A simulator and an "external terminal" mode (amount typed on the terminal, payment confirmed on the POS) are included.
- **Barcode scanners**: USB or Bluetooth scanners in keyboard mode work everywhere in the POS and in stock counts.
- **Cash drawers**: opened through the receipt printer (ESC/POS pulse).

## Fiscal compliance (Germany)

Payrio implements the technical requirements of the KassenSichV:

- Every order is a TSE transaction (`Kassenbeleg-V1`), started with the first item and finished on payment or cancellation. Kitchen orders are signed as `Bestellung-V1`.
- Receipts carry the TSE data (transaction number, signature counter, start and end time, serial number, signature) and the QR code in the official `V0` format.
- If the TSE fails, the sale continues, the failure is recorded and the receipt says "TSE ausgefallen".
- Z reports close the business day per register; the **DSFinV-K** export (CSV files plus `index.xml`) is available as a ZIP for tax audits.

**Important:** the built-in *software TSE* is a simulation for development, demos and training. It is **not certified** and must not be used for real sales in Germany. For production, configure the certified cloud TSE **fiskaly SIGN DE** under **Setup → Fiscal**. Registers also need to be reported to the tax office. See [docs/fiscal.md](docs/fiscal.md).

## Development

```bash
bun test           # core unit tests + API end-to-end tests (bun:test)
bun run typecheck  # TypeScript in all packages
bun run build      # build the web app
```

Conventions:

- Money is always an integer number of cents.
- Prices are gross (VAT included); VAT ids follow DSFinV-K (1 = 19 %, 2 = 7 %, 3 = 10.7 %, 4 = 5.5 %, 5 = not taxable, 6 = exempt, 7 = not determinable).
- Database columns ending in `_json` are exposed without the suffix as parsed values; boolean columns are exposed as booleans.
- UI strings are written in English inside `t()`; translations live in `apps/web/src/i18n.de.ts`.

## Further docs

- [docs/architecture.md](docs/architecture.md): modules, data model, realtime, offline sync
- [docs/fiscal.md](docs/fiscal.md): TSE, receipts, DSFinV-K, going live in Germany
- [docs/planning.md](docs/planning.md): demand forecast, staffing and purchasing needs, event planning, AI business assistant
- [docs/api.md](docs/api.md): REST API overview
- [docs/integrations.md](docs/integrations.md): payments, Split Pay, crypto, delivery platforms, RS.ge, web shop, accounting, marketing, AI, webhooks
