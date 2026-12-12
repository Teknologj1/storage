import assert from "node:assert/strict";
import test from "node:test";
import { AnthropicVisionProvider } from "../src/anthropic.ts";
import { OpenAIVisionProvider } from "../src/openai.ts";
import { INVENTORY_INSTRUCTIONS, PROMPT_VERSION, parseInventory } from "../src/prompt.ts";

const photos = [
  { assetId: "a1", sha256: "x".repeat(64), view: "unknown" as const },
  { assetId: "a2", sha256: "y".repeat(64), view: "unknown" as const },
];
const readImage = async (_tenantId: string, assetId: string) => ({ mimeType: "image/jpeg", bytes: new TextEncoder().encode("jpeg-" + assetId) });
const inventory = {
  items: [
    { category: "sofá de 3 lugares", quantity: 1, dimensionsM: { length: 2.1, width: 0.9, height: 0.9 }, confidence: 0.85, stackable: false, upright: true, evidence: "Sofá ao lado da porta." },
    { category: "caixa média", quantity: 6, dimensionsM: { length: 0.5, width: 0.4, height: 0.4 }, confidence: 0.7, stackable: true, evidence: "Caixas fechadas no canto." },
  ],
  warnings: ["Fotografe também o quarto."],
};

function claudeMessage(overrides: Record<string, unknown> = {}) {
  return {
    id: "msg_test", type: "message", role: "assistant", model: "claude-opus-5-5",
    content: [{ type: "text", text: JSON.stringify(inventory) }],
    stop_reason: "end_turn", stop_sequence: null,
    usage: { input_tokens: 9100, output_tokens: 820 },
    ...overrides,
  };
}

function recordingFetch(respond: () => Response) {
  const calls: Array<{ url: string; headers: Headers; body: any }> = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, headers: new Headers(init?.headers), body: init?.body ? JSON.parse(String(init.body)) : undefined });
    return respond();
  }) as typeof fetch;
  return { impl, calls };
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("parseInventory accepts a valid answer and rejects broken items", () => {
  const parsed = parseInventory(inventory);
  assert.equal(parsed.items.length, 2);
  assert.deepEqual(parsed.warnings, ["Fotografe também o quarto."]);
  assert.throws(() => parseInventory({ items: "x", warnings: [] }), /vision_provider_invalid_schema/);
  assert.throws(() => parseInventory({ items: [{ ...inventory.items[0], quantity: 0 }], warnings: [] }), /vision_provider_invalid_item/);
  assert.throws(() => parseInventory({ items: [{ ...inventory.items[0], dimensionsM: { length: 30, width: 1, height: 1 } }], warnings: [] }), /vision_provider_invalid_item/);
  // upright: kept for the sofa, false when missing, and never together with stackable.
  assert.deepEqual(parsed.items.map((item) => item.upright), [true, false]);
  const { upright: _omitted, ...withoutUpright } = inventory.items[0]!;
  assert.equal(parseInventory({ items: [withoutUpright], warnings: [] }).items[0]!.upright, false);
  assert.equal(parseInventory({ items: [{ ...inventory.items[1], upright: true }], warnings: [] }).items[0]!.upright, false);
});

test("Claude provider sends the photos with structured output and fallback, and returns the inventory", async () => {
  const { impl, calls } = recordingFetch(() => json(claudeMessage()));
  const provider = new AnthropicVisionProvider("sk-ant-test", "claude-opus-5-5", readImage, impl);
  const analysis = await provider.analyze({ tenantId: "t1", photos });

  assert.equal(analysis.provider, "anthropic");
  assert.equal(analysis.model, "claude-opus-5-5");
  assert.equal(analysis.promptVersion, PROMPT_VERSION);
  assert.equal(analysis.items.length, 2);
  assert.equal(analysis.confidence, "medium");
  assert.deepEqual(analysis.usage, { inputTokens: 9100, outputTokens: 820 });

  assert.equal(calls.length, 1);
  const call = calls[0]!;
  assert.match(call.url, /\/v1\/messages/);
  assert.match(call.headers.get("anthropic-beta") ?? "", /server-side-fallback-2026-07-01/);
  assert.equal(call.body.model, "claude-opus-5-5");
  assert.equal(call.body.fallbacks, "default");
  assert.equal(call.body.system, INVENTORY_INSTRUCTIONS);
  assert.equal(call.body.output_config.effort, "medium");
  assert.equal(call.body.output_config.format.type, "json_schema");
  const images = call.body.messages[0].content.filter((block: any) => block.type === "image");
  assert.equal(images.length, 2);
  assert.equal(images[0].source.media_type, "image/jpeg");
  assert.equal(images[0].source.data, Buffer.from("jpeg-a1").toString("base64"));
});

test("Claude provider reports refusals, cut answers, invalid JSON and HTTP errors", async () => {
  const cases: Array<[Record<string, unknown>, RegExp]> = [
    [{ stop_reason: "refusal", content: [] }, /vision_provider_refusal/],
    [{ stop_reason: "max_tokens" }, /vision_provider_incomplete/],
    [{ content: [{ type: "text", text: "não é JSON" }] }, /vision_provider_invalid_json/],
    [{ content: [{ type: "text", text: JSON.stringify({ items: [{ category: "x" }], warnings: [] }) }] }, /vision_provider_invalid_item/],
  ];
  for (const [overrides, error] of cases) {
    const { impl } = recordingFetch(() => json(claudeMessage(overrides)));
    await assert.rejects(new AnthropicVisionProvider("k", "claude-opus-5-5", readImage, impl).analyze({ tenantId: "t1", photos }), error);
  }
  const { impl } = recordingFetch(() => json({ type: "error", error: { type: "invalid_request_error", message: "bad" } }, 400));
  await assert.rejects(new AnthropicVisionProvider("k", "claude-opus-5-5", readImage, impl).analyze({ tenantId: "t1", photos }), /vision_provider_http_400/);
});

test("OpenAI provider uses the same instructions and records token usage", async () => {
  const { impl, calls } = recordingFetch(() => json({
    status: "completed", model: "gpt-5.4-mini", output_text: JSON.stringify(inventory),
    usage: { input_tokens: 7000, output_tokens: 600 },
  }));
  const analysis = await new OpenAIVisionProvider("sk-test", "gpt-5.4-mini", readImage, impl).analyze({ tenantId: "t1", photos });
  assert.equal(analysis.provider, "openai");
  assert.equal(analysis.promptVersion, PROMPT_VERSION);
  assert.equal(analysis.items.length, 2);
  assert.deepEqual(analysis.usage, { inputTokens: 7000, outputTokens: 600 });
  const content = calls[0]!.body.input[0].content;
  assert.equal(content[0].text, INVENTORY_INSTRUCTIONS);
  assert.equal(content.filter((part: any) => part.type === "input_image").length, 2);
  assert.equal(calls[0]!.body.store, false);
});
