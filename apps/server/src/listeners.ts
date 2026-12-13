import type { Ctx } from "./context.js";
import { applyLocale } from "./integrations/config.js";
import { registerDeliveryListeners } from "./services/delivery.js";
import { registerMarketingListeners } from "./services/marketing.js";
import { registerMetaListener, registerShopListeners } from "./services/shops.js";
import { registerStorefrontListeners } from "./services/storefront.js";
import { registerWebhookListener } from "./services/webhooks.js";

const registered = new WeakSet<Ctx>();

/** Wires domain events to webhooks, platforms, shops and automations (once per context). */
export function registerListeners(ctx: Ctx) {
  if (registered.has(ctx)) return;
  registered.add(ctx);
  applyLocale(ctx.db);
  registerWebhookListener(ctx);
  registerDeliveryListeners(ctx);
  registerStorefrontListeners(ctx);
  registerShopListeners(ctx);
  registerMetaListener(ctx);
  registerMarketingListeners(ctx);
}
