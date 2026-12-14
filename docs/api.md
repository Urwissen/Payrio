# REST API overview

All endpoints are under `/api`, accept and return JSON, and need `Authorization: Bearer <token>` unless marked public. Amounts are integer cents. Writes accept an optional `Idempotency-Key` header (safe retries, used by the offline queue). Errors return `{ "error": "message", "details"?: … }` with a 4xx/5xx status.

Realtime events: `GET /ws?token=<jwt>` (WebSocket).

## Authentication

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/auth/login` | Back office login: `{ email, password }` → `{ token, employee }` |
| POST | `/api/auth/pin` | POS login: `{ pin, registerId? , locationId? }` → `{ token, employee }` |
| GET | `/api/auth/me` | Current employee with permissions |

## Generic resources (CRUD)

Each resource supports `GET /api/<resource>` (list, with resource filters such as `location_id` or `q`, and `include_inactive=true`), `GET /api/<resource>/:id`, `POST /api/<resource>`, `PATCH /api/<resource>/:id` and `DELETE /api/<resource>/:id` (soft delete for resources with an `active` flag).

`locations`, `registers`, `printers`, `kitchen-stations`, `roles`, `employees`, `shifts`, `categories`, `products`, `modifier-groups`, `modifiers`, `discounts`, `promotions`, `suppliers`, `floors`, `tables`, `customers`

## POS, kitchen and printing

| Method | Path |
| --- | --- |
| GET | `/api/pos/catalog` |
| GET | `/api/pos/scan/:code` |
| GET | `/api/orders` |
| GET | `/api/orders/:id` |
| POST | `/api/orders` |
| PATCH | `/api/orders/:id` |
| POST | `/api/orders/:id/lines` |
| PATCH | `/api/orders/:id/lines/:lineId` |
| POST | `/api/orders/:id/lines/:lineId/void` |
| POST | `/api/orders/:id/send` |
| POST | `/api/orders/:id/fire/:course` |
| POST | `/api/orders/:id/transfer` |
| POST | `/api/orders/:id/merge` |
| POST | `/api/orders/:id/split` |
| POST | `/api/orders/:id/split-preview` |
| POST | `/api/orders/:id/park` |
| POST | `/api/orders/:id/resume` |
| POST | `/api/orders/:id/loyalty` |
| GET | `/api/orders/:id/tip-suggestions` |
| POST | `/api/orders/:id/payments` |
| POST | `/api/orders/:id/cancel` |
| POST | `/api/orders/:id/refund` |
| GET | `/api/orders/:id/receipt` |
| POST | `/api/orders/:id/print` |
| POST | `/api/pos/price-preview` |
| GET | `/api/floor` |
| GET | `/api/kitchen/tickets` |
| POST | `/api/kitchen/tickets/:id/status` |
| POST | `/api/kitchen/lines/:id/bump` |
| POST | `/api/products/:id/sold-out` |
| GET | `/api/print-jobs` |
| POST | `/api/print-jobs/:id/ack` |

## Back office, inventory, reports and fiscal

| Method | Path |
| --- | --- |
| GET | `/api/products/:id/details` |
| PUT | `/api/products/:id/modifier-groups` |
| PUT | `/api/products/:id/components` |
| PUT | `/api/products/:id/location-prices` |
| PUT | `/api/products/:id/suppliers` |
| POST | `/api/products/:id/variants` |
| POST | `/api/products/import` |
| GET | `/api/inventory` |
| GET | `/api/inventory/movements` |
| POST | `/api/inventory/adjust` |
| POST | `/api/inventory/serials` |
| GET | `/api/serials` |
| GET | `/api/purchase-orders` |
| GET | `/api/purchase-orders/:id` |
| POST | `/api/purchase-orders` |
| POST | `/api/purchase-orders/auto` |
| POST | `/api/purchase-orders/:id/send` |
| POST | `/api/purchase-orders/:id/cancel` |
| POST | `/api/purchase-orders/:id/receive` |
| GET | `/api/transfers` |
| GET | `/api/transfers/:id` |
| POST | `/api/transfers` |
| POST | `/api/transfers/:id/send` |
| POST | `/api/transfers/:id/receive` |
| GET | `/api/stock-counts` |
| GET | `/api/stock-counts/:id` |
| POST | `/api/stock-counts` |
| POST | `/api/stock-counts/:id/entries` |
| POST | `/api/stock-counts/:id/complete` |
| GET | `/api/customers/:id/history` |
| POST | `/api/customers/:id/loyalty` |
| POST | `/api/customers/:id/settle` |
| GET | `/api/loyalty/config` |
| PUT | `/api/loyalty/config` |
| GET | `/api/gift-cards` |
| GET | `/api/gift-cards/:code` |
| POST | `/api/gift-cards` |
| POST | `/api/gift-cards/:code/status` |
| GET | `/api/reservations` |
| POST | `/api/reservations` |
| PATCH | `/api/reservations/:id` |
| GET | `/api/reservations/suggest` |
| POST | `/api/timeclock` |
| GET | `/api/timeclock/current` |
| GET | `/api/timeclock/sheet` |
| PATCH | `/api/time-entries/:id` |
| GET | `/api/timeclock/tip-pool` |
| GET | `/api/reports/:name` |
| POST | `/api/registers/:id/cash` |
| GET | `/api/registers/:id/x-report` |
| POST | `/api/registers/:id/close` |
| GET | `/api/closings` |
| GET | `/api/closings/:id` |
| GET | `/api/fiscal/status` |
| PUT | `/api/fiscal/settings` |
| GET | `/api/fiscal/transactions` |
| GET | `/api/fiscal/dsfinvk` |
| GET | `/api/fiscal/tse-export` |
| GET | `/api/settings` |
| PUT | `/api/settings/:key` |
| GET | `/api/audit-log` |

## Guest endpoints (public, no login)

| Method | Path |
| --- | --- |
| GET | `/api/public/locations/:id/pickup-board`, `/api/public/locations/:id/menu-board` |
| GET | `/api/public/table/:token` |
| POST | `/api/public/table/:token/order` |
| POST | `/api/public/table/:token/call` |
| GET | `/api/public/locations` |
| GET | `/api/public/locations/:id/menu` |
| POST | `/api/public/locations/:id/orders` |
| GET | `/api/public/orders/:id` |
| GET | `/api/public/locations/:id/availability` |
| POST | `/api/public/locations/:id/reservations` |
| GET | `/api/public/config` (country, currency, language, available online payment methods) |
| GET | `/api/public/payment-methods` |
| GET | `/api/public/table/:token/bill` (open bill with lines still to pay, shares already paid, tip presets) |
| POST | `/api/public/table/:token/pay` (Split Pay: `{ split: { mode: "full" } \| { mode: "items", items: [{ lineId, quantity }] } \| { mode: "equal", parts, count } \| { mode: "amount", amount }, tip, method: "online" \| "crypto", payerName? }` → `{ id, amount, tip, checkoutUrl }`) |
| POST | `/api/public/orders/:id/pay` (online shop order) |
| GET | `/api/public/payments/:id` (status of an online payment) |
| POST | `/api/public/payments/:id/simulate` (test checkout only) |
| GET | `/api/public/receipts/:orderId` (digital receipt; `format=text` for plain text) |
| GET, POST | `/api/public/reviews/:token` |
| POST | `/api/public/unsubscribe/:customerId` |

## Reports

`GET /api/reports/:name?from=YYYY-MM-DD&to=YYYY-MM-DD&location_id=…` with `name` one of `summary`, `period` (`granularity=hour|day|week|month|weekday`), `products`, `categories`, `employees`, `payments`, `types`, `channels`, `exceptions`, `kitchen`, `labour`, `abc`, `customers`, `reservations`, `inventory`, `drilldown` (`dimension=product|category|employee|payment|hour|channel|type&value=…`, returns the orders behind a figure). Add `format=csv` for a CSV download.

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/reports/:name/export?format=xlsx\|csv` | Excel or CSV file; `range=yesterday\|last_7_days\|last_30_days\|this_month\|last_month` instead of `from`/`to` |
| POST | `/api/reports/ask` | `{ question, from?, to?, locationId? }` → `{ answer }` (Claude, needs the Anthropic integration) |
| CRUD | `/api/saved-reports` | Saved views, `schedule: none\|daily\|weekly\|monthly`, `recipients` |
| GET | `/api/accounting/datev` | DATEV booking batch (EXTF) for `from`/`to` |
| GET | `/api/accounting/daily-revenue` | Revenue per day, VAT id and payment method |
| POST | `/api/accounting/lexoffice` | Sends daily revenue as lexoffice vouchers |

