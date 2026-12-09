// Quote requests: code, WhatsApp number and the ready-made message the customer sends to the operation.
import { randomInt } from "node:crypto";
import { formatNumber, type EstimateResult } from "@espaco/estimation";

/** Days the photos are kept once a quote is requested (24 hours otherwise). */
export const QUOTE_PHOTO_DAYS = 30;

/** Letters and digits that are hard to confuse when read aloud or typed (no 0/O, 1/I/L, 2/Z, 5/S, 8/B). */
const CODE_ALPHABET = "ACDEFGHJKMNPQRTUVWXY34679";

/** Short code the customer quotes in the conversation, e.g. BX-7KQ4. */
export function quoteCode(): string {
  let code = "BX-";
  for (let i = 0; i < 4; i++) code += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return code;
}

/**
 * WhatsApp number as digits with the country code, as wa.me expects: "(11) 98765-4321" → "5511987654321".
 * A number with DDD and no country code is Brazilian. Returns undefined when it cannot be a phone number.
 */
export function normalizeWhatsapp(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length > 40) return undefined;
  const international = value.trim().startsWith("+");
  let digits = value.replace(/\D/g, "").replace(/^0+/, "");
  if (!international && (digits.length === 10 || digits.length === 11)) digits = "55" + digits;
  return digits.length >= 12 && digits.length <= 15 ? digits : undefined;
}

/** Message the customer sends to the operation's WhatsApp, with the code and the estimate's numbers. */
export function quoteMessage(input: { code: string; tenantName: string; customerName: string; result: EstimateResult }): string {
  const box = input.result.recommendation?.box.label;
  return [
    "Olá" + (input.tenantName ? ", " + input.tenantName : "") + "! Sou " + input.customerName + " e fiz uma estimativa de espaço no site.",
    "Código da cotação: " + input.code,
    box ? "Box indicado: " + box : "Nenhum box do catálogo comportou tudo: preciso de atendimento.",
    "Meus itens: " + formatNumber(input.result.totalVolumeM3) + " m³ e " + formatNumber(input.result.estimatedFloorAreaM2) + " m² de piso.",
  ].join("\n");
}

export const whatsappLink = (number: string, text: string) => "https://wa.me/" + number + "?text=" + encodeURIComponent(text);
