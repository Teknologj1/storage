import Fastify from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { ALGORITHM_VERSION, recommendBox, type DetectedItem, type EstimateRequest, type EstimateResult, type StorageBox, type VisionAnalysis } from "@espaco/estimation";
import { DemoVisionProvider } from "@espaco/vision-provider";
import { OpenAIVisionProvider } from "@espaco/vision-provider/openai.js";
import { LocalImageStorage, SupabaseImageStorage } from "./image-storage.js";
import { PostgresStore } from "./persistence.js";
import type { AuditEvent, AuditEventType } from "@espaco/audit";
import type { VisionAnalysisProvider } from "@espaco/vision-provider";

const MAX_UPLOAD_BYTES = process.env.VERCEL ? 4 * 1024 * 1024 : 8 * 1024 * 1024;
export const app = Fastify({ logger: true, bodyLimit: MAX_UPLOAD_BYTES + 512 * 1024 });
const allowedOrigins = new Set([
  ...(process.env.ALLOWED_ORIGINS ?? "http://127.0.0.1:5173,http://localhost:5173").split(",").map((s) => s.trim()),
  ...(process.env.VERCEL_URL ? [`https://${process.env.VERCEL_URL}`] : []),
  ...(process.env.VERCEL_PROJECT_PRODUCTION_URL ? [`https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}`] : []),
]);
await app.register(cors, { origin: (origin, callback) => {
  if (!origin || allowedOrigins.has(origin)) callback(null, true);
  else callback(new Error("origin not allowed"), false);
} });
await app.register(multipart, { limits: { files: 1, fileSize: MAX_UPLOAD_BYTES, fields: 0 } });

const databaseUrl = process.env.DATABASE_URL ?? process.env.POSTGRES_URL ?? (process.env.VERCEL ? "" : "postgres://espaco:local_dev_only@127.0.0.1:5434/espaco_certo");
if (!databaseUrl) throw new Error("DATABASE_URL is required in the Vercel environment");
const store = new PostgresStore(databaseUrl);
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseServerKey = process.env.SUPABASE_SECRET_KEY ?? process.env.SUPABASE_SERVICE_ROLE_KEY;
const imageStorage = supabaseUrl && supabaseServerKey
  ? new SupabaseImageStorage(supabaseUrl, supabaseServerKey, process.env.SUPABASE_STORAGE_BUCKET)
  : process.env.VERCEL
    ? (() => { throw new Error("SUPABASE_URL and SUPABASE_SECRET_KEY (or legacy SUPABASE_SERVICE_ROLE_KEY) are required in the Vercel environment"); })()
    : new LocalImageStorage(process.env.UPLOAD_DIR);
await store.init(await readFile(new URL(
  process.env.VERCEL ? "./migrations/001_init.sql" : "../migrations/001_init.sql",
  import.meta.url,
), "utf8"));
const demoBoxes: StorageBox[] = [
  { id: "box-p", label: "Box P · 3 m²", usableLengthM: 1.5, usableWidthM: 2, usableHeightM: 2.5, doorWidthM: 0.9, doorHeightM: 2, available: true },
  { id: "box-m", label: "Box M · 6 m²", usableLengthM: 2, usableWidthM: 3, usableHeightM: 2.5, doorWidthM: 1.2, doorHeightM: 2, available: true },
  { id: "box-g", label: "Box G · 9 m²", usableLengthM: 3, usableWidthM: 3, usableHeightM: 2.8, doorWidthM: 1.5, doorHeightM: 2.4, available: true },
];
await store.ensureTenant("demo-tenant");
if ((await store.getBoxes("demo-tenant")).length === 0) await store.saveBoxes("demo-tenant", demoBoxes);

const demoVision = new DemoVisionProvider();
const providerMode = process.env.VISION_PROVIDER ?? "demo";
let vision: VisionAnalysisProvider = demoVision;
if (providerMode === "openai") {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) throw new Error("OPENAI_API_KEY is required when VISION_PROVIDER=openai");
  vision = new OpenAIVisionProvider(apiKey, process.env.OPENAI_VISION_MODEL ?? "gpt-5.4-mini", async (tenantId, assetId) => {
    const asset = await store.getAsset(tenantId, assetId);
    if (!asset) throw new Error("photo_asset_not_found");
    return imageStorage.read(asset);
  });
}
const appendAudit = async (event: Omit<AuditEvent, "eventId" | "occurredAt"> & { type: AuditEventType }) =>
  store.append({ ...event, eventId: randomUUID(), occurredAt: new Date().toISOString() });