## Integrations, payments and messaging

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/integrations` | Status and masked settings of every integration |
| GET, PUT | `/api/integrations/:key` | Settings of one integration (`locale`, `stripe`, `btcpay`, `coinbase`, `email`, `sms`, `anthropic`, `rsge`, `google_reserve`, `datev`, `lexoffice`, `shopify`, `woocommerce`, `shopware`, `meta`, `shipping`, `storefront`, `reviews`) |
| GET | `/api/integration-log` | Calls to and from external services |
| GET | `/api/jobs`, POST `/api/jobs/run` | Background jobs, run all now |
| GET | `/api/config` | Locale and payment methods for signed-in devices |
| GET, POST | `/api/orders/:id/online-payments` | QR or crypto payment at the register: `{ method: "online" \| "crypto", amount?, tip? }` |
| POST | `/api/orders/:id/payment-link` | `{ method?, email?, phone?, amount? }`; sends the link by e-mail or SMS |
| POST | `/api/online-payments/:id/cancel`, `/confirm` | Cancel, or confirm by hand (simulator; provider payments need `settings.manage`) |
| POST | `/api/orders/:id/send-receipt` | `{ email?, phone?, gift? }` |
| POST | `/api/registers/:id/display` | Pushes a state to the customer display |
| GET | `/api/outbox` | Sent and queued e-mails and SMS |

## Delivery platforms

| Method | Path | Purpose |
| --- | --- | --- |
| CRUD | `/api/delivery/connections` | Store per location and platform (`wolt`, `glovo`, `bolt`, `uber_eats`, `lieferando`); credentials are masked; each row carries its `webhook_url` |
| POST | `/api/delivery/connections/:id/sync-menu` | Pushes the online menu to the platform |
| POST | `/api/delivery/connections/:id/test-order` | Creates a simulated incoming order |
| GET | `/api/delivery/orders` | Incoming platform orders (`status` filter) |
| POST | `/api/delivery/orders/:id/accept` | `{ prepMinutes? }` |
| POST | `/api/delivery/orders/:id/reject` | `{ reason }` |
| GET | `/api/delivery/platforms` | Available adapters |

## Retail workflows

| Method | Path | Purpose |
| --- | --- | --- |
| GET, POST | `/api/quotes`; GET, PUT `/api/quotes/:id` | Quotes with lines and discount |
| POST | `/api/quotes/:id/send`, `/convert`, `/status` | E-mail the quote, turn it into an open sale, accept or decline |
| POST | `/api/deposits` | `{ locationId, customerId?, amount, note }` creates a deposit sale |
| GET | `/api/customers/:id/deposits` | Paid deposits not yet redeemed |
| POST | `/api/orders/:id/redeem-deposit` | `{ depositOrderId }` |
| POST | `/api/orders/:id/layaway`; GET `/api/layaways` | Put a sale on layaway until `dueDate` |
| GET, POST | `/api/special-orders`; POST `/:id/order`, `/:id/arrived`, `/:id/status` | Special orders from suppliers |
| GET, POST | `/api/service-orders`; GET, PUT `/:id`; POST `/:id/checkout` | Repairs and service orders |
| GET, POST | `/api/supplier-returns`; POST `/:id/send`, `/:id/credited` | Returns to suppliers |
| GET | `/api/labels?ids=…&copies=…&width_mm=…&height_mm=…` | Printable label sheet (HTML) or `format=svg` for one barcode |
| GET, POST | `/api/document-imports`; GET `/:id`; POST `/:id/apply` | AI import of supplier invoices and delivery notes (`{ fileName, mediaType, base64 }`) |

## Web shop and Georgia

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/shipments`; POST `/api/shipments/:id/ship`, `/delivered` | Shipments of web orders |
| CRUD | `/api/subscriptions` | Repeat orders |
| GET | `/api/carts/abandoned` | Carts with an e-mail but no order |
| POST | `/api/shops/:platform/publish` | Publishes products to Shopify, WooCommerce or Shopware |
| GET | `/api/products/:id/shop-links` | External ids of a product |
| GET | `/api/waybills?direction=incoming\|outgoing`; GET `/:id` | RS.ge waybills |
| POST | `/api/waybills/sync` | Fetches incoming waybills from RS.ge |
| POST | `/api/waybills/:id/confirm`, `/reject` | Confirms (books stock) or rejects an incoming waybill |
| POST | `/api/waybills`; POST `/:id/close` | Creates and closes an outgoing waybill |
| POST | `/api/integrations/rsge/check` | Tests the RS.ge service user |

