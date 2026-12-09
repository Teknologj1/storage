import Fastify, { type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import { randomUUID } from "node:crypto";
import { ALGORITHM_VERSION, recommendBox, type DetectedItem, type EstimateRequest, type EstimateResult, type StorageBox, type VisionAnalysis } from "@espaco/estimation";
import { DemoVisionProvider, type VisionAnalysisProvider } from "@espaco/vision-provider";
import { OpenAIVisionProvider } from "@espaco/vision-provider/openai.js";
import type { AuditEvent, AuditEventType } from "@espaco/audit";
import { ENV, StartupError, configPresence, describeDatabaseError, isVercel, postgresPoolConfig, readEnv } from "./config.js";
import { ALLOWED_IMAGE_TYPES, LocalImageStorage, SupabaseImageStorage, type ImageStorage } from "./image-storage.js";
import { PostgresStore } from "./persistence.js";
import { SCHEMA_SQL } from "./schema.js";

export const API_VERSION = "0.3.0";
const SERVICE_NAME = "space-estimation-api";
const MAX_UPLOAD_BYTES = isVercel ? 4 * 1024 * 1024 : 8 * 1024 * 1024;
const PHOTO_RETENTION_HOURS = 24;
const LOCAL_DATABASE_URL = "postgres://espaco:local_dev_only@127.0.0.1:5434/espaco_certo";
const DEMO_TENANT = "demo-tenant";
const TENANT_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STARTUP_RETRY_MS = 5_000;
const DEMO_BOXES: StorageBox[] = [
  { id: "box-p", label: "Box P · 3 m²", usableLengthM: 1.5, usableWidthM: 2, usableHeightM: 2.5, doorWidthM: 0.9, doorHeightM: 2, available: true },
  { id: "box-m", label: "Box M · 6 m²", usableLengthM: 2, usableWidthM: 3, usableHeightM: 2.5, doorWidthM: 1.2, doorHeightM: 2, available: true },
  { id: "box-g", label: "Box G · 9 m²", usableLengthM: 3, usableWidthM: 3, usableHeightM: 2.8, doorWidthM: 1.5, doorHeightM: 2.4, available: true },
];

/** Routes live under /api. Accept a request whose /api prefix was already stripped by the platform. */
export function normalizeApiPath(url = "/"): string {
  if (url === "/api" || url.startsWith("/api/") || url.startsWith("/api?")) return url;
  return "/api" + (url.startsWith("/") ? url : "/" + url);
}

export const app = Fastify({
  logger: true,
  bodyLimit: MAX_UPLOAD_BYTES + 512 * 1024,
  rewriteUrl: (req) => normalizeApiPath(req.url),
});

// ---------------------------------------------------------------------------
// Origins: same-origin calls (the portal on any Vercel URL or custom domain) are always accepted;
// other browser origins must be listed in ALLOWED_ORIGINS.
const allowedOrigins = new Set([
  ...(readEnv(ENV.allowedOrigins) ?? "http://127.0.0.1:5173,http://localhost:5173").split(",").map((s) => s.trim()).filter(Boolean),
  ...["VERCEL_URL", "VERCEL_BRANCH_URL", "VERCEL_PROJECT_PRODUCTION_URL"].map((name) => process.env[name]).filter(Boolean).map((host) => `https://${host}`),
]);
function requestHosts(request: FastifyRequest): string[] {
  return [request.headers["x-forwarded-host"], request.headers.host]
    .flat().filter((value): value is string => typeof value === "string")
    .flatMap((value) => value.split(",")).map((value) => value.trim().toLowerCase());
}
function isOriginAllowed(request: FastifyRequest): boolean {
  const origin = request.headers.origin;
  if (!origin || allowedOrigins.has(origin)) return true;
  try { return requestHosts(request).includes(new URL(origin).host.toLowerCase()); } catch { return false; }
}
app.addHook("onRequest", async (request, reply) => {
  if (!isOriginAllowed(request)) {
    return reply.code(403).send({ error: "origin_not_allowed", message: "Origem não autorizada. Inclua-a em ALLOWED_ORIGINS." });
  }
});
app.register(cors, { origin: (origin, callback) => callback(null, !origin || allowedOrigins.has(origin)) });
app.register(multipart, { limits: { files: 1, fileSize: MAX_UPLOAD_BYTES, fields: 0 } });

app.setErrorHandler((error: Error & { statusCode?: number; code?: string }, request, reply) => {
  if (error instanceof StartupError) {
    return reply.code(503).send({ error: "service_unavailable", reason: error.code, message: error.message });
  }
  const status = error.statusCode && error.statusCode >= 400 ? error.statusCode : 500;
  if (status >= 500) {
    request.log.error({ err: error }, "request failed");
    return reply.code(status).send({ error: "internal_error", message: "Erro interno da API. Consulte os logs do serviço." });
  }
  if (status === 413) return reply.code(413).send({ error: "image_too_large", message: `Cada imagem pode ter no máximo ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.` });
  // Framework errors (body parsing, content type...) carry English text; answer in Portuguese and keep the code.
  return reply.code(status).send({ error: error.code ?? "bad_request", message: CLIENT_ERROR_MESSAGES[status] ?? "A requisição não pôde ser processada." });
});
const CLIENT_ERROR_MESSAGES: Record<number, string> = {
  400: "Requisição inválida. Confira os dados enviados.",
  401: "Acesso não autorizado.",
  403: "Acesso negado.",
  404: "Endereço não encontrado na API.",
  405: "Método não permitido para este endereço.",
  406: "Formato de resposta não suportado.",
  415: "Tipo de conteúdo não aceito.",
  429: "Muitas requisições. Aguarde um instante e tente novamente.",
};
app.setNotFoundHandler((_request, reply) => reply.code(404).send({ error: "not_found", message: "Endereço não encontrado na API." }));

// ---------------------------------------------------------------------------
// Services (database, image storage, vision provider) are prepared on first use, so a
// configuration problem is reported by /api/readyz instead of crashing the function.
export interface Services {
  store: PostgresStore;
  images: ImageStorage;
  vision: VisionAnalysisProvider;
  providerMode: string;
}
let servicesPromise: Promise<Services> | undefined;
let lastFailure: { error: StartupError; at: number } | undefined;

export function getServices(): Promise<Services> {
  if (!servicesPromise && lastFailure && Date.now() - lastFailure.at < STARTUP_RETRY_MS) return Promise.reject(lastFailure.error);
  servicesPromise ??= createServices().then((services) => {
    lastFailure = undefined;
    return services;
  }, (error: unknown) => {
    servicesPromise = undefined;
    const startupError = error instanceof StartupError ? error : describeDatabaseError(error);
    lastFailure = { error: startupError, at: Date.now() };
    app.log.error({ err: error, code: startupError.code }, "API startup failed");
    throw startupError;
  });
  return servicesPromise;
}

export async function closeServices(): Promise<void> {
  const pending = servicesPromise;
  servicesPromise = undefined;
  if (pending) await (await pending.catch(() => undefined))?.store.close();
}

function visionMode(): string {
  return (readEnv(ENV.visionProvider) ?? "demo").toLowerCase();
}

async function createServices(): Promise<Services> {
  const providerMode = visionMode();
  if (providerMode !== "demo" && providerMode !== "openai") {
    throw new StartupError("vision_provider_invalid", 'VISION_PROVIDER deve ser "demo" ou "openai".');
  }
  const openaiKey = readEnv(ENV.openaiKey);
  if (providerMode === "openai" && !openaiKey) {
    throw new StartupError("openai_key_missing", "VISION_PROVIDER=openai exige OPENAI_API_KEY no serviço da API.");
  }

  const databaseUrl = readEnv(ENV.databaseUrl) ?? (isVercel ? undefined : LOCAL_DATABASE_URL);
  if (!databaseUrl) {
    throw new StartupError("database_url_missing", "Configure DATABASE_URL (ou POSTGRES_URL, criada pela integração Supabase da Vercel) no serviço da API.");
  }
  const supabaseUrl = readEnv(ENV.supabaseUrl);
  const supabaseKey = readEnv(ENV.supabaseKey);
  let images: ImageStorage;
  if (supabaseUrl && supabaseKey) {
    images = new SupabaseImageStorage(supabaseUrl, supabaseKey, readEnv(ENV.supabaseBucket), MAX_UPLOAD_BYTES);
  } else if (isVercel) {
    throw new StartupError("storage_config_missing", supabaseUrl
      ? "Configure SUPABASE_SECRET_KEY (ou SUPABASE_SERVICE_ROLE_KEY) no serviço da API."
      : "Configure SUPABASE_URL e SUPABASE_SECRET_KEY no serviço da API.");
  } else {
    images = new LocalImageStorage(readEnv(ENV.uploadDir));
  }

  const store = new PostgresStore(postgresPoolConfig(databaseUrl), { serverless: isVercel });
  try {
    await store.migrate(SCHEMA_SQL);
    await store.ensureTenant(DEMO_TENANT);
    if ((await store.getBoxes(DEMO_TENANT)).length === 0) await store.saveBoxes(DEMO_TENANT, DEMO_BOXES);
  } catch (error) {
    await store.close().catch(() => undefined);
    throw describeDatabaseError(error);
  }
  try {
    await images.verify();
  } catch (error) {
    await store.close().catch(() => undefined);
    throw error instanceof StartupError ? error : new StartupError("storage_error", "Falha ao preparar o armazenamento de imagens.");
  }

  const vision: VisionAnalysisProvider = providerMode === "openai"
    ? new OpenAIVisionProvider(openaiKey!, readEnv(ENV.openaiModel) ?? "gpt-5.4-mini", async (tenantId, assetId) => {
      const asset = await store.getAsset(tenantId, assetId);
      if (!asset) throw new Error("photo_asset_not_found");
      return images.read(asset);
    })
    : new DemoVisionProvider();
  return { store, images, vision, providerMode };
}

export async function pruneExpiredPhotos({ store, images }: Services): Promise<{ deleted: number; failed: number }> {
  let deleted = 0;
  let failed = 0;
  for (const asset of await store.listExpiredAssets()) {
    try {
      await images.delete(asset);
      await store.deleteAsset(asset.assetId);
      deleted += 1;
    } catch (error) {
      failed += 1;
      app.log.error({ err: error, assetId: asset.assetId }, "photo cleanup failed");
    }
  }
  return { deleted, failed };
}

function tenantFrom(value: unknown): string | undefined {
  return typeof value === "string" && TENANT_RE.test(value) ? value : undefined;
}

// ---------------------------------------------------------------------------
// Health and metadata (no database access)
app.get("/api/healthz", async () => ({ status: "ok", service: SERVICE_NAME, version: API_VERSION }));

app.get("/api/readyz", async (_request, reply) => {
  try {
    const services = await getServices();
    await services.store.ping();
    return {
      status: "ready", service: SERVICE_NAME, version: API_VERSION,
      database: "ok", storage: services.images.driver, visionProvider: services.vision.providerName,
      config: configPresence(),
    };
  } catch (error) {
    const failure = error instanceof StartupError ? error : describeDatabaseError(error);
    return reply.code(503).send({
      status: "unavailable", service: SERVICE_NAME, version: API_VERSION,
      error: { code: failure.code, message: failure.message },
      config: configPresence(),
    });
  }
});

app.get("/api/v1/meta", async () => ({
  version: API_VERSION,
  visionProvider: visionMode(), providerMode: visionMode(), uploadMaxBytes: MAX_UPLOAD_BYTES,
  allowedImageTypes: ALLOWED_IMAGE_TYPES,
  photoRetentionHours: PHOTO_RETENTION_HOURS,
}));

app.get("/api/internal/cleanup", async (request, reply) => {
  const secret = readEnv(ENV.cronSecret);
  if (!secret || request.headers.authorization !== `Bearer ${secret}`) return reply.code(401).send({ error: "unauthorized", message: "Acesso não autorizado." });
  return pruneExpiredPhotos(await getServices());
});

// ---------------------------------------------------------------------------
// Uploads and catalog
app.post<{ Querystring: { tenantId?: string } }>("/api/v1/uploads", async (request, reply) => {
  const tenantId = tenantFrom(request.query.tenantId);
  if (!tenantId) return reply.code(400).send({ error: "tenant_required", message: "Identificação da operação (tenantId) ausente ou inválida." });
  if (!request.isMultipart()) return reply.code(415).send({ error: "multipart_required", message: "Envie a imagem como multipart/form-data." });
  const { store, images } = await getServices();
  const part = await request.file();
  if (!part) return reply.code(400).send({ error: "image_required", message: "Envie uma imagem." });
  const bytes = await part.toBuffer();
  if (!LocalImageStorage.isValidImage(part.mimetype, bytes)) return reply.code(415).send({ error: "unsupported_or_invalid_image", message: "Formato de imagem não aceito. Envie JPEG, PNG ou WebP." });
  const asset = await images.save(tenantId, part.mimetype, bytes);
  try { await store.addAsset(asset); }
  catch (error) { await images.delete(asset).catch(() => undefined); throw error; }
  return reply.code(201).send({
    assetId: asset.assetId, sha256: asset.sha256, view: "unknown",
    mimeType: asset.mimeType, byteSize: asset.byteSize, expiresInHours: PHOTO_RETENTION_HOURS,
  });
});

app.get<{ Querystring: { tenantId?: string } }>("/api/v1/boxes", async (request, reply) => {
  const tenantId = request.query.tenantId === undefined ? DEMO_TENANT : tenantFrom(request.query.tenantId);
  if (!tenantId) return reply.code(400).send({ error: "invalid_tenant", message: "Identificação da operação (tenantId) inválida." });
  const { store } = await getServices();
  return store.getBoxes(tenantId);
});
app.put<{ Body: { tenantId?: string; boxes?: StorageBox[] } }>("/api/v1/boxes", async (request, reply) => {
  const { boxes } = request.body ?? {};
  const tenantId = tenantFrom(request.body?.tenantId);
  if (!tenantId || !Array.isArray(boxes) || boxes.length === 0 || boxes.some((box) =>
    !box || typeof box.id !== "string" || !box.id || typeof box.label !== "string" || !box.label || typeof box.available !== "boolean" ||
    [box.usableLengthM, box.usableWidthM, box.usableHeightM, box.doorWidthM, box.doorHeightM].some((n) => !Number.isFinite(n) || n <= 0)
  ) || new Set(boxes.map((box) => box.id)).size !== boxes.length) return reply.code(400).send({ error: "invalid_box_catalog", message: "Catálogo inválido: use IDs únicos, nomes preenchidos e medidas maiores que zero." });
  const { store } = await getServices();
  await store.saveBoxes(tenantId, boxes);
  return { tenantId, boxes };
});

// ---------------------------------------------------------------------------
// Estimates
const appendAudit = (store: PostgresStore, event: Omit<AuditEvent, "eventId" | "occurredAt"> & { type: AuditEventType }) =>
  store.append({ ...event, eventId: randomUUID(), occurredAt: new Date().toISOString() });

app.get<{ Querystring: { tenantId?: string } }>("/api/v1/estimates", async (request, reply) => {
  const tenantId = request.query.tenantId === undefined ? DEMO_TENANT : tenantFrom(request.query.tenantId);
  if (!tenantId) return reply.code(400).send({ error: "invalid_tenant", message: "Identificação da operação (tenantId) inválida." });
  const { store } = await getServices();
  return store.listEstimates(tenantId);
});

app.post<{ Body: Partial<EstimateRequest> }>("/api/v1/estimates", async (request, reply) => {
  const body = request.body;
  const tenantId = tenantFrom(body?.tenantId);
  if (!body || !tenantId || body.consentAccepted !== true || !Array.isArray(body.photos) || body.photos.length < 2 || body.photos.length > 8 ||
    body.photos.some((photo) => typeof photo?.assetId !== "string" || typeof photo?.sha256 !== "string")) {
    return reply.code(400).send({ error: "invalid_request", message: "Aceite o processamento e informe tenantId e de duas a oito fotos." });
  }
  const { store, vision } = await getServices();
  const photos = body.photos;
  const photoAssets = await Promise.all(photos.map(async (photo) => ({ photo, asset: await store.getAsset(tenantId, photo.assetId) })));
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
  await store.createEstimate({ estimateId, tenantId, analysis: initialAnalysis, result: initialResult });
  await appendAudit(store, {
    estimateId, tenantId, type: "estimate.requested", actor: "system",
    payload: { consentAccepted: true, photoCount: photos.length, photoHashes: photos.map((photo) => photo.sha256), externalReference: body.externalReference ?? null },
  });
  await appendAudit(store, {
    estimateId, tenantId, type: "photos.accepted", actor: "system",
    payload: { assetIds: photos.map((photo) => photo.assetId), retentionHours: PHOTO_RETENTION_HOURS },
  });
  try {
    const analysis = await vision.analyze({ tenantId, photos });
    const boxes = await store.getBoxes(tenantId);
    const provisional = recommendBox(estimateId, analysis, boxes);
    const { recommendation: _notExposedBeforeReview, ...draft } = provisional;
    const result: EstimateResult = {
      ...draft, status: "needs_review", createdAt,
      warnings: [...draft.warnings, "Revise itens e dimensões e confirme antes da recomendação final."],
    };
    await store.updateEstimate(estimateId, analysis, result);
    await appendAudit(store, {
      estimateId, tenantId, type: "vision.completed", actor: "system",
      payload: { provider: analysis.provider, model: analysis.model, promptVersion: analysis.promptVersion, confidence: analysis.confidence },
    });
    return reply.code(201).send(result);
  } catch (error) {
    const failed: EstimateResult = { ...initialResult, warnings: ["Não foi possível analisar as fotos. Tente novamente ou encaminhe para atendimento."] };
    await store.updateEstimate(estimateId, initialAnalysis, failed);
    await appendAudit(store, {
      estimateId, tenantId, type: "estimate.failed", actor: "system",
      payload: { error: error instanceof Error ? error.message.slice(0, 120) : "unknown" },
    });
    request.log.error({ err: error, estimateId }, "estimate analysis failed");
    return reply.code(502).send({ error: "analysis_failed", estimateId, message: "Não foi possível analisar as fotos. Tente novamente." });
  }
});

function validReviewItems(items: unknown): items is DetectedItem[] {
  return Array.isArray(items) && items.length > 0 && items.every((item: Partial<DetectedItem> | null) =>
    !!item && typeof item.category === "string" && item.category.length > 0 &&
    Number.isInteger(item.quantity) && (item.quantity ?? -1) >= 0 &&
    [item.dimensionsM?.length, item.dimensionsM?.width, item.dimensionsM?.height].every((n) => typeof n === "number" && Number.isFinite(n) && n > 0) &&
    typeof item.confidence === "number" && Number.isFinite(item.confidence) && typeof item.stackable === "boolean");
}

app.put<{ Params: { id: string }; Body: { items?: DetectedItem[] } }>("/api/v1/estimates/:id/review", async (request, reply) => {
  if (!UUID_RE.test(request.params.id)) return reply.code(404).send({ error: "estimate_not_found", message: "Estimativa não encontrada." });
  const items = request.body?.items;
  if (!validReviewItems(items)) return reply.code(400).send({ error: "invalid_review_items", message: "Revise os itens: quantidades devem ser números inteiros e as medidas, maiores que zero." });
  const { store } = await getServices();
  const record = await store.getEstimate(request.params.id);
  if (!record) return reply.code(404).send({ error: "estimate_not_found", message: "Estimativa não encontrada." });
  const analysis = { ...record.analysis, items };
  const boxes = await store.getBoxes(record.tenantId);
  const calculated = recommendBox(request.params.id, analysis, boxes);
  const result: EstimateResult = {
    ...calculated,
    ...(record.result.createdAt ? { createdAt: record.result.createdAt } : {}),
  };
  await store.updateEstimate(request.params.id, analysis, result);
  await appendAudit(store, {
    estimateId: request.params.id, tenantId: record.tenantId, type: "inventory.reviewed", actor: "customer",
    payload: { items },
  });
  await appendAudit(store, {
    estimateId: request.params.id, tenantId: record.tenantId, type: "recommendation.generated", actor: "system",
    payload: { algorithmVersion: result.algorithmVersion, status: result.status, recommendedBoxId: result.recommendation?.box.id ?? null },
  });
  return result;
});

app.get<{ Params: { id: string } }>("/api/v1/estimates/:id", async (request, reply) => {
  if (!UUID_RE.test(request.params.id)) return reply.code(404).send({ error: "estimate_not_found", message: "Estimativa não encontrada." });
  const { store } = await getServices();
  const record = await store.getEstimate(request.params.id);
  if (!record) return reply.code(404).send({ error: "estimate_not_found", message: "Estimativa não encontrada." });
  return record.result;
});
app.get<{ Params: { id: string } }>("/api/v1/estimates/:id/audit", async (request, reply) => {
  if (!UUID_RE.test(request.params.id)) return reply.code(404).send({ error: "estimate_not_found", message: "Estimativa não encontrada." });
  const { store } = await getServices();
  const record = await store.getEstimate(request.params.id);
  if (!record) return reply.code(404).send({ error: "estimate_not_found", message: "Estimativa não encontrada." });
  return store.listByEstimate(request.params.id);
});
