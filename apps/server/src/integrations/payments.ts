import type { Db } from "../db/index.js";
import { getIntegration, isConfigured } from "./config.js";
import { header, hmacHex, http, IntegrationError, safeEqual } from "./http.js";

/**
 * Online and crypto payment providers behind one interface:
 *  - Stripe Checkout (cards, Apple Pay, Google Pay, PayPal, SEPA... as enabled in Stripe)
 *  - BTCPay Server (self-hosted Bitcoin / Lightning, no middleman)
 *  - Coinbase Commerce (BTC, ETH, USDC and more)
 *  - simulator for development and demos (a page where the payment is confirmed by hand)
 */

export type ProviderName = "stripe" | "btcpay" | "coinbase" | "simulator";
type Headers = Record<string, string | string[] | undefined>;

export interface CheckoutRequest {
  /** our online_payments id, sent as metadata and used to match the webhook */
  paymentId: string;
  amount: number;
  currency: string;
  description: string;
  successUrl: string;
  cancelUrl: string;
  customerEmail?: string | null;
}

export interface CheckoutSession {
  providerRef: string;
  url: string;
}

export interface WebhookResult {
  /** our payment id or the provider reference */
  paymentId?: string;
  providerRef?: string;
  status: "paid" | "failed" | "expired" | "pending" | "ignored";
}

export interface PaymentProvider {
  name: ProviderName;
  method: "online" | "crypto";
  createCheckout(req: CheckoutRequest): Promise<CheckoutSession>;
  /** Verifies the signature and maps the event. Throws when the signature is wrong. */
  parseWebhook(raw: string, headers: Headers): WebhookResult;
  refund?(providerRef: string, amount: number): Promise<void>;
}

const decimal = (cents: number) => (cents / 100).toFixed(2);

export class StripeProvider implements PaymentProvider {
  name = "stripe" as const;
  method = "online" as const;
  constructor(private cfg: { secretKey?: string; webhookSecret?: string }, private base = "https://api.stripe.com") {}

  private auth() {
    if (!this.cfg.secretKey) throw new IntegrationError("Stripe is not configured");
    return { authorization: `Bearer ${this.cfg.secretKey}` };
  }

  async createCheckout(r: CheckoutRequest): Promise<CheckoutSession> {
    const { data } = await http<{ id: string; url: string }>(`${this.base}/v1/checkout/sessions`, {
      headers: { ...this.auth(), "idempotency-key": `checkout-${r.paymentId}` },
      form: {
        mode: "payment",
        success_url: r.successUrl,
        cancel_url: r.cancelUrl,
        client_reference_id: r.paymentId,
        "metadata[payment_id]": r.paymentId,
        "payment_intent_data[metadata][payment_id]": r.paymentId,
        "line_items[0][quantity]": 1,
        "line_items[0][price_data][currency]": r.currency.toLowerCase(),
        "line_items[0][price_data][unit_amount]": r.amount,
        "line_items[0][price_data][product_data][name]": r.description,
        customer_email: r.customerEmail ?? undefined,
      },
    });
    return { providerRef: data.id, url: data.url };
  }

  parseWebhook(raw: string, headers: Headers): WebhookResult {
    const sig = header(headers, "stripe-signature") ?? "";
    const parts = Object.fromEntries(sig.split(",").map((p) => p.split("=") as [string, string]));
    const expected = hmacHex(this.cfg.webhookSecret ?? "", `${parts.t}.${raw}`);
    const v1 = sig.split(",").filter((p) => p.startsWith("v1=")).map((p) => p.slice(3));
    if (!this.cfg.webhookSecret || !v1.some((s) => safeEqual(s, expected))) throw new IntegrationError("Invalid Stripe signature", 400);
    if (Math.abs(Date.now() / 1000 - Number(parts.t)) > 300) throw new IntegrationError("Stripe webhook too old", 400);
    const event = JSON.parse(raw) as { type: string; data: { object: { id: string; payment_status?: string; client_reference_id?: string; metadata?: Record<string, string> } } };
    const o = event.data.object;
    const paymentId = o.client_reference_id ?? o.metadata?.payment_id;
    switch (event.type) {
      case "checkout.session.completed":
      case "checkout.session.async_payment_succeeded":
        return { paymentId, providerRef: o.id, status: o.payment_status === "paid" || event.type.endsWith("succeeded") ? "paid" : "pending" };
      case "checkout.session.async_payment_failed":
        return { paymentId, providerRef: o.id, status: "failed" };
      case "checkout.session.expired":
        return { paymentId, providerRef: o.id, status: "expired" };
      default:
        return { status: "ignored" };
    }
  }

  async refund(providerRef: string, amount: number) {
    const { data } = await http<{ payment_intent: string }>(`${this.base}/v1/checkout/sessions/${providerRef}`, { headers: this.auth() });
    await http(`${this.base}/v1/refunds`, { headers: this.auth(), form: { payment_intent: data.payment_intent, amount } });
  }
}

export class BtcPayProvider implements PaymentProvider {
  name = "btcpay" as const;
  method = "crypto" as const;
  constructor(private cfg: { url?: string; storeId?: string; apiKey?: string; webhookSecret?: string }) {}

  async createCheckout(r: CheckoutRequest): Promise<CheckoutSession> {
    if (!this.cfg.url || !this.cfg.storeId || !this.cfg.apiKey) throw new IntegrationError("BTCPay Server is not configured");
    const { data } = await http<{ id: string; checkoutLink: string }>(`${this.cfg.url.replace(/\/$/, "")}/api/v1/stores/${this.cfg.storeId}/invoices`, {
      headers: { authorization: `token ${this.cfg.apiKey}` },
      json: {
        amount: decimal(r.amount),
        currency: r.currency,
        metadata: { orderId: r.paymentId, paymentId: r.paymentId, itemDesc: r.description, buyerEmail: r.customerEmail ?? undefined },
        checkout: { redirectURL: r.successUrl, redirectAutomatically: true },
      },
    });
    return { providerRef: data.id, url: data.checkoutLink };
  }