## Marketing and operations

| Method | Path | Purpose |
| --- | --- | --- |
| CRUD | `/api/segments`; POST `/api/segments/preview` | Customer segments with rules |
| CRUD | `/api/campaigns`; POST `/api/campaigns/:id/send` | E-mail and SMS campaigns and automations |
| GET | `/api/reviews`; POST `/api/reviews/:id/reply` | Guest reviews |
| CRUD | `/api/task-lists` | Checklists with items, proof type and schedule |
| GET | `/api/task-runs`; POST `/api/task-lists/:id/start`, `/api/task-runs/:id/items/:itemId` | Running and completing checklists |
| GET | `/api/google-reserve/feeds` | Merchant, service and availability feeds for Reserve with Google |

## Bar, invoices, lots and payroll

| Method | Path | Purpose |
| --- | --- | --- |
| GET, POST | `/api/tabs`; GET `/api/tabs/:orderId`; POST `/api/tabs/:orderId/close`, `/release` | Bar tabs with card pre-authorisation |
| GET | `/api/deposit-items`; POST `/api/orders/:id/deposit-returns` | Deposit items and empties returns |
| POST | `/api/orders/:id/entertainment-receipt` | Print an entertainment receipt (Bewirtungsbeleg) |
| GET, POST | `/api/invoices`; GET `/api/invoices/:id`, `/xml?profile=`, `/html`; POST `/api/orders/:id/invoice`, `/api/invoices/:id/credit`, `/pay`, `/send` | Invoices, credit notes and e-invoice XML |
| GET | `/api/lots`, `/api/lots/trace?lot=`; POST `/api/lots/:id/write-off` | Lots and best-before dates |
| POST | `/api/stock-counts/:id/weights` | Count open bottles by weight |
| GET | `/api/payroll?month=`, `/api/payroll/export?month=&format=lodas\|csv` | Hours and premiums, payroll export |
| GET | `/api/reports/commissions` | Sales commission per employee |
| GET, PUT | `/api/customer-groups/:id/prices` | Group prices (groups themselves via CRUD `/api/customer-groups`) |

