// Compares the AI vision providers on real cases: the same photos and prompt for each one, measured against
// the list the team wrote by hand. Writes a report in Portuguese (eval/relatorio-<data>.md) and the raw results.
//
// Usage (from the repository root):
//   OPENAI_API_KEY=... ANTHROPIC_API_KEY=... pnpm avaliar-visao [pasta-dos-casos] [--provedores openai,anthropic]
// Case folders, the inventario.json format and the optional eval/boxes.json: docs/avaliacao-visao.md.
// The eval/ folder holds customers' photos and is not committed (.gitignore).
import { createHash } from "node:crypto";
import { readdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  confidenceLabel, estimateSpace, findTypicalItem, formatNumber, recommendBox,
  type DetectedItem, type PhotoAsset, type StorageBox, type VisionAnalysis,
} from "@espaco/estimation";
import type { VisionAnalysisProvider } from "@espaco/vision-provider";
import { AnthropicVisionProvider, DEFAULT_ANTHROPIC_VISION_MODEL } from "@espaco/vision-provider/anthropic.js";
import { OpenAIVisionProvider } from "@espaco/vision-provider/openai.js";
import { PROMPT_VERSION } from "@espaco/vision-provider/prompt.js";
import { DEMO_BOXES } from "../src/demo-catalog.js";

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const IMAGE_TYPES: Record<string, string> = { ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp" };
/** The site sends photos up to 3 MB as they are and reduces bigger ones to 2048 px; do the same before running. */
const MAX_PHOTO_BYTES = 3 * 1024 * 1024;
/** US$ per million tokens (input, output). Others: PRECO_OPENAI=entrada/saida or PRECO_ANTHROPIC=entrada/saida. */
const KNOWN_PRICES: Record<string, [number, number]> = { "claude-opus-5-5": [4, 20] };

interface CaseItem { nome: string; qtd?: number; a?: number; l?: number; p?: number; empilha?: boolean; emPe?: boolean }
interface CaseFile { descricao?: string; boxCerto?: string; itens: CaseItem[] }
interface Run {
  provider: string; model: string; durationMs: number; error?: string;
  items?: DetectedItem[]; warnings?: string[]; confidence?: string;
  volumeM3?: number; areaM2?: number; boxId?: string | null;
  inputTokens?: number | undefined; outputTokens?: number | undefined; costUsd?: number | null;
}
interface CaseResult {
  name: string; description: string; photos: string[]; typicalSizes: string[];
  reference: { items: DetectedItem[]; volumeM3: number; areaM2: number; boxId: string | null; boxGiven: boolean };
  runs: Run[];
}

function fail(message: string): never {
  console.error("Erro: " + message);
  process.exit(1);
}

function parseArgs(argv: string[]): { folder: string; providers: string[] } {
  let folder = path.join(REPO_ROOT, "eval");
  let providers = ["openai", "anthropic"];
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--") continue;
    if (arg === "--provedores") providers = (argv[++i] ?? "").split(",").map((p) => p.trim()).filter(Boolean);
    else folder = path.resolve(process.env.INIT_CWD ?? process.cwd(), arg);
  }
  if (!providers.length || providers.some((p) => p !== "openai" && p !== "anthropic")) fail('--provedores aceita "openai", "anthropic" ou os dois, separados por vírgula.');
  return { folder, providers };
}

function makeProviders(names: string[], readImage: (assetId: string) => Promise<{ mimeType: string; bytes: Uint8Array }>): VisionAnalysisProvider[] {
  const reader = (_tenantId: string, assetId: string) => readImage(assetId);
  return names.map((name) => {
    if (name === "openai") {
      const key = process.env.OPENAI_API_KEY ?? fail("defina OPENAI_API_KEY (ou rode com --provedores anthropic).");
      return new OpenAIVisionProvider(key, process.env.OPENAI_VISION_MODEL ?? "gpt-5.4-mini", reader);
    }
    const key = process.env.ANTHROPIC_API_KEY ?? fail("defina ANTHROPIC_API_KEY (ou rode com --provedores openai).");
    return new AnthropicVisionProvider(key, process.env.ANTHROPIC_VISION_MODEL ?? DEFAULT_ANTHROPIC_VISION_MODEL, reader);
  });
}

function price(provider: string, model: string): [number, number] | undefined {
  const custom = process.env["PRECO_" + provider.toUpperCase()];
  if (custom) {
    const [input, output] = custom.split("/").map(Number);
    if (Number.isFinite(input) && Number.isFinite(output)) return [input!, output!];
    fail("PRECO_" + provider.toUpperCase() + ' deve ser "entrada/saida" em US$ por milhão de tokens, por exemplo 4/20.');
  }
  return KNOWN_PRICES[model];
}

