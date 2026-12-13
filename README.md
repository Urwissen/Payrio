# Payrio

Payrio is a point of sale and back office platform for **hospitality** (restaurants, cafés, bars) and **retail** (shops, multi-location stores). One system covers table service, quick service, the kitchen, the shop floor, inventory, purchasing, customers, staff, reporting and German fiscal compliance (KassenSichV / TSE, DSFinV-K).

It runs as a single Node.js server with an SQLite database and a browser app (PWA) that works on tablets, desktop tills and phones, including offline.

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

Requirements: Node.js 22.13 or newer (uses the built-in `node:sqlite`) and pnpm 10.

```bash
pnpm install
pnpm --filter @payrio/web build   # build the browser app
pnpm start                        # API + web app on http://localhost:3000
```

On first start an empty database is filled with demo data (two locations: a bistro and a store). Set `PAYRIO_SEED=0` to start with an empty database, or run `pnpm seed` to reset the demo data.

For development with hot reload:

```bash
pnpm dev   # API on :3000 (tsx watch), web app on :5173 (Vite, proxies /api and /ws)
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
| POS (PIN) | `1234` | Owner |
| POS (PIN) | `2222` | Manager |
| POS (PIN) | `1111` | Server (bistro) |
| POS (PIN) | `4444` | Cashier (store) |
| Kitchen display (PIN) | `3333` | Kitchen |

A device is assigned to a register or kitchen station once under **Device setup** (log in with a back office account). After that, staff sign in with their PIN.

Guest pages (no login), with ids from the back office:

- QR ordering at the table: `/t/<table-qr-token>` (print the codes under **Setup → Floor plan & QR**)
- Online shop for pickup and delivery: `/shop/<location-id>`
- Online table booking: `/book/<location-id>`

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
- **Online ordering** for pickup and delivery with order status for the guest.

### Retail
- **Catalog** with categories, variants (matrix generator from attributes such as size and colour), barcodes (EAN/GTIN with check digit), PLU, SKUs, brands, weighted items, services, combos and recipes, images, allergens and tags, location prices.
- **Barcode scanning** (keyboard wedge scanners) including in-store EAN-13 labels with embedded price or weight (prefixes 21/22, 28/29) and gift card codes.
- **Multi-location inventory** with stock levels, reorder points, max stock, average cost, stock movements, waste, recipes deducting ingredients.
- **Purchase orders** and **suppliers** (supplier SKUs, pack sizes, lead times), automatic reorder suggestions, partial goods receipts.
- **Stock transfers** between locations (send and receive) and **stock counts** (scan to count, variance booking).
- **Serial numbers** captured on goods receipt and sale, with warranty dates and returns.
- **Returns and refunds** with reference to the original receipt, return to stock, refund to cash, card or store credit.

### Shared
- **Payments**: cash (with change and denominations), card via ZVT terminals (TCP) or external terminals, gift cards, vouchers, house accounts with credit limits, loyalty points.
- **Customers** with history, notes, allergies, marketing consent, **loyalty program** with tiers, points multipliers and tier discounts.
- **Gift cards**: sell, reload, redeem, block, balance check; card codes with a check character.
- **Discounts and promotions**: preset discounts, line and order discounts with manager approval, percent off, buy X get Y, bundle prices (menus), happy hour schedules.
- **Employees and roles** with fine-grained permissions, PINs, manager PIN overrides for voids, discounts and refunds, multi-location access.
- **Time clock** with breaks, German working time warnings (ArbZG), timesheets, labour cost, **shift planning**.
- **Multi-location** for everything: catalog availability and prices, stock, registers, printers, reports.
- **Reporting**: dashboard, revenue by hour/day/weekday, product mix, categories, ABC analysis, employees, payment methods, order types and channels, top customers, voids and discounts (loss prevention), kitchen times, labour cost, reservations, inventory value, VAT breakdown; CSV export for every report.
- **Cash management**: opening float, deposits, withdrawals, tip payouts, X report, Z report (end of day) with denomination count and cash difference.
- **Receipts**: printed (ESC/POS), on screen, with fiscal QR code; reprints marked as copies.
- **Offline mode**: the app shell and catalog are cached by a service worker, new orders get client-side ids, all writes are queued with idempotency keys and replayed in order when the connection returns.
- **Realtime**: a WebSocket stream keeps the floor plan, KDS, reservations and order lists in sync between devices.
- **Audit log** of sensitive actions.
- **German and English** UI (German default).

## Architecture

```
packages/core   Pure TypeScript domain logic shared by server and browser:
                money and rounding, VAT, pricing and promotions, splits and tips,
                loyalty, gift cards, barcodes, inventory, time clock, RBAC,
                receipt rendering (text and ESC/POS), offline queue, TSE interface,
                DSFinV-K export
apps/server     Fastify 5 API, SQLite (node:sqlite), WebSocket events,
                fiscal providers (software TSE, fiskaly), ZVT card terminal client,
                print job queue, local print agent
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
| `PAYRIO_PUBLIC_URL` | `http://localhost:5173` | Public base URL used in links |

Print agent (`pnpm --filter @payrio/server print-agent`): `PAYRIO_URL`, `PAYRIO_EMAIL`, `PAYRIO_PASSWORD`, `PAYRIO_PRINT_INTERVAL_MS`.

## Hardware

- **Receipt, kitchen and bar printers**: any ESC/POS network printer (raw TCP, port 9100). Either the server prints directly (`PAYRIO_DIRECT_PRINT=1`) or the local print agent polls the job queue. Without a configured printer, jobs stay in the queue and can be previewed in the back office.
- **Card terminals**: ZVT over TCP (registration, authorisation, status parsing), configured per register under **Setup → Registers & terminals**. A simulator and an "external terminal" mode (amount typed on the terminal, payment confirmed on the POS) are included.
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
pnpm test        # core unit tests + API end-to-end tests (vitest)
pnpm typecheck   # TypeScript in all packages
pnpm build       # build the web app
```

Conventions:

- Money is always an integer number of cents.
- Prices are gross (VAT included); VAT ids follow DSFinV-K (1 = 19 %, 2 = 7 %, 3 = 10.7 %, 4 = 5.5 %, 5 = not taxable, 6 = exempt, 7 = not determinable).
- Database columns ending in `_json` are exposed without the suffix as parsed values; boolean columns are exposed as booleans.
- UI strings are written in English inside `t()`; translations live in `apps/web/src/i18n.de.ts`.

## Further docs

- [docs/architecture.md](docs/architecture.md): modules, data model, realtime, offline sync
- [docs/fiscal.md](docs/fiscal.md): TSE, receipts, DSFinV-K, going live in Germany
- [docs/api.md](docs/api.md): REST API overview
