# Architecture

Payrio is a pnpm monorepo with three packages.

```
packages/core   @payrio/core    domain logic, no I/O, runs in Node and the browser
apps/server     @payrio/server  Fastify API, SQLite, WebSocket, fiscal and hardware adapters
apps/web        @payrio/web     React PWA (POS, KDS, back office, guest pages)
```

## Core (`packages/core`)

Pure functions that both the server (source of truth) and the browser (offline sales, previews) use:

| Module | Purpose |
| --- | --- |
| `money.ts` | Integer cent arithmetic, largest-remainder allocation, even splits, EUR formatting and parsing, cash rounding |
| `tax.ts` | DSFinV-K VAT ids and rates, gross/net, VAT breakdown per rate |
| `pricing.ts` | Prices an order: line and order discounts, service charge, promotions (percent off, buy X get Y, bundle price, happy hour schedules) |
| `split.ts` | Split equally, by seat, by items, by amounts; tip calculation and suggestions; tip pool distribution |
| `loyalty.ts` | Points earning and redemption, tiers with multipliers and discounts |
| `giftcard.ts` | Gift card code generation and validation (check character), redemption rules |
| `barcode.ts` | GTIN check digits, in-store EAN-13 with price or weight, scan parsing (products, gift cards, serials) |
| `inventory.ts` | Stock movement types and signs, reorder suggestions, recipe consumption |
| `timeclock.ts` | Worked time, breaks, labour cost, German working time act warnings |
| `rbac.ts` | Permissions and default roles |
| `receipt.ts` | Receipt and kitchen ticket rendering as text and ESC/POS bytes |
| `sync.ts` | Offline operation queue, replay with backoff, conflict handling |
| `fiscal/tse.ts` | TSE provider interface, process data builders, receipt QR code |
| `fiscal/dsfinvk.ts` | DSFinV-K CSV files and `index.xml` |

## Server (`apps/server`)

- **Fastify 5** with zod validation. Routes live in `src/routes`, business logic in `src/services`.
- **SQLite** via `node:sqlite` (`src/db`). The schema is in `src/db/schema.sql` and applied on start. A thin `Db` wrapper adds transactions (nested via savepoints), JSON column mapping (`foo_json` is exposed as `foo`) and boolean mapping.
- **Auth**: back office users log in with e-mail and password, POS staff with a PIN on a register. Both get an HS256 JWT carrying permissions, location and register. Sensitive actions (voids after sending, discounts, refunds, price overrides) accept a manager PIN override.
- **Idempotency**: every write may carry an `Idempotency-Key` header. Responses are stored in `idempotency_keys` and returned again for retries, which makes offline replay safe.
- **Realtime**: `GET /ws?token=…` streams events (`order.updated`, `kitchen.ticket`, `kitchen.ready`, `reservation.updated`, `table.call_waiter`, `catalog.updated`, `print.job`), filtered by the location in the token.
- **Fiscal**: `src/fiscal/software-tse.ts` (ECDSA P-256 simulation) and `src/fiscal/fiskaly.ts` (fiskaly SIGN DE v2) implement the `TseProvider` interface. `src/services/fiscal.ts` starts, updates and finishes transactions and records failures.
- **Printing**: `src/services/printing.ts` renders receipts and kitchen tickets into a `print_jobs` queue. Jobs are sent directly over TCP (`PAYRIO_DIRECT_PRINT=1`) or fetched by `src/print-agent.ts` inside the store network.
- **Card terminals**: `src/services/terminal.ts` speaks ZVT over TCP and offers simulator and external modes.
- **Guest endpoints** under `/api/public/*` (QR ordering, online shop, booking) run without login as a restricted guest user.

### Data model (main tables)

- Setup: `locations`, `registers`, `printers`, `kitchen_stations`, `floors`, `tables`, `settings`
- Staff: `roles`, `employees`, `time_entries`, `shifts`
- Catalog: `categories`, `products` (variants via `parent_id`), `product_location_prices`, `product_components` (recipes and combos), `modifier_groups`, `modifiers`, `product_modifier_groups`, `preset_discounts`, `promotions`
- Inventory: `inventory_levels`, `stock_movements`, `serial_numbers`, `suppliers`, `supplier_products`, `purchase_orders(+_lines)`, `stock_transfers(+_lines)`, `stock_counts(+_lines)`
- Sales: `orders`, `order_lines`, `payments`, `kitchen_tickets`, `print_jobs`, `cash_movements`, `closings`
- Customers: `customers`, `loyalty_transactions`, `gift_cards`, `gift_card_transactions`, `reservations`
- Fiscal and control: `tse_devices`, `fiscal_transactions`, `audit_log`, `idempotency_keys`, `counters`

Money columns are integer cents. Refunds are separate orders that reference the original order (`refund_of`) and lines (`refund_of_line`).

## Web app (`apps/web`)

- React 19, React Router 7, Vite. No UI framework; styles are in `src/styles.css`.
- `src/api.ts`: fetch client, offline write queue (`mutate`), WebSocket subscription, downloads.
- `src/session.tsx`: signed-in employee and the device configuration (register, station, mode) stored per device.
- `src/pages/pos`: floor plan, order screen (table service, quick service, retail), payments, splits, orders and refunds, cash management and closing.
- `src/pages/Kitchen.tsx`: kitchen display. `src/pages/Reservations.tsx`: reservation book.
- `src/pages/backoffice`: catalog, inventory, people, reports, setup.
- `src/pages/public`: QR ordering, online shop, table booking.
- `public/sw.js`: service worker that caches the app shell and API reads (network first) so the POS opens and sells offline.
- `src/i18n.ts` + `src/i18n.de.ts`: English source strings, German translations (default language).

## Offline flow

1. The catalog and floor are read through the service worker cache when the network is down.
2. New orders get a UUID on the client, so later writes can reference them before the server has seen them.
3. Writes go through `mutate()`, which adds an `Idempotency-Key` and stores the operation in a local queue if the request fails for network reasons.
4. When the browser is online again the queue is replayed in order (`replayQueue` in core). Server-side rejections (e.g. an item that was sold out meanwhile) are kept as conflicts and shown to staff.
5. TSE signatures are created when the server receives the operations. For extended offline operation in production use a local TSE or make sure the fiscal provider is reachable; see [fiscal.md](fiscal.md).