/** Reference list: measures from inventario.json, or the typical size of a known item when a measure is missing. */
function referenceItems(file: CaseFile, caseName: string): { items: DetectedItem[]; typicalSizes: string[] } {
  if (!Array.isArray(file.itens) || !file.itens.length) fail(caseName + "/inventario.json precisa de uma lista \"itens\".");
  const typicalSizes: string[] = [];
  const items = file.itens.map((entry, index): DetectedItem => {
    const where = caseName + "/inventario.json, item " + (index + 1);
    if (typeof entry.nome !== "string" || !entry.nome.trim()) fail(where + ": informe o \"nome\".");
    const typical = findTypicalItem(entry.nome);
    const measured = [entry.a, entry.l, entry.p].every((n) => typeof n === "number" && n > 0 && n <= 20);
    if (!measured && !typical) fail(where + " (" + entry.nome + "): informe a, l e p em metros. Sem medidas, só nomes da lista de tamanhos típicos.");
    if (!measured) typicalSizes.push(entry.nome);
    return {
      category: entry.nome.trim(), quantity: entry.qtd ?? 1, confidence: 1, evidence: "lista de referência",
      stackable: entry.empilha ?? typical?.stackable ?? false,
      upright: !(entry.empilha ?? typical?.stackable ?? false) && (entry.emPe ?? typical?.upright ?? false),
      dimensionsM: measured
        ? { height: entry.a!, length: entry.l!, width: entry.p! }
        : { height: typical!.height, length: typical!.length, width: typical!.width },
    };
  });
  return { items, typicalSizes };
}

const STOP_WORDS = new Set(["de", "do", "da", "dos", "das", "com", "para", "e", "o", "a", "um", "uma"]);
/** Rough kind of an item, to compare lists: "Geladeira duplex" and "geladeira" are both "geladeira". */
function kind(name: string): string {
  const words = name.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9 -]/g, " ").split(/\s+/)
    .filter((word) => word && !STOP_WORDS.has(word));
  return (words[0] ?? name).replace(/s$/, "");
}
function countByKind(items: DetectedItem[]): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) counts.set(kind(item.category), (counts.get(kind(item.category)) ?? 0) + item.quantity);
  return counts;
}

const percent = (value: number, reference: number) => reference > 0 ? (value - reference) / reference * 100 : NaN;
const signed = (value: number) => Number.isFinite(value) ? (value > 0 ? "+" : "") + formatNumber(value, 0) + "%" : "—";
const money = (value: number | null | undefined) => value == null ? "—" : "US$ " + formatNumber(value, 4);
const seconds = (ms: number) => formatNumber(ms / 1000, 1) + " s";
const cell = (text: string) => text.replace(/\|/g, "/").replace(/\n/g, " ");