  parseWebhook(raw: string, headers: Headers): WebhookResult {
    const sig = (header(headers, "btcpay-sig") ?? "").replace(/^sha256=/, "");
    if (!this.cfg.webhookSecret || !safeEqual(sig, hmacHex(this.cfg.webhookSecret, raw))) throw new IntegrationError("Invalid BTCPay signature", 400);
    const e = JSON.parse(raw) as { type: string; invoiceId: string; metadata?: { paymentId?: string } };
    const map: Record<string, WebhookResult["status"]> = { InvoiceSettled: "paid", InvoicePaymentSettled: "pending", InvoiceProcessing: "pending", InvoiceExpired: "expired", InvoiceInvalid: "failed" };
    return { providerRef: e.invoiceId, paymentId: e.metadata?.paymentId, status: map[e.type] ?? "ignored" };
  }
}

export class CoinbaseProvider implements PaymentProvider {
  name = "coinbase" as const;
  method = "crypto" as const;
  constructor(private cfg: { apiKey?: string; webhookSecret?: string }, private base = "https://api.commerce.coinbase.com") {}

  async createCheckout(r: CheckoutRequest): Promise<CheckoutSession> {
    if (!this.cfg.apiKey) throw new IntegrationError("Coinbase Commerce is not configured");
    const { data } = await http<{ data: { id: string; hosted_url: string } }>(`${this.base}/charges`, {
      headers: { "x-cc-api-key": this.cfg.apiKey, "x-cc-version": "2018-03-22" },
      json: {
        name: r.description.slice(0, 100),
        description: r.description.slice(0, 200),
        pricing_type: "fixed_price",
        local_price: { amount: decimal(r.amount), currency: r.currency },
        metadata: { payment_id: r.paymentId },
        redirect_url: r.successUrl,
        cancel_url: r.cancelUrl,
      },
    });
    return { providerRef: data.data.id, url: data.data.hosted_url };
  }

  parseWebhook(raw: string, headers: Headers): WebhookResult {
    const sig = header(headers, "x-cc-webhook-signature");
    if (!this.cfg.webhookSecret || !safeEqual(sig, hmacHex(this.cfg.webhookSecret, raw))) throw new IntegrationError("Invalid Coinbase signature", 400);
    const { event } = JSON.parse(raw) as { event: { type: string; data: { id: string; metadata?: { payment_id?: string } } } };
    const map: Record<string, WebhookResult["status"]> = { "charge:confirmed": "paid", "charge:resolved": "paid", "charge:pending": "pending", "charge:failed": "failed" };
    return { providerRef: event.data.id, paymentId: event.data.metadata?.payment_id, status: map[event.type] ?? "ignored" };
  }
}

/** Development provider: redirects to a page in the web app where the payment is confirmed. */
export class SimulatorProvider implements PaymentProvider {
  name = "simulator" as const;
  constructor(public method: "online" | "crypto", private publicBaseUrl: string) {}
  async createCheckout(r: CheckoutRequest): Promise<CheckoutSession> {
    const q = new URLSearchParams({ amount: String(r.amount), currency: r.currency, method: this.method, success: r.successUrl, cancel: r.cancelUrl, desc: r.description });
    return { providerRef: `sim_${r.paymentId}`, url: `${this.publicBaseUrl}/pay/simulate/${r.paymentId}?${q}` };
  }
  parseWebhook(): WebhookResult {
    return { status: "ignored" };
  }
}

/** Simulated payments are allowed outside production, or when explicitly enabled. */
export function simulatorAllowed(db: Db) {
  return process.env.NODE_ENV !== "production" || db.getSetting<boolean>("payments.simulator", false);
}

export function providerByName(db: Db, name: ProviderName, publicBaseUrl: string, method: "online" | "crypto" = "online"): PaymentProvider {
  switch (name) {
    case "stripe":
      return new StripeProvider(getIntegration(db, "stripe"));
    case "btcpay":
      return new BtcPayProvider(getIntegration(db, "btcpay"));
    case "coinbase":
      return new CoinbaseProvider(getIntegration(db, "coinbase"));
    case "simulator":
      return new SimulatorProvider(method, publicBaseUrl);
  }
}

/** Picks the configured provider for a method: Stripe for online, BTCPay then Coinbase for crypto. */
export function selectProvider(db: Db, method: "online" | "crypto", publicBaseUrl: string, preferred?: ProviderName): PaymentProvider {
  if (preferred && (preferred === "simulator" ? simulatorAllowed(db) : isConfigured(db, preferred as Exclude<ProviderName, "simulator">))) return providerByName(db, preferred, publicBaseUrl, method);
  const order: ("stripe" | "btcpay" | "coinbase")[] = method === "online" ? ["stripe"] : ["btcpay", "coinbase"];
  for (const p of order) if (isConfigured(db, p)) return providerByName(db, p, publicBaseUrl, method);
  if (simulatorAllowed(db)) return new SimulatorProvider(method, publicBaseUrl);
  throw new IntegrationError(method === "online" ? "No online payment provider configured" : "No crypto payment provider configured", 409);
}

/** Which payment methods guests can use right now. */
export function availableMethods(db: Db) {
  return {
    online: isConfigured(db, "stripe") || simulatorAllowed(db),
    crypto: isConfigured(db, "btcpay") || isConfigured(db, "coinbase") || simulatorAllowed(db),
    simulated: { online: !isConfigured(db, "stripe"), crypto: !isConfigured(db, "btcpay") && !isConfigured(db, "coinbase") },
  };
}
