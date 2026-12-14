# Integrations

All external connections are set up in the back office under **Integrations** (permission `integrations.manage`, owners only by default). Settings are stored in the `settings` table as `integration.<key>`. Secret fields (keys, passwords, tokens) are never sent back to the browser in full: they are masked as `••••1234`, and a masked value sent back unchanged keeps the stored secret.

Every call to or from an external service is written to the **integration log** on the same page, together with the status of the background jobs.

Set `PAYRIO_PUBLIC_URL` to the public HTTPS address of the server. It is used for payment redirects, links in e-mails and SMS, and the webhook URLs shown in the back office.

> Schema changes are applied with `CREATE TABLE IF NOT EXISTS`. Until version 1.0 there are no migrations for changed tables: start with a fresh database (or delete `data/payrio.db`) after updating.

## Country and currency

`locale`: `country` (`DE` or `GE`), `currency` (`EUR`, `GEL`, …) and receipt language.

- **Germany**: VAT 19 % / 7 %, KassenSichV with TSE, DSFinV-K export.
- **Georgia**: VAT 18 % (VAT id 1) and 0 %, currency GEL, no TSE (the fiscal module is skipped), RS.ge waybills.

The web app loads the locale from `/api/public/config` before it starts and keeps a copy for offline use.

## Online payments, Split Pay and crypto