async function runCase(folder: string, name: string, providers: VisionAnalysisProvider[], boxes: StorageBox[]): Promise<CaseResult> {
  const caseDir = path.join(folder, name);
  const file = JSON.parse(await readFile(path.join(caseDir, "inventario.json"), "utf8").catch(() => fail(name + ": falta inventario.json."))) as CaseFile;
  const photoDir = path.join(caseDir, "fotos");
  const photoNames = (await readdir(photoDir).catch(() => fail(name + ": falta a pasta fotos/.")))
    .filter((photo) => IMAGE_TYPES[path.extname(photo).toLowerCase()]).sort();
  if (photoNames.length < 2 || photoNames.length > 8) fail(name + ": use de 2 a 8 fotos JPEG, PNG ou WebP em fotos/ (o site aceita o mesmo).");
  const photos: PhotoAsset[] = [];
  for (const [index, photo] of photoNames.entries()) {
    const full = path.join(photoDir, photo);
    if ((await stat(full)).size > MAX_PHOTO_BYTES) fail(name + "/fotos/" + photo + " tem mais de 3 MB: reduza para 2048 px no lado maior, como o site faz.");
    photos.push({ assetId: full, sha256: createHash("sha256").update(await readFile(full)).digest("hex"), view: index % 2 ? "side" : "front" });
  }
  const { items, typicalSizes } = referenceItems(file, name);
  const space = estimateSpace(items);
  const computed = recommendBox(name, { provider: "referencia", model: "-", promptVersion: "-", items, confidence: "high", warnings: [] }, boxes);
  if (file.boxCerto && !boxes.some((box) => box.id === file.boxCerto)) fail(name + ": boxCerto \"" + file.boxCerto + "\" não está no catálogo (" + boxes.map((box) => box.id).join(", ") + ").");
  const reference = {
    items, volumeM3: space.totalVolumeM3, areaM2: space.estimatedFloorAreaM2,
    boxId: file.boxCerto ?? computed.recommendation?.box.id ?? null, boxGiven: Boolean(file.boxCerto),
  };
  console.log("• " + name + ": " + photos.length + " fotos, " + items.length + " itens na lista");
  const runs = await Promise.all(providers.map(async (provider): Promise<Run> => {
    const startedAt = Date.now();
    try {
      const analysis: VisionAnalysis = await provider.analyze({ tenantId: "avaliacao", photos });
      const durationMs = Date.now() - startedAt;
      const result = estimateSpace(analysis.items);
      const box = recommendBox(name, analysis, boxes).recommendation?.box.id ?? null;
      const prices = price(provider.providerName, analysis.model);
      const costUsd = prices && analysis.usage ? (analysis.usage.inputTokens * prices[0] + analysis.usage.outputTokens * prices[1]) / 1e6 : null;
      console.log("  " + provider.providerName + ": " + analysis.items.length + " linhas, " + seconds(durationMs));
      return {
        provider: provider.providerName, model: analysis.model, durationMs, items: analysis.items, warnings: analysis.warnings,
        confidence: analysis.confidence, volumeM3: result.totalVolumeM3, areaM2: result.estimatedFloorAreaM2, boxId: box,
        inputTokens: analysis.usage?.inputTokens, outputTokens: analysis.usage?.outputTokens, costUsd,
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      console.log("  " + provider.providerName + ": falhou (" + message + ")");
      return { provider: provider.providerName, model: "-", durationMs: Date.now() - startedAt, error: message };
    }
  }));
  return { name, description: file.descricao ?? "", photos: photoNames, typicalSizes, reference, runs };
}

function report(results: CaseResult[], boxes: StorageBox[], catalog: string): string {
  const boxLabel = (id: string | null | undefined) => id == null ? "nenhum comporta" : boxes.find((box) => box.id === id)?.label ?? id;
  const providerNames = [...new Set(results.flatMap((result) => result.runs.map((run) => run.provider)))];
  const lines: string[] = [
    "# Avaliação da IA de visão", "",
    "Gerado em " + new Date().toLocaleString("pt-BR") + " · pedido `" + PROMPT_VERSION + "` · catálogo: " + catalog + " (" + boxes.map((box) => box.label).join(", ") + ").", "",
    "Erro = (IA − referência) ÷ referência. Box certo = o mesmo box da referência (o `boxCerto` do caso ou, sem ele, o box que a lista de referência indica).", "",
    "## Resumo por provedor", "",
    "| Provedor (modelo) | Casos | Falhas | Box certo | Erro médio de volume | Erro médio de área | Tipos de item faltando | Tipos a mais | Tempo médio | Custo médio |",
    "|---|---|---|---|---|---|---|---|---|---|",
  ];
  for (const provider of providerNames) {
    const runs = results.map((result) => ({ result, run: result.runs.find((run) => run.provider === provider)! }));
    const ok = runs.filter(({ run }) => !run.error);
    const mean = (values: number[]) => values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : NaN;
    const missing = ok.map(({ result, run }) => [...countByKind(result.reference.items).keys()].filter((k) => !countByKind(run.items!).has(k)).length);
    const extra = ok.map(({ result, run }) => [...countByKind(run.items!).keys()].filter((k) => !countByKind(result.reference.items).has(k)).length);
    const costs = ok.map(({ run }) => run.costUsd).filter((cost): cost is number => cost != null);
    const models = [...new Set(ok.map(({ run }) => run.model))].join(", ") || "-";
    lines.push("| " + [
      provider + " (" + models + ")", String(runs.length), String(runs.length - ok.length),
      ok.filter(({ result, run }) => run.boxId === result.reference.boxId).length + " de " + ok.length,
      "±" + formatNumber(mean(ok.map(({ result, run }) => Math.abs(percent(run.volumeM3!, result.reference.volumeM3)))), 0) + "%",
      "±" + formatNumber(mean(ok.map(({ result, run }) => Math.abs(percent(run.areaM2!, result.reference.areaM2)))), 0) + "%",
      formatNumber(mean(missing), 1), formatNumber(mean(extra), 1),
      seconds(mean(ok.map(({ run }) => run.durationMs))), costs.length ? money(mean(costs)) : "—",
    ].join(" | ") + " |");
  }
  lines.push("", "Custo: tokens × preço por milhão (US$). Modelos sem preço conhecido: defina PRECO_OPENAI ou PRECO_ANTHROPIC como entrada/saída.", "");
  for (const result of results) {
    lines.push("## " + result.name + (result.description ? " — " + result.description : ""), "",
      "Referência: **" + formatNumber(result.reference.volumeM3) + " m³** · **" + formatNumber(result.reference.areaM2) + " m²** · **" + boxLabel(result.reference.boxId) + "**" +
      (result.reference.boxGiven ? " (informado)" : " (pela lista)") + " · " + result.photos.length + " fotos.");
    if (result.typicalSizes.length) lines.push("", "Sem medidas na lista (usado o tamanho típico): " + result.typicalSizes.join(", ") + ".");
    lines.push("", "| Provedor | Volume | Área | Box | Confiança | Tempo | Tokens (entrada/saída) | Custo |", "|---|---|---|---|---|---|---|---|");
    for (const run of result.runs) {
      if (run.error) { lines.push("| " + run.provider + " | falhou: " + cell(run.error) + " | | | | " + seconds(run.durationMs) + " | | |"); continue; }
      lines.push("| " + [
        run.provider, formatNumber(run.volumeM3!) + " m³ (" + signed(percent(run.volumeM3!, result.reference.volumeM3)) + ")",
        formatNumber(run.areaM2!) + " m² (" + signed(percent(run.areaM2!, result.reference.areaM2)) + ")",
        boxLabel(run.boxId) + (run.boxId === result.reference.boxId ? " ✓" : " ✗"), confidenceLabel(run.confidence ?? "-"), seconds(run.durationMs),
        run.inputTokens != null ? run.inputTokens + " / " + run.outputTokens : "—", money(run.costUsd),
      ].join(" | ") + " |");
    }
    // Quantities by kind of item: the reference next to each provider.
    const ok = result.runs.filter((run) => !run.error);
    const byKind = [countByKind(result.reference.items), ...ok.map((run) => countByKind(run.items!))];
    const kinds = [...new Set(byKind.flatMap((counts) => [...counts.keys()]))].sort();
    lines.push("", "| Tipo de item | Referência | " + ok.map((run) => run.provider).join(" | ") + " |", "|---|---" + "|---".repeat(ok.length) + "|");
    for (const k of kinds) lines.push("| " + k + " | " + byKind.map((counts) => String(counts.get(k) ?? "—")).join(" | ") + " |");
    for (const run of ok) {
      lines.push("", "<details><summary>Lista do " + run.provider + " (" + run.items!.length + " linhas)</summary>", "",
        ...run.items!.map((item) => "- " + cell(item.category) + ": " + item.quantity + " × " +
          [item.dimensionsM.height, item.dimensionsM.length, item.dimensionsM.width].map((n) => formatNumber(n)).join(" × ") + " m" +
          (item.stackable ? ", empilha" : item.upright ? ", em pé" : "") + " · confiança " + formatNumber(item.confidence) + " · " + cell(item.evidence)),
        ...(run.warnings?.length ? ["", "Avisos: " + run.warnings.map(cell).join(" / ")] : []), "", "</details>");
    }
    lines.push("");
  }
  return lines.join("\n");
}

async function main(): Promise<void> {
  const { folder, providers: names } = parseArgs(process.argv.slice(2));
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => fail("pasta de casos não encontrada: " + folder));
  const cases = entries.filter((entry) => entry.isDirectory()).map((entry) => entry.name).sort();
  if (!cases.length) fail("nenhum caso em " + folder + ". Crie uma pasta por caso com fotos/ e inventario.json (docs/avaliacao-visao.md).");
  const customBoxes = await readFile(path.join(folder, "boxes.json"), "utf8").then((text) => JSON.parse(text) as StorageBox[]).catch(() => undefined);
  const boxes = customBoxes ?? DEMO_BOXES;
  const catalog = customBoxes ? "boxes.json" : "catálogo de demonstração";
  const cache = new Map<string, { mimeType: string; bytes: Uint8Array }>();
  const readImage = async (file: string) => {
    if (!cache.has(file)) cache.set(file, { mimeType: IMAGE_TYPES[path.extname(file).toLowerCase()]!, bytes: await readFile(file) });
    return cache.get(file)!;
  };
  const providers = makeProviders(names, readImage);
  console.log("Avaliando " + cases.length + " caso(s) com " + names.join(" e ") + " · catálogo: " + catalog);
  const results: CaseResult[] = [];
  for (const name of cases) results.push(await runCase(folder, name, providers, boxes));
  const stamp = new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  const reportPath = path.join(folder, "relatorio-" + stamp + ".md");
  await writeFile(reportPath, report(results, boxes, catalog));
  await writeFile(path.join(folder, "resultado-" + stamp + ".json"), JSON.stringify(results, null, 2));
  console.log("\nRelatório: " + reportPath);
}

await main();
