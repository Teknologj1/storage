import type { PhotoAsset, VisionAnalysis } from "@espaco/estimation";
import type { VisionAnalysisProvider } from "./index.js";
import { INVENTORY_INSTRUCTIONS, INVENTORY_SCHEMA, PROMPT_VERSION, overallConfidence, parseInventory, toBase64 } from "./prompt.js";

export interface ImageReader {
  read(tenantId: string, assetId: string): Promise<{ mimeType: string; bytes: Uint8Array }>;
}

export class OpenAIVisionProvider implements VisionAnalysisProvider {
  readonly providerName = "openai";
  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    private readonly imageReader: ImageReader["read"],
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async analyze(input: { tenantId: string; photos: PhotoAsset[] }): Promise<VisionAnalysis> {
    const content: Array<Record<string, unknown>> = [{ type: "input_text", text: INVENTORY_INSTRUCTIONS }];
    for (const photo of input.photos) {
      const image = await this.imageReader(input.tenantId, photo.assetId);
      content.push({ type: "input_image", image_url: "data:" + image.mimeType + ";base64," + toBase64(image.bytes), detail: "high" });
    }

    const response = await this.fetchImpl("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { authorization: "Bearer " + this.apiKey, "content-type": "application/json" },
      body: JSON.stringify({
        model: this.model,
        store: false,
        input: [{ role: "user", content }],
        text: { format: { type: "json_schema", name: "storage_inventory", strict: true, schema: INVENTORY_SCHEMA } },
      }),
      // Stay inside the API function's time limit.
      signal: AbortSignal.timeout(100_000),
    });
    if (!response.ok) throw new Error("vision_provider_http_" + response.status);
    const body = await response.json().catch(() => { throw new Error("vision_provider_invalid_json"); }) as any;
    const refusal = body.output?.flatMap((item: any) => item.content ?? []).find((part: any) => part.type === "refusal");
    if (refusal) throw new Error("vision_provider_refusal");
    if (body.status === "incomplete") throw new Error("vision_provider_incomplete");
    const output = body.output_text ?? body.output?.flatMap((item: any) => item.content ?? []).find((part: any) => part.type === "output_text")?.text;
    if (typeof output !== "string") throw new Error("vision_provider_empty_output");
    let json: unknown;
    try { json = JSON.parse(output); } catch { throw new Error("vision_provider_invalid_json"); }
    const { items, warnings } = parseInventory(json);
    const usage = body.usage && Number.isFinite(body.usage.input_tokens)
      ? { usage: { inputTokens: Number(body.usage.input_tokens), outputTokens: Number(body.usage.output_tokens ?? 0) } }
      : {};
    return {
      provider: this.providerName, model: typeof body.model === "string" ? body.model : this.model, promptVersion: PROMPT_VERSION,
      items, confidence: overallConfidence(items), warnings, ...usage,
    };
  }
}
