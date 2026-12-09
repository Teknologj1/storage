import type { PhotoAsset, VisionAnalysis } from "@espaco/estimation";
import type { VisionAnalysisProvider } from "./index.js";

export interface ImageReader {
  read(tenantId: string, assetId: string): Promise<{ mimeType: string; bytes: Uint8Array }>;
}
const schema = {
  type: "object", additionalProperties: false, required: ["items", "warnings"],
  properties: {
    items: {
      type: "array", items: {
        type: "object", additionalProperties: false,
        required: ["category", "quantity", "dimensionsM", "confidence", "stackable", "evidence"],
        properties: {
          category: { type: "string" },
          quantity: { type: "integer" },
          dimensionsM: {
            type: "object", additionalProperties: false, required: ["length", "width", "height"],
            properties: { length: { type: "number" }, width: { type: "number" }, height: { type: "number" } },
          },
          confidence: { type: "number" },
          stackable: { type: "boolean" },
          evidence: { type: "string" },
        },
      },
    },
    warnings: { type: "array", items: { type: "string" } },
  },
};

export class OpenAIVisionProvider implements VisionAnalysisProvider {
  readonly providerName = "openai";
  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly imageReader: ImageReader["read"],
  ) {}

  async analyze(input: { tenantId: string; photos: PhotoAsset[] }): Promise<VisionAnalysis> {
    const content: Array<Record<string, unknown>> = [{
      type: "input_text",
      text: [
        "Identify distinct household and business storage items across the supplied photos.",
        "Merge repeated views of the same item; do not double-count an item visible in multiple images.",
        "Return one item row per category with a count and approximate bounding dimensions in meters.",
        "Dimensions are estimates, not measurements. If the photos provide no reliable scale reference, state this in warnings and use low per-item confidence.",
        "Do not claim precise physical measurement from perspective alone. Mark fragile or non-stackable items as stackable=false.",
        "Use evidence to briefly describe visible cues. If the images do not show storage items, return an empty items array.",
        "Write every text field in Brazilian Portuguese (pt-BR): category is a short item name such as \"sofá de 3 lugares\", \"caixa média\" or \"geladeira\"; evidence and warnings are full sentences in Portuguese.",
      ].join(" "),
    }];
    for (const photo of input.photos) {
      const image = await this.imageReader(input.tenantId, photo.assetId);
      let binary = "";
      for (let offset = 0; offset < image.bytes.length; offset += 0x8000) {
        binary += String.fromCharCode(...image.bytes.subarray(offset, Math.min(offset + 0x8000, image.bytes.length)));
      }
      const dataUrl = "data:" + image.mimeType + ";base64," + btoa(binary);
      content.push({ type: "input_image", image_url: dataUrl, detail: "high" });
    }

    const response = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { authorization: "Bearer " + this.apiKey, "content-type": "application/json" },
      body: JSON.stringify({
        model: this.model,
        store: false,
        input: [{ role: "user", content }],
        text: {
          format: { type: "json_schema", name: "storage_inventory", strict: true, schema },
        },
      }),
      // Stay well inside the serverless function time limit.
      signal: AbortSignal.timeout(120_000),
    });
    if (!response.ok) throw new Error("vision_provider_http_" + response.status);
    const body = await response.json().catch(() => { throw new Error("vision_provider_invalid_json"); }) as any;
    const refusal = body.output?.flatMap((item: any) => item.content ?? []).find((part: any) => part.type === "refusal");
    if (refusal) throw new Error("vision_provider_refusal");
    if (body.status === "incomplete") throw new Error("vision_provider_incomplete");
    const output = body.output_text ?? body.output?.flatMap((item: any) => item.content ?? []).find((part: any) => part.type === "output_text")?.text;
    if (typeof output !== "string") throw new Error("vision_provider_empty_output");
    const parsed = JSON.parse(output) as { items: VisionAnalysis["items"]; warnings: string[] };
    if (!Array.isArray(parsed.items) || !Array.isArray(parsed.warnings)) throw new Error("vision_provider_invalid_schema");
    const items = parsed.items.map((item) => {
      const dims = item.dimensionsM;
      if (!item.category || !Number.isInteger(item.quantity) || item.quantity < 1 || item.quantity > 500 ||
          ![dims.length, dims.width, dims.height].every((n) => Number.isFinite(n) && n > 0 && n <= 20) ||
          !Number.isFinite(item.confidence) || item.confidence < 0 || item.confidence > 1) {
        throw new Error("vision_provider_invalid_item");
      }
      return item;
    });
    const mean = items.length ? items.reduce((sum, item) => sum + item.confidence, 0) / items.length : 0;
    return {
      provider: this.providerName, model: this.model, promptVersion: "storage-inventory-2-pt-br",
      items, confidence: mean >= 0.8 ? "high" : mean >= 0.55 ? "medium" : "low",
      warnings: parsed.warnings,
    };
  }
}