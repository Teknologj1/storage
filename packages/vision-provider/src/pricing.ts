/**
 * List prices in US$ per million tokens (input, output), checked in December 2026 on the providers' pages.
 * Used for cost estimates only (evaluation script and the "Comparar IA" screen); billing comes from each provider.
 * Claude Haiku 5.5: price for prompts up to 100K tokens.
 */
export const VISION_PRICES: Record<string, [number, number]> = {
  "gpt-5.4-mini": [0.75, 4.5],
  "claude-opus-5-5": [4, 20],
  "claude-sonnet-5-5": [2, 10],
  "claude-haiku-5-5": [0.1, 0.5],
};

/** Price of a model, also for dated names such as "gpt-5.4-mini-2026-03-17". */
export function visionPrice(model: string): [number, number] | undefined {
  if (VISION_PRICES[model]) return VISION_PRICES[model];
  const key = Object.keys(VISION_PRICES).find((name) => model.startsWith(name + "-"));
  return key ? VISION_PRICES[key] : undefined;
}

/** Cost in US$ of one call, or null when the model or the token counts are unknown. */
export function visionCostUsd(model: string, inputTokens: number | undefined, outputTokens: number | undefined): number | null {
  const price = visionPrice(model);
  if (!price || inputTokens === undefined || outputTokens === undefined) return null;
  return (inputTokens * price[0] + outputTokens * price[1]) / 1_000_000;
}
