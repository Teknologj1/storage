import Anthropic from "@anthropic-ai/sdk";
import type { PhotoAsset, VisionAnalysis } from "@espaco/estimation";
import type { VisionAnalysisProvider } from "./index.js";
import type { ImageReader } from "./openai.js";
import { INVENTORY_INSTRUCTIONS, INVENTORY_SCHEMA, PROMPT_VERSION, overallConfidence, parseInventory, toBase64 } from "./prompt.js";

export const DEFAULT_ANTHROPIC_VISION_MODEL = "claude-opus-5-5";

type ImageMediaType = "image/jpeg" | "image/png" | "image/webp";
const IMAGE_TYPES = new Set<string>(["image/jpeg", "image/png", "image/webp"]);

export class AnthropicVisionProvider implements VisionAnalysisProvider {
  readonly providerName = "anthropic";
  private readonly client: Anthropic;

  constructor(
    apiKey: string,
    private readonly model: string,
    private readonly imageReader: ImageReader["read"],
    fetchImpl?: typeof fetch,
  ) {
    // One retry for transient errors; keep the worst case (2 × 90 s) inside the API function's time limit.
    this.client = new Anthropic({ apiKey, timeout: 90_000, maxRetries: 1, ...(fetchImpl ? { fetch: fetchImpl } : {}) });
  }

  async analyze(input: { tenantId: string; photos: PhotoAsset[] }): Promise<VisionAnalysis> {
    const content: Anthropic.Beta.BetaContentBlockParam[] = [];
    for (const [index, photo] of input.photos.entries()) {
      const image = await this.imageReader(input.tenantId, photo.assetId);
      if (!IMAGE_TYPES.has(image.mimeType)) throw new Error("vision_provider_unsupported_image");
      content.push({ type: "text", text: "Foto " + (index + 1) + ":" });
      content.push({ type: "image", source: { type: "base64", media_type: image.mimeType as ImageMediaType, data: toBase64(image.bytes) } });
    }
    content.push({ type: "text", text: "Liste os itens a guardar seguindo as regras." });

    let response: Anthropic.Beta.BetaMessage;
    try {
      response = await this.client.beta.messages.create({
        model: this.model,
        max_tokens: 16000,
        system: INVENTORY_INSTRUCTIONS,
        messages: [{ role: "user", content }],
        output_config: { effort: "medium", format: { type: "json_schema", schema: INVENTORY_SCHEMA as unknown as Record<string, unknown> } },
        // If the model declines, the API retries on Anthropic's recommended fallback model in the same call.
        // Haiku models have no server-side fallback, so the parameter is left out for them.
        ...(this.model.includes("haiku") ? {} : { betas: ["server-side-fallback-2026-07-01"], fallbacks: "default" as const }),
      });
    } catch (error) {
      if (error instanceof Anthropic.APIConnectionTimeoutError) throw new Error("vision_provider_timeout");
      if (error instanceof Anthropic.APIError && typeof error.status === "number") throw new Error("vision_provider_http_" + error.status);
      throw new Error("vision_provider_unavailable");
    }

    if (response.stop_reason === "refusal") throw new Error("vision_provider_refusal");
    if (response.stop_reason === "max_tokens") throw new Error("vision_provider_incomplete");
    const text = response.content.find((block): block is Anthropic.Beta.BetaTextBlock => block.type === "text")?.text;
    if (typeof text !== "string") throw new Error("vision_provider_empty_output");
    let json: unknown;
    try { json = JSON.parse(text); } catch { throw new Error("vision_provider_invalid_json"); }
    const { items, warnings } = parseInventory(json);
    return {
      provider: this.providerName, model: response.model, promptVersion: PROMPT_VERSION,
      items, confidence: overallConfidence(items), warnings,
      usage: { inputTokens: response.usage.input_tokens, outputTokens: response.usage.output_tokens },
    };
  }
}