## Developer platform

| Method | Path | Purpose |
| --- | --- | --- |
| GET, POST | `/api/api-keys`; DELETE `/api/api-keys/:id` | API keys; the key is returned once on creation |
| CRUD | `/api/webhook-endpoints` | Outgoing webhooks (`events`: list of event names or `*`) |
| GET | `/api/webhook-deliveries` | Delivery attempts |

Public REST API with an API key (`Authorization: Bearer pk_…` or `x-api-key`):

| Method | Path | Permission |
| --- | --- | --- |
| GET | `/api/v1/products` | `products.read` |
| GET | `/api/v1/stock` | `stock.read` |
| GET | `/api/v1/orders`, `/api/v1/orders/:id` | `orders.read` |
| POST | `/api/v1/orders` | `orders.write` |
| GET | `/api/v1/customers` | `customers.read` |
| POST | `/api/v1/customers` | `customers.write` |

## Storefront API (own web shop, public)

| Method | Path |
| --- | --- |
| GET | `/api/storefront/config` |
| GET | `/api/storefront/products`, `/api/storefront/products/:slug` |
| POST | `/api/storefront/carts`; GET, PUT `/api/storefront/carts/:id` |
| GET | `/api/storefront/carts/:id/shipping-rates` |
| POST | `/api/storefront/checkout` |
| GET | `/api/storefront/orders/:id?email=…` |
| POST | `/api/storefront/customers/register`, `/api/storefront/customers/login` |
| GET, PUT | `/api/storefront/customers/me`; PUT `/api/storefront/customers/me/subscriptions/:id` |
| GET | `/api/storefront/sitemap.xml`, `/api/storefront/feed.xml` |

## Incoming webhooks (public, signature checked)

| Path | Sender |
| --- | --- |
| `/api/webhooks/payments/stripe` | Stripe (`Stripe-Signature`) |
| `/api/webhooks/payments/btcpay` | BTCPay Server (`BTCPay-Sig`) |
| `/api/webhooks/payments/coinbase` | Coinbase Commerce (`X-CC-Webhook-Signature`) |
| `/api/webhooks/delivery/:platform/:connectionId` | Wolt, Glovo, Bolt Food, Uber Eats, Lieferando |
| `/api/webhooks/shops/:platform` | Shopify, WooCommerce, Shopware |
| `/api/webhooks/terminals/sumup` | SumUp Cloud API (unsigned, checked against pending checkouts) |
| `/api/google-reserve/v3/*` | Reserve with Google booking server (HTTP Basic) |