async function pruneExpiredPhotos(): Promise<number> {
  let deleted = 0;
  for (const asset of await store.listExpiredAssets()) {
    await imageStorage.delete(asset);
    await store.deleteAsset(asset.assetId);
    deleted += 1;
  }
  return deleted;
}

if (!process.env.VERCEL) void pruneExpiredPhotos().catch((error) => app.log.error({ err: error }, "initial photo cleanup failed"));

app.get("/api/healthz", async () => ({ status: "ok", service: "space-estimation-api", version: "0.2.0" }));
app.get("/api/internal/cleanup", async (request, reply) => {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.authorization !== `Bearer ${secret}`) return reply.code(401).send({ error: "unauthorized" });
  return { deleted: await pruneExpiredPhotos() };
});
app.get("/api/v1/meta", async () => ({
  visionProvider: vision.providerName, providerMode, uploadMaxBytes: MAX_UPLOAD_BYTES,
  allowedImageTypes: ["image/jpeg", "image/png", "image/webp"],
  photoRetentionHours: 24,
}));

app.post<{ Querystring: { tenantId?: string } }>("/api/v1/uploads", async (request, reply) => {
  const tenantId = request.query.tenantId;
  if (!tenantId) return reply.code(400).send({ error: "tenant_required" });
  const part = await request.file();
  if (!part) return reply.code(400).send({ error: "image_required" });
  const bytes = await part.toBuffer();
  if (!LocalImageStorage.isValidImage(part.mimetype, bytes)) return reply.code(415).send({ error: "unsupported_or_invalid_image" });
  const asset = await imageStorage.save(tenantId, part.mimetype, bytes);
  try { await store.addAsset(asset); }
  catch (error) { await imageStorage.delete(asset); throw error; }
  return reply.code(201).send({
    assetId: asset.assetId, sha256: asset.sha256, view: "unknown",
    mimeType: asset.mimeType, byteSize: asset.byteSize, expiresInHours: 24,
  });
});

app.get<{ Querystring: { tenantId?: string } }>("/api/v1/boxes", async (request) => {
  const tenantId = request.query.tenantId ?? "demo-tenant";
  return store.getBoxes(tenantId);
});
app.put<{ Body: { tenantId?: string; boxes?: StorageBox[] } }>("/api/v1/boxes", async (request, reply) => {
  const { tenantId, boxes } = request.body ?? {};
  if (!tenantId || !Array.isArray(boxes) || boxes.length === 0 || boxes.some((box) =>
    !box.id || !box.label || typeof box.available !== "boolean" ||
    [box.usableLengthM, box.usableWidthM, box.usableHeightM, box.doorWidthM, box.doorHeightM].some((n) => !Number.isFinite(n) || n <= 0)
  )) return reply.code(400).send({ error: "invalid_box_catalog" });
  await store.saveBoxes(tenantId, boxes);
  return { tenantId, boxes };
});
app.get<{ Querystring: { tenantId?: string } }>("/api/v1/estimates", async (request) =>
  store.listEstimates(request.query.tenantId ?? "demo-tenant"));

