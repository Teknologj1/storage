import { TYPICAL_ITEMS, type Confidence, type DetectedItem } from "@espaco/estimation";

/** Shared by every real provider so OpenAI and Claude are compared on the same instructions. */
export const PROMPT_VERSION = "storage-inventory-5-pt-br";

/** Strict JSON schema of the answer (OpenAI json_schema and Claude output_config.format). */
export const INVENTORY_SCHEMA = {
  type: "object", additionalProperties: false, required: ["items", "warnings"],
  properties: {
    items: {
      type: "array", items: {
        type: "object", additionalProperties: false,
        required: ["category", "quantity", "dimensionsM", "confidence", "stackable", "upright", "evidence"],
        properties: {
          category: { type: "string" },
          quantity: { type: "integer" },
          dimensionsM: {
            type: "object", additionalProperties: false, required: ["length", "width", "height"],
            properties: { length: { type: "number" }, width: { type: "number" }, height: { type: "number" } },
          },
          confidence: { type: "number" },
          stackable: { type: "boolean" },
          upright: { type: "boolean" },
          evidence: { type: "string" },
        },
      },
    },
    warnings: { type: "array", items: { type: "string" } },
  },
} as const;

/** Typical sizes as anchors when the photos give no better scale: "name A × L × P" in meters, as the review table shows them. */
const decimal = (value: number) => String(value).replace(".", ",");
const TYPICAL_SIZES = TYPICAL_ITEMS.map((typical) =>
  typical.name + " " + [typical.height, typical.length, typical.width].map(decimal).join(" × "));

/** Instructions in English (best followed by every model); every answer text must be in Brazilian Portuguese. */
export const INVENTORY_INSTRUCTIONS = [
  "You estimate the storage space a customer needs for the belongings shown in the photos (or frames of a short video).",
  "The goal is to choose a self-storage unit, so completeness and realistic sizes matter more than centimetre precision.",
  "",
  "Rules:",
  "1. List every movable item that will go into storage. Ignore fixed parts of the room: built-in cabinets, sinks, doors, windows, light fixtures, the floor and walls.",
  "2. The same item often appears in several photos. Merge repeated views and never count one item twice: take each quantity from the photo that shows the whole group best (usually the widest one) instead of adding counts from different photos. When a quantity is uncertain (pieces stacked, hidden or blurred), give your best count and add a warning naming the item.",
  "3. Return one row per kind of item with its quantity (e.g. 4 identical chairs = one row with quantity 4).",
  "4. dimensionsM is the bounding box of ONE unit in meters: height = vertical size, length = longest horizontal side, width = the other horizontal side (depth).",
  "   Measure furniture as it will be stored: retractable, reclining and extendable sofas, armchairs and tables CLOSED (seat pushed in, footrest down, leaves removed), even when the photo shows them open; say so in evidence.",
  "5. Use scale cues to size items: a standard door is about 2.10 m high and 0.80 m wide, a power outlet is about 0.30 m above the floor, a light switch about 1.10 m, a stair step about 0.17 m, floor tiles are often 0.60 m.",
  "6. When the photo gives no better scale, start from these typical sizes (height × length × width, meters): " + TYPICAL_SIZES.join("; ") + ".",
  "7. Loose small belongings that will be packed (clothes, books, kitchenware, toys, shoes) are not listed one by one: convert them into an estimated number of medium moving boxes, category \"caixa média (itens soltos)\", and say what they contain in evidence.",
  "8. Wardrobes, beds and large shelves are usually disassembled for storage: keep the assembled size, but add a warning that disassembling them saves space.",
  "9. stackable = true only for rigid items that can carry weight on top or be piled up (closed boxes, sturdy chests, suitcases, stacking chairs). Fragile items, appliances, TVs and glass are stackable = false.",
  "   upright = true for items that are usually stored standing on their end or side to save floor: sofas (also retractable and corner sofas), mattresses, bed bases and headboards, dining tables (on their side or with the legs removed), bicycles, rolled rugs, mirrors, paintings, doors and panels.",
  "   upright = false for appliances (they travel and stay in their normal position), wardrobes, shelves, glass cabinets, plants, aquariums, pianos and items that are already taller than they are long. When stackable is true, upright is false.",
  "10. confidence (0 to 1) per row: high when the item is clearly visible and its size is anchored by a reference, lower when it is partly hidden, far away, or sized only from typical values.",
  "11. Do not invent items that are not visible. If something seems to continue outside the photos, add a warning asking for another photo.",
  "12. Add warnings when the photos are dark, blurred, show only part of the room, or have no scale reference.",
  "13. If the photos do not show storable belongings, return an empty items array and explain why in warnings.",
  "",
  "Language: write every text field in Brazilian Portuguese (pt-BR). category is a short item name such as \"sofá de 3 lugares\", \"caixa média\" or \"geladeira duplex\"; evidence is one short sentence (at most 12 words) about what you saw; warnings are full sentences for the customer.",
].join("\n");

export interface ProviderUsage { inputTokens: number; outputTokens: number }

/** Validates a provider's JSON answer; throws vision_provider_* errors the API maps to a 502. */
export function parseInventory(raw: unknown): { items: DetectedItem[]; warnings: string[] } {
  const parsed = raw as { items?: unknown; warnings?: unknown } | null;
  if (!parsed || !Array.isArray(parsed.items) || !Array.isArray(parsed.warnings)) throw new Error("vision_provider_invalid_schema");
  const items = parsed.items.map((value) => {
    const item = value as DetectedItem;
    const dims = item?.dimensionsM;
    if (!item || typeof item.category !== "string" || !item.category.trim() || item.category.length > 80 ||
        !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 500 || !dims ||
        ![dims.length, dims.width, dims.height].every((n) => typeof n === "number" && Number.isFinite(n) && n > 0 && n <= 20) ||
        typeof item.confidence !== "number" || !Number.isFinite(item.confidence) || item.confidence < 0 || item.confidence > 1 ||
        typeof item.stackable !== "boolean") {
      throw new Error("vision_provider_invalid_item");
    }
    return {
      category: item.category.trim(), quantity: item.quantity,
      dimensionsM: { length: dims.length, width: dims.width, height: dims.height },
      confidence: item.confidence, stackable: item.stackable,
      upright: !item.stackable && item.upright === true,
      evidence: typeof item.evidence === "string" ? item.evidence.slice(0, 300) : "",
    };
  });
  const warnings = parsed.warnings.filter((w): w is string => typeof w === "string" && w.trim().length > 0).map((w) => w.slice(0, 300));
  return { items, warnings };
}

/** Overall confidence from the mean item confidence. */
export function overallConfidence(items: DetectedItem[]): Confidence {
  const mean = items.length ? items.reduce((sum, item) => sum + item.confidence, 0) / items.length : 0;
  return mean >= 0.8 ? "high" : mean >= 0.55 ? "medium" : "low";
}

/** Base64 without a stack overflow on large images. */
export function toBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 0x8000, bytes.length)));
  }
  return btoa(binary);
}
