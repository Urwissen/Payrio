import type Anthropic from "@anthropic-ai/sdk";
import type { Ctx } from "../context.js";
import { aiClient } from "../integrations/ai.js";
import { isConfigured } from "../integrations/config.js";

/** Claude client for the channel agents (reservations, supplier replies); tests replace it with a fake. */
export let channelAi: (ctx: Ctx) => Pick<Anthropic, "beta"> = (ctx) => aiClient(ctx.db);
export function setChannelAi(f: typeof channelAi | null) {
  channelAi = f ?? ((ctx) => aiClient(ctx.db));
  forceAvailable = !!f;
}
let forceAvailable = false;

export function channelAiAvailable(ctx: Ctx) {
  return forceAvailable || isConfigured(ctx.db, "anthropic") || !!process.env.ANTHROPIC_API_KEY || !!process.env.ANTHROPIC_AUTH_TOKEN;
}
