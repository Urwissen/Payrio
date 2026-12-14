import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { z } from "zod/v4";
import type { Db } from "../db/index.js";
import { getIntegration } from "./config.js";
import { IntegrationError } from "./http.js";

/**
 * AI features with Claude: reading supplier documents (invoices, delivery notes) and
 * answering questions about sales data. The API key comes from the back-office settings,
 * the ANTHROPIC_API_KEY environment variable, or an `ant auth login` profile.
 */

export const AI_MODEL = "claude-opus-5-5";

export function aiClient(db: Db) {
  const key = getIntegration(db, "anthropic").apiKey;
  return new Anthropic(key ? { apiKey: key } : {});
}

export const SupplierDocument = z.object({
  documentType: z.enum(["invoice", "delivery_note", "order_confirmation", "credit_note", "other"]),
  supplierName: z.string().nullable(),
  supplierVatId: z.string().nullable(),
  documentNumber: z.string().nullable(),
  documentDate: z.string().nullable().describe("ISO date YYYY-MM-DD"),
  currency: z.string().nullable(),
  totalNet: z.number().nullable().describe("decimal amount, e.g. 123.45"),
  totalGross: z.number().nullable(),
  lines: z.array(
    z.object({
      description: z.string(),
      supplierSku: z.string().nullable(),
      gtin: z.string().nullable().describe("EAN/GTIN barcode if printed"),
      quantity: z.number(),
      unit: z.string().nullable(),
      unitPriceNet: z.number().nullable().describe("decimal net price per unit after discounts"),
      vatPercent: z.number().nullable(),
    }),
  ),
});
export type SupplierDocument = z.infer<typeof SupplierDocument>;

/** Extracts header and line items from a supplier document (PDF or image). */
export async function extractSupplierDocument(db: Db, file: { base64: string; mediaType: string }): Promise<SupplierDocument> {
  const isPdf = file.mediaType === "application/pdf";
  if (!isPdf && !/^image\/(png|jpeg|gif|webp)$/.test(file.mediaType)) throw new IntegrationError("Only PDF, PNG, JPEG, GIF and WebP files are supported", 400);
  const source = isPdf
    ? ({ type: "document", source: { type: "base64", media_type: "application/pdf", data: file.base64 } } as const)
    : ({ type: "image", source: { type: "base64", media_type: file.mediaType as "image/png", data: file.base64 } } as const);
  const res = await aiClient(db).beta.messages.parse({
    model: AI_MODEL,
    max_tokens: 16000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium", format: betaZodOutputFormat(SupplierDocument) },
    messages: [
      {
        role: "user",
        content: [
          source,
          { type: "text", text: "Extract this supplier document for goods receipt in a POS system. Copy article numbers and barcodes exactly. Use null for values that are not on the document. Quantities in the units shown on the document." },
        ],
      },
    ],
  });
  if (res.stop_reason === "refusal") throw new IntegrationError("The document could not be processed", 422);
  if (!res.parsed_output) throw new IntegrationError("No structured result from the AI model", 502);
  return res.parsed_output;
}

/**
 * Answers a question about the business from report data. The data is passed in as JSON;
 * the model does not get database access.
 */
export async function answerAnalyticsQuestion(db: Db, question: string, data: Record<string, unknown>): Promise<string> {
  const res = await aiClient(db).beta.messages.create({
    model: AI_MODEL,
    max_tokens: 8000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium" },
    system: "You are a business analyst for a restaurant and retail POS. Answer in the language of the question, briefly and concretely, with numbers from the data. Money values in the data are integer cents. If the data does not answer the question, say what is missing.",
    messages: [{ role: "user", content: `Data (JSON):\n${JSON.stringify(data)}\n\nQuestion: ${question}` }],
  });
  if (res.stop_reason === "refusal") throw new IntegrationError("The question could not be answered", 422);
  return res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n").trim();
}
