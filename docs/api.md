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
| GET | `/api/public/table/:token` |
| POST | `/api/public/table/:token/order` |
| POST | `/api/public/table/:token/call` |
| GET | `/api/public/locations` |
| GET | `/api/public/locations/:id/menu` |
| POST | `/api/public/locations/:id/orders` |
| GET | `/api/public/orders/:id` |
| GET | `/api/public/locations/:id/availability` |
| POST | `/api/public/locations/:id/reservations` |

## Reports

`GET /api/reports/:name?from=YYYY-MM-DD&to=YYYY-MM-DD&location_id=…` with `name` one of `summary`, `period` (`granularity=hour|day|week|month|weekday`), `products`, `categories`, `employees`, `payments`, `types`, `exceptions`, `kitchen`, `labour`, `abc`, `customers`, `reservations`, `inventory`. Add `format=csv` for a CSV download.