app.post<{ Body: Partial<EstimateRequest> }>("/api/v1/estimates", async (request, reply) => {
  const body = request.body;
  if (!body?.tenantId || body.consentAccepted !== true || !Array.isArray(body.photos) || body.photos.length < 2 || body.photos.length > 8) {
    return reply.code(400).send({ error: "invalid_request", message: "Aceite o processamento e informe tenantId e de duas a oito fotos." });
  }
  const photos = body.photos;
  const photoAssets = await Promise.all(photos.map(async (photo) => ({
    photo,
    asset: await store.getAsset(body.tenantId!, photo.assetId),
  })));
  if (photoAssets.some(({ photo, asset }) => !asset || asset.sha256 !== photo.sha256)) {
    return reply.code(400).send({ error: "invalid_photo_reference", message: "Uma ou mais fotos não pertencem a este tenant ou expiraram." });
  }
  const estimateId = randomUUID();
  const createdAt = new Date().toISOString();
  const initialAnalysis: VisionAnalysis = {
    provider: vision.providerName, model: "pending", promptVersion: "pending",
    items: [], confidence: "low", warnings: [],
  };
  const initialResult: EstimateResult = {
    estimateId, createdAt, status: "needs_review", algorithmVersion: ALGORITHM_VERSION,
    totalVolumeM3: 0, estimatedFloorAreaM2: 0, confidence: "low", items: [], alternatives: [],
    warnings: ["Análise visual em andamento."],
  };
  await store.createEstimate({ estimateId, tenantId: body.tenantId, analysis: initialAnalysis, result: initialResult });
  await appendAudit({
    estimateId, tenantId: body.tenantId, type: "estimate.requested", actor: "system",
    payload: { consentAccepted: body.consentAccepted, photoCount: body.photos.length, photoHashes: body.photos.map((photo) => photo.sha256), externalReference: body.externalReference ?? null },
  });
  await appendAudit({
    estimateId, tenantId: body.tenantId, type: "photos.accepted", actor: "system",
    payload: { assetIds: body.photos.map((photo) => photo.assetId), retentionHours: 24 },
  });
  try {
    const analysis = await vision.analyze({ tenantId: body.tenantId, photos: body.photos });
    const boxes = await store.getBoxes(body.tenantId);
    const provisional = recommendBox(estimateId, analysis, boxes);
    const { recommendation: _notExposedBeforeReview, ...draft } = provisional;
    const result: EstimateResult = {
      ...draft, status: "needs_review", createdAt,
      warnings: [...draft.warnings, "Revise itens e dimensões e confirme antes da recomendação final."],
    };
    await store.updateEstimate(estimateId, analysis, result);
    await appendAudit({
      estimateId, tenantId: body.tenantId, type: "vision.completed", actor: "system",
      payload: { provider: analysis.provider, model: analysis.model, promptVersion: analysis.promptVersion, confidence: analysis.confidence },
    });
    return reply.code(201).send(result);
  } catch (error) {
    const failed: EstimateResult = { ...initialResult, warnings: ["Não foi possível analisar as fotos. Tente novamente ou encaminhe para atendimento."] };
    await store.updateEstimate(estimateId, initialAnalysis, failed);
    await appendAudit({
      estimateId, tenantId: body.tenantId, type: "estimate.failed", actor: "system",
      payload: { error: error instanceof Error ? error.name : "unknown" },
    });
    request.log.error({ err: error, estimateId }, "estimate analysis failed");
    return reply.code(502).send({ error: "analysis_failed", estimateId });
  }
});

app.put<{ Params: { id: string }; Body: { items?: DetectedItem[] } }>("/api/v1/estimates/:id/review", async (request, reply) => {
  const record = await store.getEstimate(request.params.id);
  if (!record) return reply.code(404).send({ error: "estimate_not_found" });
  const items = request.body?.items;
  if (!Array.isArray(items) || items.length === 0 || items.some((item) => !item.category || !Number.isInteger(item.quantity) || item.quantity < 0 ||
    [item.dimensionsM?.length, item.dimensionsM?.width, item.dimensionsM?.height].some((n) => !Number.isFinite(n) || n <= 0))) {
    return reply.code(400).send({ error: "invalid_review_items" });
  }
  const analysis = { ...record.analysis, items };
  const boxes = await store.getBoxes(record.tenantId);
  const calculated = recommendBox(request.params.id, analysis, boxes);
  const result: EstimateResult = {
    ...calculated,
    ...(record.result.createdAt ? { createdAt: record.result.createdAt } : {}),
  };
  await store.updateEstimate(request.params.id, analysis, result);
  await appendAudit({
    estimateId: request.params.id, tenantId: record.tenantId, type: "inventory.reviewed", actor: "customer",
    payload: { items },
  });
  await appendAudit({
    estimateId: request.params.id, tenantId: record.tenantId, type: "recommendation.generated", actor: "system",
    payload: { algorithmVersion: result.algorithmVersion, status: result.status, recommendedBoxId: result.recommendation?.box.id ?? null },
  });
  return result;
});

app.get<{ Params: { id: string } }>("/api/v1/estimates/:id", async (request, reply) => {
  const record = await store.getEstimate(request.params.id);
  if (!record) return reply.code(404).send({ error: "estimate_not_found" });
  return record.result;
});
app.get<{ Params: { id: string } }>("/api/v1/estimates/:id/audit", async (request, reply) => {
  const record = await store.getEstimate(request.params.id);
  if (!record) return reply.code(404).send({ error: "estimate_not_found" });
  return store.listByEstimate(request.params.id);
});

if (!process.env.VERCEL) {
  const cleanupTimer = setInterval(() => { void pruneExpiredPhotos().catch((error) => app.log.error({ err: error }, "photo cleanup failed")); }, 60 * 60 * 1000);
  app.addHook("onClose", async () => { clearInterval(cleanupTimer); await store.close(); });
}