| Integration | Used for | Webhook URL |
| --- | --- | --- |
| Stripe | Cards, Apple Pay, Google Pay, SEPA via Stripe Checkout | `/api/webhooks/payments/stripe` (events `checkout.session.completed`, `checkout.session.expired`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`) |
| BTCPay Server | Bitcoin and Lightning, self-hosted | `/api/webhooks/payments/btcpay` (events `InvoiceSettled`, `InvoiceExpired`, `InvoiceInvalid`) |
| Coinbase Commerce | BTC, ETH, USDC and more | `/api/webhooks/payments/coinbase` (events `charge:confirmed`, `charge:failed`) |

Where online payments appear:

- **Pay at the table** (`/t/<token>` → "Pay now"): whole bill, own items, equal share or custom amount, plus tip. Several guests can pay at the same time; items and amounts that are being paid are reserved for 30 minutes and released when the checkout expires or is cancelled.
- **Online shop and web shop checkout**.
- **POS**: "Pay by QR code" and "Crypto" in the payment dialog show a QR code (also on the customer display). The sale closes automatically when the provider confirms the payment.
- **Payment links** by e-mail or SMS, for phone orders or invoices.

Every confirmed online payment is booked as a normal payment (`online` or `crypto`) on the order, so receipts, the TSE transaction, Z reports and DSFinV-K include it.

**Test mode.** Without a configured provider, and outside `NODE_ENV=production`, checkouts go to a built-in simulator (`/pay/simulate/<id>`) that confirms or cancels the payment without moving money. In production the simulator is only available when the setting `payments.simulator` is `true`.

## Delivery platforms

**Integrations → Delivery platforms**: one connection per location and platform with the store id at the platform and the credentials below. Each connection shows its own webhook URL (`/api/webhooks/delivery/<platform>/<connection-id>`), which is registered with the platform.

| Platform | Credentials | Verification of incoming calls |
| --- | --- | --- |
| Wolt | `apiToken`, `webhookSecret` | HMAC-SHA256 `wolt-signature` |
| Glovo (Delivery Hero partner API) | `chainId`, `clientId`, `clientSecret`, `webhookSecret` or `staticToken`, `sandbox` | HMAC in `Authorization`, or a static bearer token |
| Bolt Food | `integratorId`, `secret`, `webhookUser`, `webhookPassword` | HTTP Basic |
| Uber Eats | `clientId`, `clientSecret` | HMAC-SHA256 `x-uber-signature` |
| Lieferando (Just Eat Takeaway) | `apiKey`, `webhookSecret` | HMAC-SHA256 `x-signature`, or the API key in `x-api-key` |

Flow: an incoming order is created as a POS order (source = platform, type delivery or pickup), sent to the kitchen, and shown in the POS under **More → Delivery platforms**. With "accept automatically" it is accepted with the default preparation time; otherwise staff accept (15, 25 or 40 minutes) or reject with a reason. The platform payment is booked as payment method `platform`. When the kitchen bumps the order, the platform is told it is ready. Marking a product as sold out removes it from all connected platforms; **Sync menu** pushes the online menu (products with "available online").

**Partner access.** All five platforms give API access only to approved integration partners or to restaurants through their account manager. The adapters follow the public partner documentation and are covered by tests with simulated requests. Before going live, request integration credentials from each platform and run a test order through their sandbox. Field names in the platforms' payloads can differ between regions and API versions; the raw payload of every order is stored in `delivery_orders.raw` for checking.

## RS.ge waybills (Georgia)

`rsge`: service user (`su`) and password (`sp`) created in the RS.ge portal, the receiving location, the number of days to look back and whether incoming waybills are booked into stock automatically.

- The job `rsge_waybills` fetches incoming waybills (`get_buyer_waybills`) every 30 minutes. Lines are matched to products by barcode or SKU, then by name.
- **Inventory → Waybills (RS.ge)**: check the matching, confirm (books a goods receipt and confirms the waybill at RS.ge) or reject.
- Outgoing waybills are created from the same page, activated at RS.ge and closed after delivery.

The SOAP service is `https://services.rs.ge/WayBillService/WayBillService.asmx`.

## Own web shop (headless)

Payrio is the commerce backend; the shop front end can be built with any framework or CMS (for example Next.js, Astro, Nuxt, or a headless CMS for content such as Storyblok, Contentful, Strapi or Payload). The front end talks to the **Storefront API** (`/api/storefront/*`, see [api.md](api.md)):

- Catalogue with variants, prices and stock from the chosen stock location (products with "available online" and a slug).
- Carts, shipping rates, checkout with online payment, pickup or shipping.
- Customer accounts (register, log in, order history, subscriptions). Customer tokens are separate from staff tokens.
- `sitemap.xml` and `feed.xml` (Google Merchant / Meta catalogue).

`storefront` settings: allowed origins for CORS (the shop's domain), stock location, shop URL and the delay for abandoned cart reminders. `shipping`: rates (`[{ "name": "Standard", "price": 490, "freeFrom": 5000 }]`) and the label provider.

Web orders appear in the POS order list, take stock from the shop location, and create a **shipment** (Web shop → Shipments). Entering the tracking number e-mails the customer.

## Shopify, WooCommerce, Shopware

For businesses that keep an existing shop: products are published from Payrio, stock changes are pushed on every movement, and web orders are imported through webhooks (`/api/webhooks/shops/<platform>`).

| Platform | Settings |
| --- | --- |
| Shopify | shop domain, Admin API access token (custom app), API version, location GID, webhook secret, Payrio location |
| WooCommerce | shop URL, REST consumer key and secret, webhook secret, Payrio location |
| Shopware 6 | shop URL, integration client id and secret, sales channel id, Payrio location |

## E-mail and SMS

`email`: SMTP host, port, TLS, user, password, sender. `sms`: Twilio account SID, auth token, sender number. All messages go through an outbox (**Marketing → Sent messages**) and are retried by the `outbox` job. Used for digital receipts, gift receipts, payment links, quotes, reservation reminders, shipping notices, campaigns, abandoned carts and review requests.

## Marketing

- **Customer segments** with rules (tags, spend, visits, last visit, birthday, loyalty tier).
- **Campaigns** by e-mail or SMS, sent once or as automations (birthday, win-back, welcome, N days after a visit). Only customers with marketing consent receive them; every e-mail has an unsubscribe link.
- **Review requests** (`reviews`): a few hours after a visit guests get a link to rate it. Ratings of 4 or 5 stars are offered the Google review link.
- **Meta**: purchases are sent to the Conversions API (pixel id and access token).

## Accounting

- **DATEV** (`datev`): consultant and client number, account length and the revenue, cash, card transit and tips accounts. **Overview → Accounting** downloads the booking batch (EXTF format, version 700) for any period.
- **lexoffice**: API key; one revenue voucher per day, split by VAT rate.

Deposits are booked as "not taxable" (VAT id 5) and the VAT is charged on the final sale. This is the usual treatment for a down payment on goods that are not yet specified; for a deposit on a specific item, VAT may be due on receipt of the deposit. Check with your tax adviser.

## Card terminals in the cloud

- **SumUp** (`sumup`): API key and merchant code; the reader id is set per register under **Setup → Registers & terminals** (type "SumUp Solo"). The POS sends the amount to the reader and waits for the result, which SumUp posts to `/api/webhooks/terminals/sumup`. SumUp does not sign these callbacks, so each checkout gets an unguessable transaction id and the result is only accepted for a pending checkout.
- **Stripe Terminal**: uses the Stripe key from online payments; set the reader id (`tmr_…`) per register (type "Stripe Terminal"). Payments and tab pre-authorisations (manual capture) are driven from the server.
- **ZVT** pre-authorisation for bar tabs uses reservation (06 22), booking (06 24) and partial reversal (06 25). Test this on your terminal before going live; not every network operator enables reservations.

## E-invoices

- **E-invoice** (`einvoice`): IBAN, BIC, bank, contact, payment terms, number prefix and the default profile (XRechnung 3.0 or EN 16931/ZUGFeRD). Seller data comes from the company settings (name, address, VAT id, tax number, e-mail, phone). For public-sector customers enter the buyer reference (Leitweg-ID) on the customer.
- Incoming XRechnung (CII), UBL and ZUGFeRD/Factur-X PDFs uploaded under document import are parsed directly, without Claude.

## Payroll

- **Payroll** (`payroll`): DATEV consultant and client number, region and the wage type numbers for hours, Sunday, holiday and night premiums. Employees need a personnel number. Check the wage types and the LODAS file with your tax adviser or payroll office before the first import.

## WhatsApp, Telegram, phone and website chat

All conversations land in **Overview → Inbox**. Under **Inbox → Channels & test** you see the webhook URLs to enter at each provider, can create link codes and can simulate inbound messages before any keys are set. Set `PAYRIO_PUBLIC_URL` to the public https address of the server: webhook URLs, booking links and supplier confirmation links are built from it.

- **WhatsApp** (`whatsapp`, Meta WhatsApp Business Cloud API): phone number id, permanent access token, app secret (checks `X-Hub-Signature-256`), verify token and API version. Webhook: `/api/webhooks/whatsapp` (subscribe to `messages`). Outside the 24-hour customer service window WhatsApp only delivers approved templates: create a template for purchase orders with the parameters *order number, company, confirmation link* and enter its name as `orderTemplate`; `notifyTemplate` (one text parameter) is used for team messages.
- **Telegram** (`telegram`): bot token from @BotFather, bot user name and a webhook secret. "Set webhook" in the channel card registers `/api/webhooks/telegram`; Telegram sends the secret in `X-Telegram-Bot-Api-Secret-Token`. Bots cannot write first: suppliers and employees open the link (`t.me/<bot>?start=<code>`) or send `LINK <code>` once, which links their chat.
- **Phone** (`voice`, Twilio): account SID, auth token, phone number, voice, greeting, optional transfer number. In Twilio set the number's voice webhook to `/api/webhooks/twilio/voice` and the SMS webhook to `/api/webhooks/twilio/sms` (both POST). Requests are checked with `X-Twilio-Signature`, which only matches if `PAYRIO_PUBLIC_URL` is exactly the URL entered in Twilio. Speech recognition for Georgian (ka-GE) is less accurate than German and English; callers can always ask for a person, the call is then transferred.
- **Website chat**: `/chat/<location-id>` as a page, or the floating button on any website: `<script src="https://<payrio>/widget.js" data-location="<location-id>"></script>`.
- **Inbound e-mail**: forward supplier replies to `/api/webhooks/email/<inboundEmailKey>` (JSON `{from, subject, text}`, e.g. from a mail-to-webhook service).

**Channels** (`channels`) controls the behaviour:

- **Reservation agent**: Claude answers guests on all channels, checks free tables against capacity and the forecast (keeps `walkInHoldPercent` free for walk-ins, groups above `maxAgentPartySize` go to the team), books, moves and cancels only the guest's own reservations and replies in German, English or Georgian. Without an Anthropic key guests get the booking link and the conversation is marked for the team. A staff reply in the inbox pauses the agent for that conversation until "Let the AI reply" is pressed.
- **Supplier orders**: a purchase order is sent through the supplier's preferred channel (`order_channel`, else the first configured of `supplierChannels`) with a confirmation link `/po/<token>`. The supplier confirms there or simply replies; "OK"/"passt" is a confirmation, everything else is read by Claude into confirmed quantities, unavailable items, alternatives and delivery date. Changes are written to the order and the team is notified.
- **Team notifications**: employees choose WhatsApp or Telegram (`notify_channel`); new reservations, supplier changes and conversations that need attention are sent to everyone with the matching permission. Employees can send `STOP` / `START`.

Without keys nothing leaves the server: messages are stored as "logged" and shown in the inbox.

## Claude (AI)

`anthropic`: an Anthropic API key. Used for:

- **Invoice and delivery note import** (Inventory): a PDF or photo is read into supplier, document number and lines; lines are matched to products by supplier SKU, GTIN, SKU and name; the goods receipt is booked after review.
- **Questions about reports** (Reports → "Ask about your figures"): the figures of the selected period are sent with the question.
- **Reservation agent and supplier replies** on WhatsApp, Telegram, phone and website chat (see above).

The model is `claude-opus-5-5`. Requests that are declined by the model's safety system fall back to another model automatically (server-side fallback).

## Reserve with Google

`google_reserve`: partner id, booking server user and password, location. Google calls the booking server at `/api/google-reserve/v3/<method>` (HTTP Basic). Merchant, service and availability feeds are available at `/api/google-reserve/feeds` for upload. Access requires acceptance into the Reserve with Google partner programme.

## Developer platform

**Integrations → API & webhooks**:

- **API keys** for the REST API `/api/v1` with fine-grained permissions. The key (`pk_…`) is shown once and stored as a hash.
- **Webhooks** for `order.created`, `order.paid`, `order.refunded`, `order.cancelled`, `product.updated`, `stock.changed`, `customer.created`, `reservation.created`, `reservation.updated`, `delivery.received`, `shipment.created`, `waybill.received` and `review.received`. Each delivery is signed:

```
payrio-signature: t=1765650000,v1=<hex HMAC-SHA256 of "<t>.<raw body>" with the endpoint secret>
```

Failed deliveries are retried with increasing delays (1, 5 and 30 minutes, then 2 and 12 hours).
