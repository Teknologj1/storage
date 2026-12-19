import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import cors from "@fastify/cors";
import multipart from "@fastify/multipart";
import { randomBytes, randomUUID } from "node:crypto";
import { ALGORITHM_VERSION, boxFloorAreaM2, recommendBox, type DetectedItem, type EstimateRequest, type EstimateResult, type PhotoAsset, type StorageBox, type VisionAnalysis } from "@espaco/estimation";
import { DemoVisionProvider, type VisionAnalysisProvider } from "@espaco/vision-provider";
import { OpenAIVisionProvider } from "@espaco/vision-provider/openai.js";
import { AnthropicVisionProvider, DEFAULT_ANTHROPIC_VISION_MODEL } from "@espaco/vision-provider/anthropic.js";
import { visionCostUsd, visionPrice } from "@espaco/vision-provider/pricing.js";
import type { AuditEvent, AuditEventType } from "@espaco/audit";
import { COOKIE, EMAIL_RE, HttpError, LocalAuthProvider, MIN_PASSWORD_LENGTH, SupabaseAuthProvider, jwtSecondsLeft, normalizeEmail, parseCookies, serializeCookie, sha256, temporaryPassword, type AuthAdmin, type AuthProvider, type AuthSession, type AuthUser } from "./auth.js";
import { DEMO_BOXES } from "./demo-catalog.js";
import { emailConfigured, passwordResetEmail, publicAppUrl, quoteNoticeEmail, sendEmail } from "./mailer.js";
import { ENV, StartupError, configPresence, describeDatabaseError, isVercel, ownerEmails, platformAdminEmails, postgresPoolConfig, readEnv, visionMode, visionProviderLooksLikeKey } from "./config.js";
import { ALLOWED_IMAGE_TYPES, LocalImageStorage, SupabaseImageStorage, type ImageStorage } from "./image-storage.js";
import { MAIN_UNIT, PostgresStore, QUOTE_STATUSES, type BoxInput, type PricedBox, type LimitOverrides, type Plan, type PlanInput, type PlanStatus, type EstimateRecord, type Membership, type QuoteRecord, type QuoteStatus, type TenantRecord, type UnitRecord } from "./persistence.js";
import { QUOTE_PHOTO_DAYS, normalizeWhatsapp, quoteCode, quoteMessage, whatsappLink } from "./quotes.js";
import { formatCnpj } from "./company.js";
import { SCHEMA_SQL } from "./schema.js";

export const API_VERSION = "0.14.0";
const SERVICE_NAME = "space-estimation-api";
const MAX_UPLOAD_BYTES = isVercel ? 4 * 1024 * 1024 : 8 * 1024 * 1024;
const PHOTO_RETENTION_HOURS = 24;
const LOCAL_DATABASE_URL = "postgres://espaco:local_dev_only@127.0.0.1:5434/espaco_certo";
const DEMO_TENANT = "demo-tenant";
const DEMO_TENANT_NAME = "Operação de demonstração";
const CUSTOMER_SESSION_HOURS = 24;
const REFRESH_COOKIE_SECONDS = 30 * 24 * 3600;
const DEFAULT_DAILY_ESTIMATE_LIMIT = 200;
const TENANT_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const UNIT_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STARTUP_RETRY_MS = 5_000;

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
/** Read by embed.js on the companies' own sites: public data, no cookies, any origin. */
const isOpenToAnySite = (request: FastifyRequest) => request.method === "GET" && /^\/api\/public\/v1\/tenants\/[^/]+\/(brand|logo)(\?|$)/.test(request.url);
app.addHook("onRequest", async (request, reply) => {
  if (!isOpenToAnySite(request) && !isOriginAllowed(request)) {
    return reply.code(403).send({ error: "origin_not_allowed", message: "Origem não autorizada. Inclua-a em ALLOWED_ORIGINS." });
  }
});
app.register(cors, { origin: (origin, callback) => callback(null, !origin || allowedOrigins.has(origin)) });
app.register(multipart, { limits: { files: 1, fileSize: MAX_UPLOAD_BYTES, fields: 0 } });

app.setErrorHandler((error: Error & { statusCode?: number; code?: string }, request, reply) => {
  if (error instanceof HttpError) {
    return reply.code(error.statusCode).headers(error.headers).send({ error: error.code, message: error.message });
  }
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
// Services (database, image storage, identity, vision provider) are prepared on first use, so a
// configuration problem is reported by /api/readyz instead of crashing the function.
export interface Services {
  store: PostgresStore;
  images: ImageStorage;
  auth: AuthProvider;
  vision: VisionAnalysisProvider;
  providerMode: string;
  /** A provider for one AI and model, built once and reused (each company may use its own: Empresas → IA). */
  makeVision(provider: "openai" | "anthropic" | "demo", model: string, key: string | undefined): VisionAnalysisProvider;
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

/** Closes the database pool and forgets a cached startup failure; the next request starts afresh. */
export async function closeServices(): Promise<void> {
  const pending = servicesPromise;
  servicesPromise = undefined;
  lastFailure = undefined;
  if (pending) await (await pending.catch(() => undefined))?.store.close();
}

async function createServices(): Promise<Services> {
  const providerMode = visionMode();
  if (providerMode === "invalid") {
    throw new StartupError("vision_provider_invalid", visionProviderLooksLikeKey()
      ? "VISION_PROVIDER recebeu uma chave de API. Use VISION_PROVIDER=openai (ou anthropic) e coloque a chave em OPENAI_API_KEY (ou ANTHROPIC_API_KEY). Depois, troque essa chave no painel do provedor."
      : 'VISION_PROVIDER deve ser "demo", "openai" ou "anthropic".');
  }
  const openaiKey = readEnv(ENV.openaiKey);
  if (providerMode === "openai" && !openaiKey) {
    throw new StartupError("openai_key_missing", "VISION_PROVIDER=openai exige OPENAI_API_KEY no serviço da API.");
  }
  const anthropicKey = readEnv(ENV.anthropicKey);
  if (providerMode === "anthropic" && !anthropicKey) {
    throw new StartupError("anthropic_key_missing", "VISION_PROVIDER=anthropic exige ANTHROPIC_API_KEY no serviço da API.");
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
  // Operators sign in with Supabase Auth. Local development without Supabase uses LOCAL_AUTH_PASSWORD.
  // The secret key also lets owners create team accounts from the portal (Equipe menu).
  const authKey = readEnv(ENV.supabasePublicKey) ?? supabaseKey;
  const auth: AuthProvider = supabaseUrl && authKey
    ? new SupabaseAuthProvider(supabaseUrl, authKey, supabaseKey)
    : new LocalAuthProvider(readEnv(ENV.localAuthPassword));

  const store = new PostgresStore(postgresPoolConfig(databaseUrl), { serverless: isVercel });
  try {
    await store.migrate(SCHEMA_SQL);
    await store.ensureTenant(DEMO_TENANT, DEMO_TENANT_NAME);
    for (const email of ownerEmails()) await store.ensureMember(DEMO_TENANT, email, "owner");
    if ((await store.getBoxes(DEMO_TENANT, MAIN_UNIT)).length === 0) await store.saveBoxes(DEMO_TENANT, MAIN_UNIT, DEMO_BOXES);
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

  const readPhoto = async (tenantId: string, assetId: string) => {
    const asset = await store.getAsset(tenantId, assetId);
    if (!asset) throw new Error("photo_asset_not_found");
    return images.read(asset);
  };
  const built = new Map<string, VisionAnalysisProvider>();
  const makeVision = (provider: "openai" | "anthropic" | "demo", model: string, key: string | undefined): VisionAnalysisProvider => {
    const id = provider + "|" + model + "|" + (key ? sha256(key).slice(0, 12) : "");
    let made = built.get(id);
    if (!made) {
      made = provider === "openai" ? new OpenAIVisionProvider(key!, model, readPhoto)
        : provider === "anthropic" ? new AnthropicVisionProvider(key!, model, readPhoto)
          : new DemoVisionProvider();
      built.set(id, made);
    }
    return made;
  };
  const vision: VisionAnalysisProvider = providerMode === "openai"
    ? makeVision("openai", readEnv(ENV.openaiModel) ?? "gpt-5.4-mini", openaiKey)
    : providerMode === "anthropic"
      ? makeVision("anthropic", readEnv(ENV.anthropicModel) ?? DEFAULT_ANTHROPIC_VISION_MODEL, anthropicKey)
      : new DemoVisionProvider();
  return { store, images, auth, vision, providerMode, makeVision };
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

/** Expired photos, customer sessions and old rate-limit windows. Called by the cron and by the dev server. */
export async function runCleanup(services: Services): Promise<{ deleted: number; failed: number; sessions: number; rateLimits: number; quotes: number }> {
  const photos = await pruneExpiredPhotos(services);
  return { ...photos, ...await services.store.pruneAccessRecords(), quotes: await services.store.pruneClosedQuotes() };
}

function tenantFrom(value: unknown): string | undefined {
  return typeof value === "string" && TENANT_RE.test(value) ? value : undefined;
}
const unitFrom = (value: unknown) => typeof value === "string" && UNIT_RE.test(value) ? value : undefined;
const isBlank = (value: unknown) => value === undefined || value === null || value === "";

/** ID made from a name, for a new company or unit: "Filial Centro – SP" → "filial-centro-sp". */
export function slugOf(name: string, max = 40): string {
  return name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, max).replace(/-+$/g, "");
}

// ---------------------------------------------------------------------------
// Who is calling: an operator (Supabase Auth login, cookie) or a customer (public page session, cookie).
// The tenant always comes from that identity, never from the request alone.
/** unitId: the only unit (filial) an operator may see; null for owners and matriz staff, who see the whole company. */
export interface OperatorPrincipal { kind: "operator"; tenantId: string; role: Membership["role"]; unitId: string | null; user: AuthUser; memberships: Membership[] }
export interface CustomerPrincipal { kind: "customer"; tenantId: string; unitId: string; sessionId: string }
type Principal = OperatorPrincipal | CustomerPrincipal;
type Resolver = (request: FastifyRequest, reply: FastifyReply) => Promise<Principal>;

const secureCookies = (request: FastifyRequest) => isVercel || request.protocol === "https" || request.headers["x-forwarded-proto"] === "https";

function setSessionCookies(request: FastifyRequest, reply: FastifyReply, session: AuthSession): void {
  const secure = secureCookies(request);
  reply.header("set-cookie", serializeCookie(COOKIE.access, session.accessToken, { maxAge: session.expiresIn, secure }));
  reply.header("set-cookie", serializeCookie(COOKIE.refresh, session.refreshToken, { maxAge: REFRESH_COOKIE_SECONDS, secure }));
}
function clearSessionCookies(request: FastifyRequest, reply: FastifyReply): void {
  const secure = secureCookies(request);
  reply.header("set-cookie", serializeCookie(COOKIE.access, "", { maxAge: 0, secure }));
  reply.header("set-cookie", serializeCookie(COOKIE.refresh, "", { maxAge: 0, secure }));
}

/** The browser's address. On Vercel the edge sets these headers; elsewhere they could be forged, so the socket is used. */
export function clientIp(request: FastifyRequest): string {
  if (isVercel) {
    for (const name of ["x-vercel-forwarded-for", "x-real-ip", "x-forwarded-for"]) {
      const value = request.headers[name];
      const first = (Array.isArray(value) ? value[0] : value)?.split(",")[0]?.trim();
      if (first) return first;
    }
  }
  return request.ip;
}

/** Fixed-window limit stored in Postgres, so it holds across serverless instances. Keys are hashed. */
async function limit(store: PostgresStore, key: string, max: number, windowSeconds: number, message: string): Promise<void> {
  const hits = await store.hit(sha256(key).slice(0, 40), windowSeconds);
  if (hits > max) {
    const retryAfter = windowSeconds - Math.floor(Date.now() / 1000) % windowSeconds;
    throw new HttpError(429, "rate_limited", message, { "retry-after": String(retryAfter) });
  }
}

function requestedTenant(request: FastifyRequest): string | undefined {
  const header = request.headers["x-tenant-id"];
  const query = (request.query as { tenantId?: unknown } | undefined)?.tenantId;
  const body = request.body && typeof request.body === "object" ? (request.body as { tenantId?: unknown }).tenantId : undefined;
  for (const value of [header, query, body]) if (typeof value === "string" && value) return value;
  return undefined;
}

/** Says whether OWNER_EMAILS is missing on the server or only lacks this e-mail; the login itself worked. */
const noAccessMessage = (email: string) => ownerEmails().length === 0
  ? `Senha correta, mas a variável OWNER_EMAILS não está configurada no servidor. Cadastre ${email} em OWNER_EMAILS na Vercel e faça Redeploy.`
  : `Senha correta, mas ${email} ainda não tem acesso a nenhuma operação. Peça a um dono para incluir você no menu Equipe. Se você é o primeiro dono, inclua este e-mail em OWNER_EMAILS na Vercel e faça Redeploy.`;

/** Signed in with Supabase Auth (any account). */
async function signedInUser(request: FastifyRequest, reply: FastifyReply): Promise<AuthUser> {
  const cookies = parseCookies(request.headers.cookie);
  const accessToken = cookies[COOKIE.access];
  const refreshToken = cookies[COOKIE.refresh];
  if (!accessToken && !refreshToken) throw new HttpError(401, "auth_required", "Entre com seu e-mail e senha para continuar.");
  const { auth } = await getServices();
  let user: AuthUser | undefined;
  if (accessToken) {
    const secondsLeft = jwtSecondsLeft(accessToken);
    if (secondsLeft === undefined || secondsLeft > 5) user = await auth.getUser(accessToken);
  }
  if (!user && refreshToken) {
    const session = await auth.refresh(refreshToken);
    if (session) {
      setSessionCookies(request, reply, session);
      user = session.user;
    }
  }
  if (!user) {
    clearSessionCookies(request, reply);
    throw new HttpError(401, "session_expired", "Sua sessão expirou. Entre novamente.");
  }
  return user;
}

/** Signed in and member of an operation, even if a temporary password still has to be replaced. */
export const signedInOperator = async (request: FastifyRequest, reply: FastifyReply): Promise<OperatorPrincipal> => {
  const user = await signedInUser(request, reply);
  const { store } = await getServices();
  const memberships = await store.listMemberships(user.email);
  if (memberships.length === 0) throw new HttpError(403, "no_tenant_access", noAccessMessage(user.email));
  const requested = requestedTenant(request);
  const membership = requested ? memberships.find((m) => m.tenantId === requested) : memberships[0];
  if (!membership) throw new HttpError(403, "tenant_forbidden", "Você não tem acesso a esta operação.");
  return { kind: "operator", tenantId: membership.tenantId, role: membership.role, unitId: membership.unitId, user, memberships };
};

const OVERDUE_MESSAGE = "O acesso ao painel está suspenso porque a mensalidade venceu e não foi paga. Pague pelo link enviado e avise a Boxly para liberar.";
/**
 * An operator ready to work: someone who signed in with a temporary password must choose their own first,
 * and a company with the subscription overdue (the day after the due date, unpaid) is blocked. The session,
 * the password and the platform administration keep working, so the owner sees how to pay.
 */
export const operator = async (request: FastifyRequest, reply: FastifyReply): Promise<OperatorPrincipal> => {
  const principal = await signedInOperator(request, reply);
  if (principal.user.mustChangePassword) {
    throw new HttpError(403, "password_change_required", "Defina uma senha própria para continuar (Minha conta).");
  }
  const membership = principal.memberships.find((m) => m.tenantId === principal.tenantId);
  if (membership?.billing.blocked && !platformAdminEmails().includes(principal.user.email)) {
    throw new HttpError(402, "subscription_overdue", OVERDUE_MESSAGE);
  }
  return principal;
};
const SUSPENDED_MESSAGE = "Atendimento online indisponível no momento. Fale com a empresa pelo WhatsApp.";

/** Owners manage the team of their operation. */
const owner = async (request: FastifyRequest, reply: FastifyReply): Promise<OperatorPrincipal> => {
  const principal = await operator(request, reply);
  if (principal.role !== "owner") throw new HttpError(403, "owner_required", "Somente donos da operação podem gerenciar a equipe.");
  return principal;
};

/**
 * Inside another company's site (iframe), browsers block our cookie: the page keeps the session token in memory and
 * sends it in this header instead.
 */
const CUSTOMER_HEADER = "x-customer-session";
function customerToken(request: FastifyRequest): string | undefined {
  const header = request.headers[CUSTOMER_HEADER];
  if (typeof header === "string" && /^[A-Za-z0-9_-]{20,100}$/.test(header)) return header;
  return parseCookies(request.headers.cookie)[COOKIE.customer];
}
export const customer: Resolver = async (request) => {
  const token = customerToken(request);
  if (!token) throw new HttpError(401, "customer_session_required", "Sessão de atendimento não encontrada. Recarregue a página para começar de novo.");
  const { store } = await getServices();
  const session = await store.getCustomerSession(sha256(token));
  if (!session) throw new HttpError(401, "customer_session_expired", "Sua sessão de atendimento expirou. Recarregue a página para começar de novo.");
  if (session.blocked) throw new HttpError(403, "tenant_suspended", SUSPENDED_MESSAGE);
  return { kind: "customer", tenantId: session.tenantId, unitId: session.unitId, sessionId: session.sessionId };
};

/** People who manage the platform: they create companies and record payments (Empresas menu). */
const platformAdmin = async (request: FastifyRequest, reply: FastifyReply): Promise<OperatorPrincipal> => {
  const principal = await signedInOperator(request, reply);
  if (principal.user.mustChangePassword) {
    throw new HttpError(403, "password_change_required", "Defina uma senha própria para continuar (Minha conta).");
  }
  if (!platformAdminEmails().includes(principal.user.email)) throw new HttpError(403, "platform_admin_required", "Somente a administração da plataforma pode gerenciar empresas.");
  return principal;
};

/** Filial staff see only their unit; owners and matriz staff, every unit of the company. Customers see the estimates
 * of their own session (checked where it matters), whatever unit they picked or sent the quote to. */
const canSeeUnit = (principal: Principal, unitId: string) =>
  principal.kind === "customer" || principal.unitId === null || principal.unitId === unitId;
const unitNotFound = () => new HttpError(404, "unit_not_found", "Unidade não encontrada.");

/** The unit an operator works on in this request: their own when tied to one, otherwise the one asked (the matriz by default). */
async function operatorUnit(store: PostgresStore, principal: OperatorPrincipal, requested: unknown): Promise<UnitRecord> {
  if (!isBlank(requested) && !unitFrom(requested)) throw new HttpError(400, "invalid_unit", "Unidade inválida.");
  if (principal.unitId && !isBlank(requested) && requested !== principal.unitId) {
    throw new HttpError(403, "unit_forbidden", "Você só tem acesso aos dados da sua unidade.");
  }
  const unit = await store.getUnit(principal.tenantId, principal.unitId ?? unitFrom(requested) ?? MAIN_UNIT);
  if (!unit) throw unitNotFound();
  return unit;
}
/** Unit filter of a list: forced to the person's own unit; null means every unit. */
function listUnitFilter(principal: OperatorPrincipal, requested: unknown): string | null {
  if (principal.unitId) return principal.unitId;
  if (isBlank(requested)) return null;
  const unitId = unitFrom(requested);
  if (!unitId) throw new HttpError(400, "invalid_unit", "Unidade inválida.");
  return unitId;
}

const actorKey = (principal: Principal) => principal.kind === "customer" ? "c:" + principal.sessionId : "u:" + principal.user.id;
const notFound = () => new HttpError(404, "estimate_not_found", "Estimativa não encontrada.");

/** An estimate the caller may see: same tenant, and for a customer, created in the same session. */
async function findEstimate(store: PostgresStore, principal: Principal, id: string): Promise<EstimateRecord> {
  if (!UUID_RE.test(id)) throw notFound();
  const record = await store.getEstimate(principal.tenantId, id);
  if (!record || !canSeeUnit(principal, record.unitId) || (principal.kind === "customer" && record.customerSessionId !== principal.sessionId)) throw notFound();
  return record;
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
      database: "ok", storage: services.images.driver, auth: services.auth.kind, visionProvider: services.vision.providerName,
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

const meta = async () => ({
  version: API_VERSION,
  visionProvider: visionMode(), providerMode: visionMode(), uploadMaxBytes: MAX_UPLOAD_BYTES,
  allowedImageTypes: ALLOWED_IMAGE_TYPES,
  photoRetentionHours: PHOTO_RETENTION_HOURS, quotePhotoRetentionDays: QUOTE_PHOTO_DAYS,
});
app.get("/api/v1/meta", meta);
app.get("/api/public/v1/meta", meta);

app.get("/api/internal/cleanup", async (request, reply) => {
  const secret = readEnv(ENV.cronSecret);
  if (!secret || request.headers.authorization !== `Bearer ${secret}`) return reply.code(401).send({ error: "unauthorized", message: "Acesso não autorizado." });
  return runCleanup(await getServices());
});

// ---------------------------------------------------------------------------
// Operator login (Supabase Auth through the API; tokens stay in HttpOnly cookies)
const LOGIN_LIMIT_MESSAGE = "Muitas tentativas de login. Aguarde 15 minutos e tente novamente.";
/** Customer page address for an operation; the main operation also answers at plain /estimar/. */
/** Customer page address for an operation and unit; the main operation's matriz also answers at plain /estimar/. */
export function customerPath(tenantId: string, unitId: string = MAIN_UNIT): string {
  const params = [
    ...(tenantId === DEMO_TENANT ? [] : ["empresa=" + encodeURIComponent(tenantId)]),
    ...(unitId === MAIN_UNIT ? [] : ["unidade=" + encodeURIComponent(unitId)]),
  ];
  return "/estimar/" + (params.length ? "?" + params.join("&") : "");
}
/** Subscription as the team sees it: the payment link and the price only for owners. */
const billingView = (m: Membership, platform: boolean) => {
  const { billing } = m;
  const blocked = billing.blocked && !platform;
  const base = { paidUntil: billing.paidUntil, daysLeft: billing.daysLeft, blocked };
  return m.role === "owner" ? { ...base, plan: billing.plan, planName: billing.planName, planPrice: billing.planPrice, paymentUrl: billing.paymentUrl } : base;
};
const sessionBody = (user: AuthUser, memberships: Membership[], current: Membership) => {
  const platform = platformAdminEmails().includes(user.email);
  return {
    user: { email: user.email, mustChangePassword: user.mustChangePassword === true, platformAdmin: platform },
    tenant: {
      id: current.tenantId, name: current.tenantName, role: current.role, unitId: current.unitId,
      customerPath: customerPath(current.tenantId, current.unitId ?? MAIN_UNIT),
      billing: billingView(current, platform),
    },
    tenants: memberships.map((m) => ({ id: m.tenantId, name: m.tenantName, role: m.role, unitId: m.unitId, blocked: m.billing.blocked && !platform })),
  };
};

app.post<{ Body: { email?: unknown; password?: unknown } }>("/api/v1/auth/login", async (request, reply) => {
  const email = typeof request.body?.email === "string" ? normalizeEmail(request.body.email) : "";
  const password = typeof request.body?.password === "string" ? request.body.password : "";
  if (!EMAIL_RE.test(email) || !password || password.length > 256) {
    return reply.code(400).send({ error: "invalid_login_request", message: "Informe e-mail e senha." });
  }
  const { store, auth } = await getServices();
  await limit(store, "login-ip:" + clientIp(request), 20, 900, LOGIN_LIMIT_MESSAGE);
  await limit(store, "login-email:" + email, 8, 900, LOGIN_LIMIT_MESSAGE);
  const session = await auth.signIn(email, password);
  if (!session) return reply.code(401).send({ error: "invalid_credentials", message: "E-mail ou senha incorretos." });
  const memberships = await store.listMemberships(session.user.email);
  if (memberships.length === 0) {
    await auth.signOut(session.accessToken);
    return reply.code(403).send({ error: "no_tenant_access", message: noAccessMessage(session.user.email) });
  }
  setSessionCookies(request, reply, session);
  await store.linkUserId(session.user.email, session.user.id);
  return sessionBody(session.user, memberships, memberships[0]!);
});

app.post("/api/v1/auth/logout", async (request, reply) => {
  const accessToken = parseCookies(request.headers.cookie)[COOKIE.access];
  if (accessToken) {
    const services = await getServices().catch(() => undefined);
    await services?.auth.signOut(accessToken).catch(() => undefined);
  }
  clearSessionCookies(request, reply);
  return { status: "signed_out" };
});

app.get("/api/v1/auth/session", async (request, reply) => {
  const principal = await signedInOperator(request, reply);
  const current = principal.memberships.find((m) => m.tenantId === principal.tenantId)!;
  return sessionBody(principal.user, principal.memberships, current);
});

/** Rules for a password chosen by the person (temporary ones are generated by the server). */
function passwordProblem(password: string): string | undefined {
  if (password.length < MIN_PASSWORD_LENGTH) return `A nova senha precisa ter pelo menos ${MIN_PASSWORD_LENGTH} caracteres.`;
  if (password.length > 72) return "A nova senha pode ter no máximo 72 caracteres.";
  if (!/[A-Za-zÀ-ÿ]/.test(password) || !/[0-9]/.test(password)) return "Use letras e números na nova senha.";
  return undefined;
}

function adminOf(auth: AuthProvider): AuthAdmin {
  if (!auth.admin) {
    throw new HttpError(503, "auth_admin_not_configured", "Para gerenciar contas, configure SUPABASE_SECRET_KEY (Secret key do Supabase) no serviço da API na Vercel e faça Redeploy.");
  }
  return auth.admin;
}

// Forgotten password: a link by e-mail (Resend) that works once, for an hour.
const RESET_MINUTES = 60;
const FORGOT_MESSAGE = "Se este e-mail tiver acesso à área da equipe, enviamos um link para criar uma nova senha. Confira a caixa de entrada e o spam.";
app.post<{ Body: { email?: unknown } }>("/api/v1/auth/forgot", async (request, reply) => {
  const email = typeof request.body?.email === "string" ? normalizeEmail(request.body.email) : "";
  if (!EMAIL_RE.test(email) || email.length > 120) return reply.code(400).send({ error: "invalid_email", message: "Informe o e-mail da sua conta." });
  const { store, auth } = await getServices();
  const appUrl = publicAppUrl();
  if (!auth.admin || !appUrl || (!emailConfigured() && isVercel)) {
    return reply.code(503).send({ error: "password_reset_unavailable", message: "A recuperação por e-mail ainda não está configurada. Peça a um dono da operação para gerar uma senha temporária (menu Equipe)." });
  }
  await limit(store, "forgot-ip:" + clientIp(request), 10, 3600, "Muitos pedidos de nova senha. Aguarde alguns minutos e tente novamente.");
  await limit(store, "forgot-email:" + email, 3, 3600, "Muitos pedidos de nova senha para este e-mail. Aguarde uma hora e tente novamente.");
  // The answer is the same whether or not the e-mail has an account, so it cannot be used to find out who does.
  if (await store.isMemberAnywhere(email)) {
    const token = randomBytes(32).toString("base64url");
    await store.createPasswordReset(sha256(token), email, RESET_MINUTES);
    const url = appUrl + "/equipe/?redefinir=" + token;
    if (emailConfigured()) await sendEmail(passwordResetEmail({ to: email, url, minutes: RESET_MINUTES }), request.log);
    else request.log.info({ email, url }, "E-mail não configurado (RESEND_API_KEY/EMAIL_FROM): link de nova senha só no log local");
  }
  return { status: "sent", message: FORGOT_MESSAGE };
});
app.post<{ Body: { token?: unknown } }>("/api/v1/auth/reset/check", async (request, reply) => {
  const token = typeof request.body?.token === "string" ? request.body.token : "";
  const { store } = await getServices();
  const email = token && token.length <= 100 ? await store.findPasswordReset(sha256(token)) : undefined;
  if (!email) return reply.code(410).send({ error: "reset_link_invalid", message: "Este link expirou ou já foi usado. Peça um novo em Esqueci minha senha." });
  return { email };
});
app.post<{ Body: { token?: unknown; newPassword?: unknown } }>("/api/v1/auth/reset", async (request, reply) => {
  const token = typeof request.body?.token === "string" ? request.body.token : "";
  const newPassword = typeof request.body?.newPassword === "string" ? request.body.newPassword : "";
  const problem = passwordProblem(newPassword);
  if (problem) return reply.code(400).send({ error: "weak_password", message: problem });
  const { store, auth } = await getServices();
  await limit(store, "reset-ip:" + clientIp(request), 20, 3600, "Muitas tentativas. Aguarde alguns minutos e tente novamente.");
  const expired = () => reply.code(410).send({ error: "reset_link_invalid", message: "Este link expirou ou já foi usado. Peça um novo em Esqueci minha senha." });
  const email = token && token.length <= 100 ? await store.findPasswordReset(sha256(token)) : undefined;
  if (!email || !auth.admin) return expired();
  const userId = await auth.admin.findUserId(email);
  if (!userId) return expired();
  await auth.admin.setPassword(userId, newPassword, false);
  if (!await store.usePasswordReset(sha256(token))) return expired();
  // Signs the person in, as after a normal login.
  const session = await auth.signIn(email, newPassword);
  const memberships = await store.listMemberships(email);
  if (!session || memberships.length === 0) return { status: "password_changed" };
  setSessionCookies(request, reply, session);
  return sessionBody(session.user, memberships, memberships[0]!);
});

// Minha conta: everyone changes their own password (required after signing in with a temporary one).
app.post<{ Body: { currentPassword?: unknown; newPassword?: unknown } }>("/api/v1/auth/password", async (request, reply) => {
  const principal = await signedInOperator(request, reply);
  const currentPassword = typeof request.body?.currentPassword === "string" ? request.body.currentPassword : "";
  const newPassword = typeof request.body?.newPassword === "string" ? request.body.newPassword : "";
  if (!currentPassword || currentPassword.length > 256) {
    return reply.code(400).send({ error: "invalid_password_request", message: "Informe a senha atual." });
  }
  const problem = passwordProblem(newPassword);
  if (problem) return reply.code(400).send({ error: "weak_password", message: problem });
  if (newPassword === currentPassword) return reply.code(400).send({ error: "weak_password", message: "A nova senha precisa ser diferente da atual." });
  const { store, auth } = await getServices();
  const admin = adminOf(auth);
  const email = principal.user.email;
  await limit(store, "login-email:" + email, 8, 900, LOGIN_LIMIT_MESSAGE);
  const check = await auth.signIn(email, currentPassword);
  if (!check) return reply.code(400).send({ error: "invalid_current_password", message: "A senha atual não confere." });
  await auth.signOut(check.accessToken).catch(() => undefined);
  await admin.setPassword(principal.user.id, newPassword, false);
  // A fresh session, so the change shows up at once in every token.
  const session = await auth.signIn(email, newPassword);
  if (session) setSessionCookies(request, reply, session);
  const current = principal.memberships.find((m) => m.tenantId === principal.tenantId)!;
  return sessionBody(session?.user ?? { ...principal.user, mustChangePassword: false }, principal.memberships, current);
});

// ---------------------------------------------------------------------------
// Equipe (owners): add people by e-mail, change their role, reset a forgotten password, remove access.
// Accounts are created in Supabase Auth by the API with a temporary password the owner passes on.
// OWNER_EMAILS (set on Vercel) only seeds the first owners of the main operation; those stay protected here.
const isConfiguredOwner = (tenantId: string, email: string) => tenantId === DEMO_TENANT && ownerEmails().includes(email);
const ROLES: ReadonlyArray<Membership["role"]> = ["owner", "operator"];
const roleFrom = (value: unknown) => ROLES.find((role) => role === value);
/** Unit of a team member: null (or "matriz") means the whole company; a filial must exist. */
async function memberUnitFrom(store: PostgresStore, tenantId: string, value: unknown): Promise<{ ok: true; unitId: string | null } | { ok: false }> {
  if (isBlank(value) || value === MAIN_UNIT) return { ok: true, unitId: null };
  const unitId = unitFrom(value);
  return unitId && await store.getUnit(tenantId, unitId) ? { ok: true, unitId } : { ok: false };
}
const INVALID_MEMBER_UNIT = { error: "invalid_unit", message: "Escolha a unidade da pessoa: Matriz (vê todas) ou uma filial cadastrada." };

async function teamMember(store: PostgresStore, principal: OperatorPrincipal, rawEmail: string, action: "change" | "remove" | "reset") {
  const email = normalizeEmail(rawEmail);
  const member = EMAIL_RE.test(email) ? await store.getMember(principal.tenantId, email) : undefined;
  if (!member) throw new HttpError(404, "member_not_found", "Esta pessoa não faz parte da equipe.");
  if (email === principal.user.email) {
    throw new HttpError(409, "member_is_you", action === "reset"
      ? "Para trocar a sua própria senha, use Minha conta."
      : "Você não pode alterar o seu próprio acesso. Peça a outro dono.");
  }
  if (isConfiguredOwner(principal.tenantId, email)) {
    throw new HttpError(409, "member_protected", "Este dono foi definido em OWNER_EMAILS na Vercel e não pode ser alterado pelo portal.");
  }
  return member;
}

app.get("/api/v1/team", async (request, reply) => {
  const principal = await owner(request, reply);
  const { store, auth } = await getServices();
  const members = await store.listMembers(principal.tenantId);
  return {
    canCreateAccounts: auth.admin !== undefined,
    members: members.map((m) => ({
      email: m.email, role: m.role, unitId: m.unitId, createdAt: m.createdAt,
      you: m.email === principal.user.email, protected: isConfiguredOwner(principal.tenantId, m.email),
    })),
  };
});

app.post<{ Body: { email?: unknown; role?: unknown; unitId?: unknown } }>("/api/v1/team", async (request, reply) => {
  const principal = await owner(request, reply);
  const email = typeof request.body?.email === "string" ? normalizeEmail(request.body.email) : "";
  const role = request.body?.role === undefined ? "operator" : roleFrom(request.body.role);
  if (!EMAIL_RE.test(email) || email.length > 254) return reply.code(400).send({ error: "invalid_email", message: "Informe um e-mail válido." });
  if (!role) return reply.code(400).send({ error: "invalid_role", message: "Escolha o papel: operador ou dono." });
  const { store, auth } = await getServices();
  const unit = await memberUnitFrom(store, principal.tenantId, request.body?.unitId);
  if (!unit.ok) return reply.code(400).send(INVALID_MEMBER_UNIT);
  const unitId = role === "owner" ? null : unit.unitId;
  if (await store.getMember(principal.tenantId, email)) {
    return reply.code(409).send({ error: "member_exists", message: "Esta pessoa já faz parte da equipe." });
  }
  await checkPlanLimit(store, principal.tenantId, "members");
  const admin = adminOf(auth);
  await limit(store, "team-add:" + principal.tenantId, 30, 3600, "Muitos cadastros em pouco tempo. Aguarde alguns minutos e tente novamente.");
  const password = temporaryPassword();
  const created = await admin.createUser(email, password);
  const userId = created?.id ?? await admin.findUserId(email);
  await store.addMember(principal.tenantId, email, role, userId, unitId);
  request.log.info({ tenantId: principal.tenantId, role, unitId, account: created ? "created" : "existing" }, "team member added");
  // An account that already existed keeps its password: the person signs in as before.
  return reply.code(201).send({
    member: { email, role, unitId, you: false, protected: false },
    account: created ? "created" : "existing",
    ...(created ? { temporaryPassword: password } : {}),
  });
});

// Change the role and/or the unit; what is not sent stays as it is.
app.patch<{ Params: { email: string }; Body: { role?: unknown; unitId?: unknown } }>("/api/v1/team/:email", async (request, reply) => {
  const principal = await owner(request, reply);
  const body = request.body ?? {};
  const requestedRole = body.role === undefined ? undefined : roleFrom(body.role);
  if ((body.role !== undefined && !requestedRole) || (body.role === undefined && body.unitId === undefined)) {
    return reply.code(400).send({ error: "invalid_role", message: "Escolha o papel: operador ou dono." });
  }
  const { store } = await getServices();
  const member = await teamMember(store, principal, request.params.email, "change");
  const role = requestedRole ?? member.role;
  const unit = body.unitId === undefined ? { ok: true as const, unitId: member.unitId } : await memberUnitFrom(store, principal.tenantId, body.unitId);
  if (!unit.ok) return reply.code(400).send(INVALID_MEMBER_UNIT);
  const unitId = role === "owner" ? null : unit.unitId;
  await store.setMemberAccess(principal.tenantId, member.email, role, unitId);
  return { member: { email: member.email, role, unitId, you: false, protected: false } };
});

app.delete<{ Params: { email: string } }>("/api/v1/team/:email", async (request, reply) => {
  const principal = await owner(request, reply);
  const { store } = await getServices();
  const member = await teamMember(store, principal, request.params.email, "remove");
  await store.removeMember(principal.tenantId, member.email);
  request.log.info({ tenantId: principal.tenantId }, "team member removed");
  return { status: "removed", email: member.email };
});

app.post<{ Params: { email: string } }>("/api/v1/team/:email/reset-password", async (request, reply) => {
  const principal = await owner(request, reply);
  const { store, auth } = await getServices();
  const member = await teamMember(store, principal, request.params.email, "reset");
  // The same account may give access to other operations: only reset it when the caller owns all of them.
  const elsewhere = (await store.listMemberships(member.email))
    .filter((m) => !principal.memberships.some((p) => p.tenantId === m.tenantId && p.role === "owner"));
  if (elsewhere.length > 0) {
    return reply.code(409).send({ error: "member_shared", message: "Esta conta também dá acesso a outra operação. A própria pessoa precisa trocar a senha em Minha conta." });
  }
  const admin = adminOf(auth);
  await limit(store, "team-reset:" + principal.tenantId, 30, 3600, "Muitas senhas geradas em pouco tempo. Aguarde alguns minutos e tente novamente.");
  const userId = member.userId ?? await admin.findUserId(member.email);
  if (!userId) {
    return reply.code(404).send({ error: "account_not_found", message: "Esta pessoa ainda não tem conta de login. Remova e adicione de novo para criar a conta." });
  }
  const password = temporaryPassword();
  await admin.setPassword(userId, password, true);
  if (!member.userId) await store.linkUserId(member.email, userId);
  return { email: member.email, temporaryPassword: password };
});

/** What the public page may know about an operation: not who gets the quote notices. */
/** Appearance as pages read it: the logo comes from a public, cacheable address that changes with each new logo. */
const brandView = (tenant: Pick<TenantRecord, "id" | "brand">) => ({
  color: tenant.brand.color, welcome: tenant.brand.welcome,
  logoUrl: tenant.brand.logoVersion ? `/api/public/v1/tenants/${encodeURIComponent(tenant.id)}/logo?v=${tenant.brand.logoVersion}` : null,
});
const publicTenant = ({ notifyEmails: _notice, ...tenant }: TenantRecord) => ({ ...tenant, brand: brandView(tenant) });
/** Operação: the tenant with its appearance and the role of who reads it. */
const tenantBody = (tenant: TenantRecord, role: string) => ({ ...tenant, brand: brandView(tenant), role });

// ---------------------------------------------------------------------------
/** What the customer page shows about a unit (a filial may have its own WhatsApp). */
const publicUnit = (unit: UnitRecord) => ({ id: unit.id, name: unit.name, kind: unit.kind, address: unit.address });

// ---------------------------------------------------------------------------
// Network (companies with more than one unit): where else the customer's items fit in a free box.
const plainBox = ({ monthlyPrice: _p, freeCount: _f, totalCount: _t, ...box }: PricedBox): StorageBox => box;
const smallerThan = (box: StorageBox, other: StorageBox | undefined) => !other || boxFloorAreaM2(box) < boxFloorAreaM2(other) - 1e-6;
/**
 * For the customer: other units with a box free right now (a counted free box, never an untracked size) that holds
 * the items and is smaller than the one indicated in their unit, or any box when their unit has none. No prices.
 */
async function customerNetwork(store: PostgresStore, tenantId: string, unitId: string, estimateId: string, analysis: VisionAnalysis, result: EstimateResult) {
  const units = await store.listUnits(tenantId);
  if (units.length < 2) return [];
  const options = [];
  for (const unit of units) {
    if (unit.id === unitId) continue;
    const free = (await store.getPricedBoxes(tenantId, unit.id)).filter((b) => b.available && (b.freeCount ?? 0) > 0).map(plainBox);
    const box = recommendBox(estimateId, analysis, free).recommendation?.box;
    if (box && smallerThan(box, result.recommendation?.box)) options.push({ unit: publicUnit(unit), box });
  }
  return options.sort((a, b) => boxFloorAreaM2(a.box) - boxFloorAreaM2(b.box)).slice(0, 3);
}
/** For the team: the box that holds the items in each unit (as the customer page would pick it), its price and free count. */
async function teamNetwork(store: PostgresStore, tenantId: string, unitId: string, estimateId: string, analysis: VisionAnalysis, result: EstimateResult) {
  const units = await store.listUnits(tenantId);
  if (units.length < 2) return [];
  const rows = [];
  for (const unit of units) {
    const priced = await store.getPricedBoxes(tenantId, unit.id);
    const offered = priced.filter((b) => b.available && b.freeCount !== 0);
    const box = recommendBox(estimateId, analysis, offered.map(plainBox)).recommendation?.box;
    const row = box ? priced.find((b) => b.id === box.id) : undefined;
    rows.push({
      unit: publicUnit(unit), current: unit.id === unitId,
      box: box ?? null, monthlyPrice: row?.monthlyPrice ?? null, freeCount: row?.freeCount ?? null,
      smaller: !!box && unit.id !== unitId && smallerThan(box, result.recommendation?.box),
    });
  }
  return rows;
}
/** Recalculates an estimate with another unit's catalog and moves it (and its quote) there. */
async function moveEstimateTo(store: PostgresStore, estimateId: string, record: EstimateRecord, unitId: string, actor: "customer" | "operator"): Promise<EstimateRecord> {
  const calculated = recommendBox(estimateId, record.analysis, await store.getBoxes(record.tenantId, unitId));
  const result: EstimateResult = { ...calculated, ...(record.result.createdAt ? { createdAt: record.result.createdAt } : {}) };
  await store.moveEstimate(estimateId, unitId, result);
  await appendAudit(store, {
    estimateId, tenantId: record.tenantId, type: "estimate.unit_changed", actor,
    payload: { from: record.unitId, to: unitId, recommendedBoxId: result.recommendation?.box.id ?? null },
  });
  return { ...record, unitId, result };
}

// Customer session for the public estimate page: /estimar/ (main operation), /estimar/?empresa=<tenant>
// and, for a filial, &unidade=<unit>. Estimates of the session belong to that unit (its catalog and its team).
app.post<{ Body: { tenantId?: unknown; unitId?: unknown; embed?: unknown } }>("/api/public/v1/sessions", async (request, reply) => {
  // Embedded page: the token also comes in the body, to be sent back in the x-customer-session header.
  const embed = request.body?.embed === true;
  const requested = request.body?.tenantId;
  const tenantId = isBlank(requested) ? DEMO_TENANT : tenantFrom(requested);
  // The company link has no unit: a network's customer picks one on the page. A unit's own link comes with it chosen.
  const linkUnit = !isBlank(request.body?.unitId);
  const unitId = linkUnit ? unitFrom(request.body?.unitId) : MAIN_UNIT;
  if (!tenantId || !unitId) return reply.code(400).send({ error: "invalid_tenant", message: "Link de atendimento inválido." });
  const { store } = await getServices();
  const [tenant, unit, billing, units] = await Promise.all([store.getTenant(tenantId), store.getUnit(tenantId, unitId), store.getBilling(tenantId), store.listUnits(tenantId)]);
  if (!tenant || !unit) return reply.code(404).send({ error: "tenant_not_found", message: "Link de atendimento inválido ou desativado." });
  if (billing?.blocked) return reply.code(403).send({ error: "tenant_suspended", message: SUSPENDED_MESSAGE, tenant: publicTenant(tenant) });
  const unitList = units.map(publicUnit);
  const current = customerToken(request);
  if (current) {
    const session = await store.getCustomerSession(sha256(current));
    // Back on the company link, the visitor keeps the unit they had picked.
    if (session?.tenantId === tenantId && (session.unitId === unitId || !linkUnit)) {
      const sessionUnit = units.find((u) => u.id === session.unitId) ?? unit;
      return {
        tenant: publicTenant(tenant), unit: publicUnit(sessionUnit), units: unitList, unitChosen: true,
        expiresAt: session.expiresAt, ...(embed ? { sessionToken: current } : {}),
      };
    }
  }
  await limit(store, "session-ip:" + clientIp(request), 30, 3600, "Muitos atendimentos iniciados a partir desta rede. Aguarde alguns minutos e tente novamente.");
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + CUSTOMER_SESSION_HOURS * 3600 * 1000);
  await store.createCustomerSession({ id: randomUUID(), tenantId, unitId, tokenHash: sha256(token), expiresAt });
  reply.header("set-cookie", serializeCookie(COOKIE.customer, token, { maxAge: CUSTOMER_SESSION_HOURS * 3600, secure: secureCookies(request) }));
  return reply.code(201).send({
    tenant: publicTenant(tenant), unit: publicUnit(unit), units: unitList, unitChosen: linkUnit || units.length < 2,
    expiresAt: expiresAt.toISOString(), ...(embed ? { sessionToken: token } : {}),
  });
});
// The customer picks the unit on the page (or changes it): their next estimates use its catalog and team.
app.put<{ Body: { unitId?: unknown } }>("/api/public/v1/sessions/unit", async (request, reply) => {
  const principal = await customer(request, reply) as CustomerPrincipal;
  const unitId = unitFrom(request.body?.unitId);
  const { store } = await getServices();
  const unit = unitId ? await store.getUnit(principal.tenantId, unitId) : undefined;
  if (!unit) return reply.code(400).send({ error: "invalid_unit", message: "Escolha uma das unidades da lista." });
  await store.setCustomerSessionUnit(principal.sessionId, unit.id);
  return { unit: publicUnit(unit) };
});

// ---------------------------------------------------------------------------
// Catalog (operators): one per unit, with the price and, optionally, how many boxes of each size are free.
app.get<{ Querystring: { unitId?: string } }>("/api/v1/boxes", async (request, reply) => {
  const principal = await operator(request, reply);
  const { store } = await getServices();
  const unit = await operatorUnit(store, principal, request.query?.unitId);
  return store.getPricedBoxes(principal.tenantId, unit.id);
});
/** Price in reais, up to 1 million, with cents; null or absent when not filled in. */
const validPrice = (value: unknown) => value === undefined || value === null || (typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 1_000_000);
/** Boxes of a size (total or free): a whole number up to 10 000; null or absent when the unit does not track it. */
const validCount = (value: unknown) => value === undefined || value === null || (Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 10_000);
const moreFreeThanTotal = (box: BoxInput) => typeof box.freeCount === "number" && typeof box.totalCount === "number" && box.freeCount > box.totalCount;
app.put<{ Body: { tenantId?: string; unitId?: unknown; boxes?: BoxInput[] } }>("/api/v1/boxes", async (request, reply) => {
  const principal = await operator(request, reply);
  const boxes = request.body?.boxes;
  if (!Array.isArray(boxes) || boxes.length === 0 || boxes.some((box) =>
    !box || typeof box.id !== "string" || !box.id || typeof box.label !== "string" || !box.label || typeof box.available !== "boolean" ||
    [box.usableLengthM, box.usableWidthM, box.usableHeightM, box.doorWidthM, box.doorHeightM].some((n) => !Number.isFinite(n) || n <= 0) ||
    !validPrice(box.monthlyPrice) || !validCount(box.freeCount) || !validCount(box.totalCount)
  ) || new Set(boxes.map((box) => box.id)).size !== boxes.length) return reply.code(400).send({ error: "invalid_box_catalog", message: "Catálogo inválido: use IDs únicos, nomes preenchidos, medidas maiores que zero, preço em reais e quantidades de boxes em número inteiro (ou em branco)." });
  const over = boxes.find(moreFreeThanTotal);
  if (over) return reply.code(400).send({ error: "free_above_total", message: `${over.label}: há mais boxes livres (${over.freeCount}) do que o total (${over.totalCount}).` });
  // Only the known fields are stored: anything else sent with a box would end up in estimates.
  const clean = boxes.map((box) => ({
    id: box.id, label: box.label, usableLengthM: box.usableLengthM, usableWidthM: box.usableWidthM, usableHeightM: box.usableHeightM,
    doorWidthM: box.doorWidthM, doorHeightM: box.doorHeightM, available: box.available,
    monthlyPrice: typeof box.monthlyPrice === "number" ? Math.round(box.monthlyPrice * 100) / 100 : null,
    freeCount: typeof box.freeCount === "number" ? box.freeCount : null,
    totalCount: typeof box.totalCount === "number" ? box.totalCount : null,
  }));
  const { store } = await getServices();
  const unit = await operatorUnit(store, principal, request.body?.unitId);
  await store.saveBoxes(principal.tenantId, unit.id, clean);
  return { tenantId: principal.tenantId, unitId: unit.id, boxes: await store.getPricedBoxes(principal.tenantId, unit.id) };
});

// A box was rented (delta -1) or vacated (+1): adjusts the free count of that size, when the unit tracks it.
app.post<{ Body: { unitId?: unknown; boxId?: unknown; delta?: unknown } }>("/api/v1/boxes/stock", async (request, reply) => {
  const principal = await operator(request, reply);
  const { boxId, delta } = request.body ?? {};
  if (typeof boxId !== "string" || !boxId || boxId.length > 80 || !Number.isInteger(delta) || delta === 0 || Math.abs(delta as number) > 100) {
    return reply.code(400).send({ error: "invalid_stock_change", message: "Informe o box e quantos entram ou saem (número inteiro)." });
  }
  const { store } = await getServices();
  const unit = await operatorUnit(store, principal, request.body?.unitId);
  const freeCount = await store.adjustFreeCount(principal.tenantId, unit.id, boxId, delta as number);
  if (freeCount === undefined) return reply.code(404).send({ error: "box_not_found", message: "Este box não está no catálogo da unidade." });
  return { unitId: unit.id, boxId, freeCount, tracked: freeCount !== null };
});

// ---------------------------------------------------------------------------
// Estimates: the same flow for operators (/api/v1) and customers (/api/public/v1)
const appendAudit = (store: PostgresStore, event: Omit<AuditEvent, "eventId" | "occurredAt"> & { type: AuditEventType }) =>
  store.append({ ...event, eventId: randomUUID(), occurredAt: new Date().toISOString() });

function dailyEstimateLimit(): number {
  const value = Number(readEnv(ENV.dailyEstimateLimit));
  return Number.isInteger(value) && value > 0 ? value : DEFAULT_DAILY_ESTIMATE_LIMIT;
}

function validReviewItems(items: unknown): items is DetectedItem[] {
  return Array.isArray(items) && items.length > 0 && items.length <= 100 && items.every((item: Partial<DetectedItem> | null) =>
    !!item && typeof item.category === "string" && item.category.length > 0 && item.category.length <= 80 &&
    Number.isInteger(item.quantity) && (item.quantity ?? -1) >= 0 && (item.quantity ?? 0) <= 1000 &&
    [item.dimensionsM?.length, item.dimensionsM?.width, item.dimensionsM?.height].every((n) => typeof n === "number" && Number.isFinite(n) && n > 0 && n <= 20) &&
    typeof item.confidence === "number" && Number.isFinite(item.confidence) && typeof item.stackable === "boolean" &&
    (item.upright === undefined || typeof item.upright === "boolean"));
}

/** Only the fields of a reviewed item are stored; "Empilha" wins over "Em pé", as on the review screen. */
const reviewItem = (item: DetectedItem): DetectedItem => ({
  category: item.category, quantity: item.quantity,
  dimensionsM: { length: item.dimensionsM.length, width: item.dimensionsM.width, height: item.dimensionsM.height },
  confidence: item.confidence, stackable: item.stackable, upright: !item.stackable && item.upright === true,
  evidence: typeof item.evidence === "string" ? item.evidence.slice(0, 300) : "",
});

function registerEstimateFlow(prefix: "/api/v1" | "/api/public/v1", resolve: Resolver): void {
  app.post(`${prefix}/uploads`, async (request, reply) => {
    const principal = await resolve(request, reply);
    if (!request.isMultipart()) return reply.code(415).send({ error: "multipart_required", message: "Envie a imagem como multipart/form-data." });
    const { store, images } = await getServices();
    const limitMessage = "Limite de envio de imagens atingido. Aguarde e tente novamente.";
    // A customer sends up to 8 images per estimate (6 estimates per hour); the team works in larger batches.
    await limit(store, "upload:" + actorKey(principal), principal.kind === "customer" ? 60 : 400, 3600, limitMessage);
    if (principal.kind === "customer") await limit(store, "upload-ip:" + clientIp(request), 120, 3600, limitMessage);
    const part = await request.file();
    if (!part) return reply.code(400).send({ error: "image_required", message: "Envie uma imagem." });
    const bytes = await part.toBuffer();
    if (!LocalImageStorage.isValidImage(part.mimetype, bytes)) return reply.code(415).send({ error: "unsupported_or_invalid_image", message: "Formato de imagem não aceito. Envie JPEG, PNG ou WebP." });
    const asset = {
      ...await images.save(principal.tenantId, part.mimetype, bytes),
      customerSessionId: principal.kind === "customer" ? principal.sessionId : null,
    };
    try { await store.addAsset(asset); }
    catch (error) { await images.delete(asset).catch(() => undefined); throw error; }
    return reply.code(201).send({
      assetId: asset.assetId, sha256: asset.sha256, view: "unknown",
      mimeType: asset.mimeType, byteSize: asset.byteSize, expiresInHours: PHOTO_RETENTION_HOURS,
    });
  });

  app.post<{ Body: Partial<EstimateRequest> }>(`${prefix}/estimates`, async (request, reply) => {
    const principal = await resolve(request, reply);
    const body = request.body;
    if (!body || body.consentAccepted !== true || !Array.isArray(body.photos) || body.photos.length < 2 || body.photos.length > 8 ||
      body.photos.some((photo) => typeof photo?.assetId !== "string" || typeof photo?.sha256 !== "string")) {
      return reply.code(400).send({ error: "invalid_request", message: "Aceite o processamento e envie de duas a oito fotos." });
    }
    const tenantId = principal.tenantId;
    const services = await getServices();
    const { store } = services;
    // The unit decides the catalog and who on the team sees the estimate.
    const unit = principal.kind === "customer"
      ? await store.getUnit(tenantId, principal.unitId)
      : await operatorUnit(store, principal, (body as { unitId?: unknown }).unitId);
    if (!unit) throw new HttpError(410, "unit_unavailable", "Este link de atendimento não está mais ativo. Fale com a empresa.");
    const limitMessage = "Limite de estimativas atingido. Aguarde e tente novamente.";
    if (principal.kind === "customer") {
      await limit(store, "estimate:" + actorKey(principal), 6, 3600, limitMessage);
      await limit(store, "estimate-ip:" + clientIp(request), 20, 3600, limitMessage);
    } else {
      await limit(store, "estimate:" + actorKey(principal), 60, 3600, limitMessage);
    }
    if (await store.countEstimatesSince(tenantId, 24) >= dailyEstimateLimit()) {
      throw new HttpError(429, "daily_limit_reached", "Esta operação atingiu o limite diário de estimativas. Tente novamente amanhã ou fale com o atendimento.");
    }
    // Plan allowance: by default the excess only shows (nobody loses a customer); a plan may block it.
    const plan = await store.planStatus(tenantId);
    if (plan?.limits.blockEstimates && plan.limits.estimates !== null && plan.usage.estimates >= plan.limits.estimates) {
      let contact = "";
      if (principal.kind === "customer") {
        const [tenant, unit] = await Promise.all([store.getTenant(tenantId), store.getUnit(tenantId, principal.unitId)]);
        const number = unit?.whatsapp ?? tenant?.whatsapp;
        if (number) contact = " " + phoneBR(number);
      }
      throw new HttpError(429, "plan_estimates_reached", principal.kind === "customer"
        ? "A estimativa online desta empresa está indisponível no momento. Fale com a equipe pelo WhatsApp" + contact + "."
        : `O seu ${planName(plan)} chegou a ${plan.limits.estimates} estimativas neste ciclo (até ${brDate(plan.cycle.end)}). Para ampliar, fale com a Boxly.`);
    }
    const photos = body.photos;
    const vision = await visionFor(services, tenantId);
    const photoAssets = await Promise.all(photos.map(async (photo) => ({ photo, asset: await store.getAsset(tenantId, photo.assetId) })));
    if (photoAssets.some(({ photo, asset }) => !asset || asset.sha256 !== photo.sha256 ||
      (principal.kind === "customer" && asset.customerSessionId !== principal.sessionId))) {
      return reply.code(400).send({ error: "invalid_photo_reference", message: "Uma ou mais fotos não pertencem a este atendimento ou expiraram." });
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
    await store.createEstimate({
      estimateId, tenantId, unitId: unit.id, customerSessionId: principal.kind === "customer" ? principal.sessionId : null,
      analysis: initialAnalysis, result: initialResult, photoAssetIds: photos.map((photo) => photo.assetId),
    });
    await appendAudit(store, {
      estimateId, tenantId, type: "estimate.requested", actor: principal.kind,
      payload: { consentAccepted: true, channel: principal.kind === "customer" ? "public_page" : "operator_portal", photoCount: photos.length, photoHashes: photos.map((photo) => photo.sha256), externalReference: body.externalReference ?? null },
    });
    await appendAudit(store, {
      estimateId, tenantId, type: "photos.accepted", actor: "system",
      payload: { assetIds: photos.map((photo) => photo.assetId), retentionHours: PHOTO_RETENTION_HOURS },
    });
    try {
      const startedAt = Date.now();
      const analysis = await vision.analyze({ tenantId, photos });
      const durationMs = Date.now() - startedAt;
      const boxes = await store.getBoxes(tenantId, unit.id);
      const provisional = recommendBox(estimateId, analysis, boxes);
      const { recommendation: _notExposedBeforeReview, ...draft } = provisional;
      const result: EstimateResult = {
        ...draft, status: "needs_review", createdAt,
        warnings: [...draft.warnings, "Revise itens e dimensões e confirme antes da recomendação final."],
      };
      await store.updateEstimate(estimateId, analysis, result);
      await appendAudit(store, {
        estimateId, tenantId, type: "vision.completed", actor: "system",
        payload: {
          provider: analysis.provider, model: analysis.model, promptVersion: analysis.promptVersion, confidence: analysis.confidence,
          itemCount: analysis.items.length, durationMs, inputTokens: analysis.usage?.inputTokens ?? null, outputTokens: analysis.usage?.outputTokens ?? null,
        },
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

  app.put<{ Params: { id: string }; Body: { items?: DetectedItem[] } }>(`${prefix}/estimates/:id/review`, async (request, reply) => {
    const principal = await resolve(request, reply);
    const body = request.body?.items;
    const { store } = await getServices();
    const record = await findEstimate(store, principal, request.params.id);
    if (!validReviewItems(body)) return reply.code(400).send({ error: "invalid_review_items", message: "Revise os itens: quantidades devem ser números inteiros e as medidas, maiores que zero." });
    const items = body.map(reviewItem);
    const analysis = { ...record.analysis, items };
    const boxes = await store.getBoxes(record.tenantId, record.unitId);
    const calculated = recommendBox(request.params.id, analysis, boxes);
    const result: EstimateResult = {
      ...calculated,
      ...(record.result.createdAt ? { createdAt: record.result.createdAt } : {}),
    };
    await store.updateEstimate(request.params.id, analysis, result);
    await appendAudit(store, {
      estimateId: request.params.id, tenantId: record.tenantId, type: "inventory.reviewed", actor: principal.kind,
      payload: { items },
    });
    await appendAudit(store, {
      estimateId: request.params.id, tenantId: record.tenantId, type: "recommendation.generated", actor: "system",
      payload: { algorithmVersion: result.algorithmVersion, status: result.status, recommendedBoxId: result.recommendation?.box.id ?? null },
    });
    if (principal.kind !== "customer") return result;
    return { ...result, network: await customerNetwork(store, record.tenantId, record.unitId, request.params.id, analysis, result) };
  });

  app.get<{ Params: { id: string } }>(`${prefix}/estimates/:id`, async (request, reply) => {
    const principal = await resolve(request, reply);
    const { store } = await getServices();
    return (await findEstimate(store, principal, request.params.id)).result;
  });
}
registerEstimateFlow("/api/v1", operator as Resolver);
registerEstimateFlow("/api/public/v1", customer);

// ---------------------------------------------------------------------------
// Quote requests: after confirming the items, the customer leaves a name and WhatsApp; the team follows up
// in the Cotações menu. Photos of a requested quote are kept for QUOTE_PHOTO_DAYS so the team can check them.
const quoteNotFound = () => new HttpError(404, "quote_not_found", "Cotação não encontrada.");
const isQuoteStatus = (value: unknown): value is QuoteStatus => typeof value === "string" && (QUOTE_STATUSES as readonly string[]).includes(value);
const personName = (value: unknown) => typeof value === "string" ? value.replace(/[\u0000-\u001f\u007f]/g, "").trim().replace(/\s+/g, " ") : "";

app.post<{ Params: { id: string }; Body: { name?: unknown; whatsapp?: unknown; email?: unknown; contactConsent?: unknown; unitId?: unknown } }>("/api/public/v1/estimates/:id/quote", async (request, reply) => {
  const principal = await customer(request, reply);
  const body = request.body ?? {};
  const name = personName(body.name);
  if (name.length < 2 || name.length > 80) return reply.code(400).send({ error: "invalid_name", message: "Informe seu nome." });
  const whatsapp = normalizeWhatsapp(body.whatsapp);
  if (!whatsapp) return reply.code(400).send({ error: "invalid_whatsapp", message: "Informe um WhatsApp com DDD, por exemplo (11) 98765-4321." });
  const emailText = typeof body.email === "string" ? body.email.trim() : "";
  const email = emailText ? normalizeEmail(emailText) : null;
  if (email !== null && (!EMAIL_RE.test(email) || email.length > 120)) return reply.code(400).send({ error: "invalid_email", message: "Confira o e-mail ou deixe o campo em branco." });
  if (body.contactConsent !== true) return reply.code(400).send({ error: "contact_consent_required", message: "Autorize o contato da equipe para enviar o pedido." });
  const chosenUnit = isBlank(body.unitId) ? undefined : unitFrom(body.unitId);
  if (!isBlank(body.unitId) && !chosenUnit) return reply.code(400).send({ error: "invalid_unit", message: "Escolha uma das unidades da lista." });
  const { store } = await getServices();
  let record = await findEstimate(store, principal, request.params.id);
  if (!await store.wasReviewed(request.params.id)) {
    return reply.code(409).send({ error: "estimate_not_reviewed", message: "Confirme a lista de itens antes de pedir a cotação." });
  }
  const limitMessage = "Muitos pedidos de cotação. Aguarde alguns minutos e tente novamente.";
  await limit(store, "quote:" + actorKey(principal), 5, 3600, limitMessage);
  await limit(store, "quote-ip:" + clientIp(request), 20, 3600, limitMessage);
  // Another unit of the network (where the box is free): the estimate goes there, recalculated with its catalog.
  let originUnitId: string | null = null;
  if (chosenUnit && chosenUnit !== record.unitId && !await store.hasQuote(request.params.id)) {
    if (!await store.getUnit(principal.tenantId, chosenUnit)) return reply.code(400).send({ error: "invalid_unit", message: "Escolha uma das unidades da lista." });
    originUnitId = record.unitId;
    record = await moveEstimateTo(store, request.params.id, record, chosenUnit, "customer");
  }
  const { quote, created } = await store.createQuote({ id: randomUUID(), tenantId: principal.tenantId, estimateId: request.params.id, name, whatsapp, email, originUnitId }, quoteCode);
  if (created) {
    await store.extendAssets(principal.tenantId, record.photoAssetIds, QUOTE_PHOTO_DAYS);
    // Contact data stays in the quote only (deleted on schedule); the audit keeps the code.
    await appendAudit(store, {
      estimateId: request.params.id, tenantId: principal.tenantId, type: "quote.requested", actor: "customer",
      payload: { quoteId: quote.id, code: quote.code, photoRetentionDays: QUOTE_PHOTO_DAYS },
    });
  }
  const [tenant, unit] = await Promise.all([store.getTenant(principal.tenantId), store.getUnit(principal.tenantId, record.unitId)]);
  // A filial answers on its own WhatsApp when it has one, and its name goes with the company's.
  const displayName = tenant ? (unit?.kind === "filial" ? `${tenant.name} – ${unit.name}` : tenant.name) : "";
  const whatsappNumber = unit?.whatsapp ?? tenant?.whatsapp ?? null;
  if (created && tenant && emailConfigured()) {
    // A failed notice never blocks the customer: the quote is already in the panel.
    const to = tenant.notifyEmails.length ? tenant.notifyEmails : await store.ownerEmails(principal.tenantId);
    await sendEmail(quoteNoticeEmail({
      to, tenantName: displayName, code: quote.code, customerName: quote.name, whatsapp: quote.whatsapp,
      result: record.result, panelUrl: publicAppUrl(),
    }), request.log);
  }
  const text = quoteMessage({ code: quote.code, tenantName: displayName, customerName: quote.name, result: record.result });
  return reply.code(created ? 201 : 200).send({
    code: quote.code, status: quote.status, createdAt: quote.createdAt, photoRetentionDays: QUOTE_PHOTO_DAYS,
    unit: unit ? publicUnit(unit) : null, recommendation: record.result.recommendation ?? null,
    tenantName: tenant ? displayName : null, whatsappUrl: whatsappNumber ? whatsappLink(whatsappNumber, text) : null,
  });
});

app.get<{ Querystring: { status?: string; q?: string; unitId?: string } }>("/api/v1/quotes", async (request, reply) => {
  const principal = await operator(request, reply);
  const status = request.query?.status || undefined;
  if (status !== undefined && !isQuoteStatus(status)) return reply.code(400).send({ error: "invalid_status", message: "Situação inválida." });
  // The search is a literal text: % and _ do not act as wildcards.
  const search = String(request.query?.q ?? "").trim().slice(0, 80).replace(/[\\%_]/g, "\\$&");
  const unitId = listUnitFilter(principal, request.query?.unitId);
  const { store } = await getServices();
  const [quotes, newCount] = await Promise.all([
    store.listQuotes(principal.tenantId, { ...(status ? { status } : {}), ...(search ? { search } : {}), unitId }),
    store.countNewQuotes(principal.tenantId, principal.unitId),
  ]);
  return { quotes, newCount };
});

/** A quote of the caller's company and, for filial staff, of their unit. */
async function findQuote(store: PostgresStore, principal: OperatorPrincipal, id: string): Promise<QuoteRecord> {
  if (!UUID_RE.test(id)) throw quoteNotFound();
  const quote = await store.getQuote(principal.tenantId, id);
  if (!quote || !canSeeUnit(principal, quote.unitId)) throw quoteNotFound();
  return quote;
}

app.get<{ Params: { id: string } }>("/api/v1/quotes/:id", async (request, reply) => {
  const principal = await operator(request, reply);
  const { store } = await getServices();
  const quote = await findQuote(store, principal, request.params.id);
  const estimate = await store.getEstimate(principal.tenantId, quote.estimateId);
  // Photos still stored (they are deleted when their retention ends).
  const photoIds = (await store.getAssets(principal.tenantId, estimate?.photoAssetIds ?? [])).map((asset) => asset.assetId);
  const network = estimate ? await teamNetwork(store, principal.tenantId, estimate.unitId, quote.estimateId, estimate.analysis, estimate.result) : [];
  return { quote, estimate: estimate?.result ?? null, photoIds, photoCount: estimate?.photoAssetIds.length ?? 0, network };
});

app.patch<{ Params: { id: string }; Body: { status?: unknown; notes?: unknown; unitId?: unknown } }>("/api/v1/quotes/:id", async (request, reply) => {
  const principal = await operator(request, reply);
  const { status, notes, unitId } = request.body ?? {};
  if (unitId !== undefined) {
    // The matriz (owners and staff of the whole company) hands a quote to another unit; it is recalculated there.
    if (status !== undefined || notes !== undefined) return reply.code(400).send({ error: "invalid_quote_update", message: "Mude a unidade separadamente." });
    if (principal.unitId !== null) throw new HttpError(403, "unit_move_not_allowed", "Só os donos e a equipe da matriz mudam a cotação de unidade.");
    const { store } = await getServices();
    const quote = await findQuote(store, principal, request.params.id);
    const target = unitFrom(unitId);
    if (!target || !await store.getUnit(principal.tenantId, target)) throw unitNotFound();
    const estimate = await store.getEstimate(principal.tenantId, quote.estimateId);
    if (!estimate) throw quoteNotFound();
    if (target !== estimate.unitId) {
      await moveEstimateTo(store, quote.estimateId, estimate, target, "operator");
      await store.setQuoteOrigin(quote.id, estimate.unitId);
    }
    return (await store.getQuote(principal.tenantId, quote.id))!;
  }
  if ((status === undefined && notes === undefined) || (status !== undefined && !isQuoteStatus(status)) ||
    (notes !== undefined && (typeof notes !== "string" || notes.length > 2000))) {
    return reply.code(400).send({ error: "invalid_quote_update", message: "Escolha uma situação válida; a observação pode ter até 2.000 caracteres." });
  }
  const { store } = await getServices();
  await findQuote(store, principal, request.params.id);
  const updated = (await store.updateQuote(principal.tenantId, request.params.id, {
    ...(status !== undefined ? { status } : {}), ...(typeof notes === "string" ? { notes: notes.trim() } : {}),
  }))!;
  await appendAudit(store, {
    estimateId: updated.estimateId, tenantId: principal.tenantId, type: "quote.updated", actor: "operator",
    payload: { quoteId: updated.id, status: updated.status, notesChanged: notes !== undefined },
  });
  return updated;
});

// Owners delete a request (a test, spam, or a customer who asked to be forgotten): the contact data goes away and
// the photos go back to the normal 24-hour retention, so those older than that are deleted now. The estimate stays.
app.delete<{ Params: { id: string } }>("/api/v1/quotes/:id", async (request, reply) => {
  const principal = await operator(request, reply);
  if (principal.role !== "owner") throw new HttpError(403, "owner_required", "Somente donos da operação podem excluir cotações.");
  const { store, images } = await getServices();
  await findQuote(store, principal, request.params.id);
  const deleted = await store.deleteQuote(principal.tenantId, request.params.id);
  if (!deleted) throw quoteNotFound();
  const estimate = await store.getEstimate(principal.tenantId, deleted.estimateId);
  let photosDeleted = 0;
  for (const asset of await store.restoreAssetRetention(principal.tenantId, estimate?.photoAssetIds ?? [], PHOTO_RETENTION_HOURS)) {
    try {
      await images.delete(asset);
      await store.deleteAsset(asset.assetId);
      photosDeleted += 1;
    } catch (error) {
      // Already expired: the daily cleanup tries again.
      app.log.error({ err: error, assetId: asset.assetId }, "photo deletion failed");
    }
  }
  await appendAudit(store, {
    estimateId: deleted.estimateId, tenantId: principal.tenantId, type: "quote.deleted", actor: "operator",
    payload: { quoteId: deleted.id, code: deleted.code, photosDeleted },
  });
  return reply.code(200).send({ deleted: true, code: deleted.code, photosDeleted });
});

app.get<{ Params: { id: string; assetId: string } }>("/api/v1/quotes/:id/photos/:assetId", async (request, reply) => {
  const principal = await operator(request, reply);
  const { store, images } = await getServices();
  const quote = await findQuote(store, principal, request.params.id);
  const estimate = await store.getEstimate(principal.tenantId, quote.estimateId);
  const asset = estimate?.photoAssetIds.includes(request.params.assetId) ? await store.getAsset(principal.tenantId, request.params.assetId) : undefined;
  if (!asset) return reply.code(404).send({ error: "photo_not_found", message: "Foto não encontrada ou já excluída pelo prazo de guarda." });
  const image = await images.read(asset);
  return reply.header("cache-control", "private, max-age=300").header("x-content-type-options", "nosniff").type(image.mimeType).send(image.bytes);
});

// Operation settings: the name customers see, the WhatsApp that receives quote requests and the company data
// shown in the privacy policy (legal name, CNPJ, privacy e-mail; optional until the product is validated).
type OptionalField = { ok: true; value: string | null } | { ok: false };
/** Optional text of the Operação form: absent keeps the stored value, null or blank clears it. */
function optionalField(raw: unknown, stored: string | null, parse: (text: string) => string | undefined): OptionalField {
  if (raw === undefined) return { ok: true, value: stored };
  if (raw === null || (typeof raw === "string" && !raw.trim())) return { ok: true, value: null };
  if (typeof raw !== "string") return { ok: false };
  const value = parse(raw.trim());
  return value === undefined ? { ok: false } : { ok: true, value };
}
const legalNameOf = (text: string) => { const name = personName(text); return name.length >= 2 && name.length <= 120 ? name : undefined; };
const privacyEmailOf = (text: string) => { const email = normalizeEmail(text); return EMAIL_RE.test(email) && email.length <= 120 ? email : undefined; };

app.get("/api/v1/tenant", async (request, reply) => {
  const principal = await operator(request, reply);
  const { store } = await getServices();
  const tenant = await store.getTenant(principal.tenantId);
  if (!tenant) throw new HttpError(404, "tenant_not_found", "Operação não encontrada.");
  return tenantBody(tenant, principal.role);
});
/** Up to 5 e-mails, separated by commas, semicolons, spaces or lines; undefined when one is invalid. */
function noticeEmailsOf(raw: unknown): string[] | undefined {
  const parts = Array.isArray(raw) ? raw : typeof raw === "string" && raw.length <= 800 ? raw.split(/[,;\s]+/) : undefined;
  if (!parts) return undefined;
  const emails = [...new Set(parts.map((part) => typeof part === "string" ? normalizeEmail(part) : "").filter(Boolean))];
  return emails.length <= 5 && emails.every((email) => EMAIL_RE.test(email) && email.length <= 120) ? emails : undefined;
}
app.put<{ Body: { name?: unknown; whatsapp?: unknown; legalName?: unknown; cnpj?: unknown; privacyEmail?: unknown; notifyEmails?: unknown } }>("/api/v1/tenant", async (request, reply) => {
  const principal = await operator(request, reply);
  if (principal.role !== "owner") throw new HttpError(403, "owner_required", "Somente donos da operação podem alterar o nome e o WhatsApp.");
  const name = personName(request.body?.name);
  if (name.length < 2 || name.length > 80) return reply.code(400).send({ error: "invalid_name", message: "Informe o nome da operação (2 a 80 caracteres)." });
  const rawWhatsapp = request.body?.whatsapp;
  const cleared = rawWhatsapp === undefined || rawWhatsapp === null || (typeof rawWhatsapp === "string" && !rawWhatsapp.trim());
  const whatsapp = cleared ? null : normalizeWhatsapp(rawWhatsapp);
  if (whatsapp === undefined) return reply.code(400).send({ error: "invalid_whatsapp", message: "Informe o WhatsApp com DDD, por exemplo (11) 98765-4321, ou deixe em branco." });
  const { store } = await getServices();
  const stored = await store.getTenant(principal.tenantId);
  if (!stored) throw new HttpError(404, "tenant_not_found", "Operação não encontrada.");
  const legalName = optionalField(request.body?.legalName, stored.legalName, legalNameOf);
  if (!legalName.ok) return reply.code(400).send({ error: "invalid_legal_name", message: "Informe a razão social (2 a 120 caracteres) ou deixe em branco." });
  const cnpj = optionalField(request.body?.cnpj, stored.cnpj, formatCnpj);
  if (!cnpj.ok) return reply.code(400).send({ error: "invalid_cnpj", message: "CNPJ inválido. Confira os números e os dígitos finais, ou deixe em branco." });
  const privacyEmail = optionalField(request.body?.privacyEmail, stored.privacyEmail, privacyEmailOf);
  if (!privacyEmail.ok) return reply.code(400).send({ error: "invalid_privacy_email", message: "Confira o e-mail para privacidade ou deixe em branco." });
  const notifyEmails = request.body?.notifyEmails === undefined ? stored.notifyEmails : noticeEmailsOf(request.body.notifyEmails ?? "");
  if (!notifyEmails) return reply.code(400).send({ error: "invalid_notify_emails", message: "Confira os e-mails de aviso (até 5, separados por vírgula) ou deixe em branco." });
  await store.updateTenant(principal.tenantId, { name, whatsapp, legalName: legalName.value, cnpj: cnpj.value, privacyEmail: privacyEmail.value, notifyEmails });
  return tenantBody((await store.getTenant(principal.tenantId))!, principal.role);
});

// ---------------------------------------------------------------------------
// Aparência (owners): main color, a short welcome and the logo shown on the customer page and in the panel.
const BRAND_COLOR_RE = /^#[0-9a-f]{6}$/i;
const LOGO_MAX_BYTES = 500 * 1024;
const ownerOnly = async (request: FastifyRequest, reply: FastifyReply) => {
  const principal = await operator(request, reply);
  if (principal.role !== "owner") throw new HttpError(403, "owner_required", "Somente donos da operação podem alterar a aparência.");
  return principal;
};
app.put<{ Body: { color?: unknown; welcome?: unknown } }>("/api/v1/tenant/brand", async (request, reply) => {
  const principal = await ownerOnly(request, reply);
  const rawColor = request.body?.color;
  const color = rawColor === null || rawColor === undefined || rawColor === "" ? null : typeof rawColor === "string" && BRAND_COLOR_RE.test(rawColor.trim()) ? rawColor.trim().toLowerCase() : undefined;
  if (color === undefined) return reply.code(400).send({ error: "invalid_color", message: "Escolha uma cor válida (por exemplo #185c46) ou deixe a cor padrão." });
  const rawWelcome = request.body?.welcome;
  const welcome = rawWelcome === null || rawWelcome === undefined ? "" : typeof rawWelcome === "string" ? rawWelcome.replace(/[\u0000-\u001f\u007f]/g, " ").trim().replace(/\s+/g, " ") : undefined;
  if (welcome === undefined || welcome.length > 160) return reply.code(400).send({ error: "invalid_welcome", message: "A frase de boas-vindas pode ter até 160 caracteres." });
  const { store } = await getServices();
  await store.setBrand(principal.tenantId, color, welcome || null);
  return tenantBody((await store.getTenant(principal.tenantId))!, principal.role);
});
app.put("/api/v1/tenant/logo", async (request, reply) => {
  const principal = await ownerOnly(request, reply);
  if (!request.isMultipart()) return reply.code(415).send({ error: "multipart_required", message: "Envie o logo como multipart/form-data." });
  const part = await request.file();
  if (!part) return reply.code(400).send({ error: "image_required", message: "Escolha a imagem do logo." });
  const bytes = await part.toBuffer();
  if (!LocalImageStorage.isValidImage(part.mimetype, bytes)) return reply.code(415).send({ error: "unsupported_or_invalid_image", message: "Formato não aceito. Envie o logo em PNG, JPG ou WebP." });
  if (bytes.length > LOGO_MAX_BYTES) return reply.code(413).send({ error: "logo_too_large", message: "O logo deve ter até 500 KB." });
  const { store } = await getServices();
  await store.setLogo(principal.tenantId, { bytes, mime: part.mimetype });
  return tenantBody((await store.getTenant(principal.tenantId))!, principal.role);
});
app.delete("/api/v1/tenant/logo", async (request, reply) => {
  const principal = await ownerOnly(request, reply);
  const { store } = await getServices();
  await store.setLogo(principal.tenantId, null);
  return tenantBody((await store.getTenant(principal.tenantId))!, principal.role);
});
// Public: name and color for the button embed.js draws on the company's site.
app.get<{ Params: { id: string } }>("/api/public/v1/tenants/:id/brand", async (request, reply) => {
  const tenantId = tenantFrom(request.params.id);
  const { store } = await getServices();
  const tenant = tenantId ? await store.getTenant(tenantId) : undefined;
  reply.header("access-control-allow-origin", "*");
  reply.header("cache-control", "public, max-age=300");
  if (!tenant) return reply.code(404).send({ error: "tenant_not_found", message: "Empresa não encontrada." });
  return { name: tenant.name, ...brandView(tenant) };
});
// Public: the customer page, the panel and the companies' sites show it; a new logo gets a new address (?v=).
app.get<{ Params: { id: string }; Querystring: { v?: string } }>("/api/public/v1/tenants/:id/logo", async (request, reply) => {
  const tenantId = tenantFrom(request.params.id);
  const { store } = await getServices();
  const logo = tenantId ? await store.getLogo(tenantId) : undefined;
  if (!logo) return reply.code(404).send({ error: "logo_not_found", message: "Logo não encontrado." });
  reply.header("content-type", logo.mime);
  reply.header("x-content-type-options", "nosniff");
  reply.header("cache-control", request.query?.v ? "public, max-age=31536000, immutable" : "public, max-age=300");
  return reply.send(logo.bytes);
});

// ---------------------------------------------------------------------------
// Units (Operação → Unidades): the matriz and the filiais of a company. Each has its own catalog and
// customer link, and may have its own WhatsApp (blank uses the company's). Owners manage them.
const unitBody = (tenantId: string, unit: UnitRecord) => ({ ...unit, customerPath: customerPath(tenantId, unit.id) });
type UnitInput = { name?: unknown; whatsapp?: unknown; address?: unknown };
function unitFields(body: UnitInput | undefined): { name: string; whatsapp: string | null; address: string | null } | { error: string; message: string } {
  const name = personName(body?.name);
  if (name.length < 2 || name.length > 60) return { error: "invalid_unit_name", message: "Informe o nome da unidade (2 a 60 caracteres)." };
  if (body?.address !== undefined && body.address !== null && typeof body.address !== "string") return { error: "invalid_address", message: "Endereço inválido." };
  const address = personName(body?.address) || null;
  if (address && address.length > 120) return { error: "invalid_address", message: "Use até 120 caracteres no endereço (por exemplo, rua e bairro)." };
  if (isBlank(body?.whatsapp) || (typeof body?.whatsapp === "string" && !body.whatsapp.trim())) return { name, whatsapp: null, address };
  const whatsapp = normalizeWhatsapp(body?.whatsapp);
  return whatsapp ? { name, whatsapp, address } : { error: "invalid_whatsapp", message: "Informe o WhatsApp com DDD, por exemplo (11) 98765-4321, ou deixe em branco para usar o da empresa." };
}

app.get("/api/v1/units", async (request, reply) => {
  const principal = await operator(request, reply);
  const { store } = await getServices();
  const units = (await store.listUnits(principal.tenantId)).filter((unit) => canSeeUnit(principal, unit.id));
  return { units: units.map((unit) => unitBody(principal.tenantId, unit)), canManage: principal.role === "owner", yourUnitId: principal.unitId };
});

app.post<{ Body: UnitInput }>("/api/v1/units", async (request, reply) => {
  const principal = await owner(request, reply);
  const fields = unitFields(request.body);
  if ("error" in fields) return reply.code(400).send(fields);
  const { store } = await getServices();
  await checkPlanLimit(store, principal.tenantId, "units");
  await limit(store, "unit-add:" + principal.tenantId, 30, 3600, "Muitas unidades criadas em pouco tempo. Aguarde alguns minutos e tente novamente.");
  if ((await store.listUnits(principal.tenantId)).length >= 100) {
    return reply.code(409).send({ error: "too_many_units", message: "Limite de 100 unidades por empresa." });
  }
  const base = slugOf(fields.name) || "filial";
  // The ID goes in the customer link; a name already used gets -2, -3...
  let created: string | undefined;
  for (let n = 1; n <= 20 && !created; n++) {
    const id = (n === 1 ? base : `${base.slice(0, 36)}-${n}`);
    if (id !== MAIN_UNIT && await store.createUnit(principal.tenantId, { id, ...fields })) created = id;
  }
  if (!created) return reply.code(409).send({ error: "unit_exists", message: "Já existe uma unidade com este nome. Use outro nome." });
  // A new filial starts with the matriz's box sizes and prices; the counts (total and free) are filled in by the team.
  const mainBoxes = await store.getPricedBoxes(principal.tenantId, MAIN_UNIT);
  await store.saveBoxes(principal.tenantId, created, mainBoxes.map((box) => ({ ...box, freeCount: null, totalCount: null })));
  request.log.info({ tenantId: principal.tenantId, unitId: created }, "unit created");
  return reply.code(201).send(unitBody(principal.tenantId, (await store.getUnit(principal.tenantId, created))!));
});

app.patch<{ Params: { id: string }; Body: UnitInput }>("/api/v1/units/:id", async (request, reply) => {
  const principal = await owner(request, reply);
  const fields = unitFields(request.body);
  if ("error" in fields) return reply.code(400).send(fields);
  const { store } = await getServices();
  const unitId = unitFrom(request.params.id);
  if (!unitId || !await store.getUnit(principal.tenantId, unitId)) throw unitNotFound();
  await store.updateUnit(principal.tenantId, unitId, fields);
  return unitBody(principal.tenantId, (await store.getUnit(principal.tenantId, unitId))!);
});

app.delete<{ Params: { id: string } }>("/api/v1/units/:id", async (request, reply) => {
  const principal = await owner(request, reply);
  const { store } = await getServices();
  const unitId = unitFrom(request.params.id);
  const unit = unitId ? await store.getUnit(principal.tenantId, unitId) : undefined;
  if (!unit) throw unitNotFound();
  if (unit.kind === "matriz") return reply.code(409).send({ error: "main_unit", message: "A matriz não pode ser excluída." });
  const usage = await store.unitUsage(principal.tenantId, unit.id);
  if (usage.members > 0) return reply.code(409).send({ error: "unit_has_members", message: "Esta unidade tem pessoas na equipe. Mude a unidade delas no menu Equipe antes de excluir." });
  if (usage.estimates > 0) return reply.code(409).send({ error: "unit_has_estimates", message: "Esta unidade já tem estimativas no histórico e não pode ser excluída. Você pode renomeá-la." });
  await store.deleteUnit(principal.tenantId, unit.id);
  request.log.info({ tenantId: principal.tenantId, unitId: unit.id }, "unit deleted");
  return { status: "deleted", id: unit.id };
});

// ---------------------------------------------------------------------------
// Platform administration (Empresas menu, PLATFORM_ADMIN_EMAILS): each company is a separate tenant with its
// own owners, team, units, catalog and quotes. Creating one also creates the first owner's login.
app.get("/api/v1/admin/tenants", async (request, reply) => {
  await platformAdmin(request, reply);
  const { store } = await getServices();
  const tenants = await store.listTenantsOverview();
  return { tenants: tenants.map((tenant) => ({ ...tenant, customerPath: customerPath(tenant.id) })) };
});

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (value: string) => DATE_RE.test(value) && !Number.isNaN(Date.parse(value + "T12:00:00Z")) && new Date(value + "T12:00:00Z").toISOString().startsWith(value);
interface BillingInput { plan?: unknown; planPrice?: unknown; paymentUrl?: unknown; paidUntil?: unknown }
const PLAN_ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
const INVALID_PLAN = { error: "invalid_plan", message: "Plano inválido. Escolha um dos planos da tela Planos." };
/** The plan sent must exist; an inactive one only stays on a company that already has it. */
async function planAllowed(store: PostgresStore, plan: string | null | undefined, current: string | null): Promise<boolean> {
  if (!plan || plan === current) return true;
  return (await store.getPlan(plan))?.active === true;
}
/** Reads the billing fields sent: undefined keeps the stored value, null or "" clears it. */
function billingFields(body: BillingInput | undefined): { error: string; message: string } | { plan?: string | null; planPrice?: number | null; paymentUrl?: string | null; paidUntil?: string | null } {
  const out: { plan?: string | null; planPrice?: number | null; paymentUrl?: string | null; paidUntil?: string | null } = {};
  const b = body ?? {};
  if (b.plan !== undefined) {
    if (isBlank(b.plan)) out.plan = null;
    else if (typeof b.plan === "string" && PLAN_ID_RE.test(b.plan)) out.plan = b.plan;
    else return INVALID_PLAN;
  }
  if (b.planPrice !== undefined) {
    if (b.planPrice === null || b.planPrice === "") out.planPrice = null;
    else if (validPrice(b.planPrice)) out.planPrice = Math.round((b.planPrice as number) * 100) / 100;
    else return { error: "invalid_plan_price", message: "Informe a mensalidade em reais (ex.: 297)." };
  }
  if (b.paymentUrl !== undefined) {
    if (isBlank(b.paymentUrl)) out.paymentUrl = null;
    else if (typeof b.paymentUrl === "string" && b.paymentUrl.length <= 500 && /^https:\/\/[^\s<>"']+$/.test(b.paymentUrl.trim())) out.paymentUrl = b.paymentUrl.trim();
    else return { error: "invalid_payment_url", message: "O link de pagamento precisa começar com https:// (ex.: o link do Mercado Pago)." };
  }
  if (b.paidUntil !== undefined) {
    if (isBlank(b.paidUntil)) out.paidUntil = null;
    else if (typeof b.paidUntil === "string" && validDate(b.paidUntil)) out.paidUntil = b.paidUntil;
    else return { error: "invalid_due_date", message: "Data de vencimento inválida." };
  }
  return out;
}

app.post<{ Body: { name?: unknown; id?: unknown; ownerEmail?: unknown } & BillingInput }>("/api/v1/admin/tenants", async (request, reply) => {
  const principal = await platformAdmin(request, reply);
  const billing = billingFields(request.body);
  if ("error" in billing) return reply.code(400).send(billing);
  if (!await planAllowed((await getServices()).store, billing.plan, null)) return reply.code(400).send(INVALID_PLAN);
  const name = personName(request.body?.name);
  if (name.length < 2 || name.length > 80) return reply.code(400).send({ error: "invalid_name", message: "Informe o nome da empresa (2 a 80 caracteres)." });
  const id = isBlank(request.body?.id) ? slugOf(name) : tenantFrom(request.body?.id);
  if (!id || !TENANT_RE.test(id)) return reply.code(400).send({ error: "invalid_tenant_id", message: "Use no endereço só letras, números e hífen (até 64)." });
  const ownerEmail = typeof request.body?.ownerEmail === "string" ? normalizeEmail(request.body.ownerEmail) : "";
  if (!EMAIL_RE.test(ownerEmail) || ownerEmail.length > 254) return reply.code(400).send({ error: "invalid_email", message: "Informe o e-mail do dono da empresa." });
  const { store, auth } = await getServices();
  // A company left without an owner by a failed attempt can be completed by sending the same data again.
  if (await store.tenantExists(id) && await store.countOwners(id) > 0) return reply.code(409).send({ error: "tenant_exists", message: "Já existe uma empresa com este endereço. Escolha outro." });
  const admin = adminOf(auth);
  await limit(store, "tenant-add:" + principal.user.id, 20, 3600, "Muitas empresas criadas em pouco tempo. Aguarde alguns minutos e tente novamente.");
  await store.ensureTenant(id, name);
  if ((await store.getBoxes(id, MAIN_UNIT)).length === 0) await store.saveBoxes(id, MAIN_UNIT, DEMO_BOXES);
  const password = temporaryPassword();
  const created = await admin.createUser(ownerEmail, password);
  const userId = created?.id ?? await admin.findUserId(ownerEmail);
  await store.addMember(id, ownerEmail, "owner", userId);
  if (Object.keys(billing).length > 0) {
    await store.setBilling(id, { plan: billing.plan ?? null, planPrice: billing.planPrice ?? null, paymentUrl: billing.paymentUrl ?? null, paidUntil: billing.paidUntil ?? null });
  }
  request.log.info({ tenantId: id, account: created ? "created" : "existing" }, "tenant created");
  return reply.code(201).send({
    tenant: { id, name, customerPath: customerPath(id), billing: await store.getBilling(id) },
    owner: { email: ownerEmail, account: created ? "created" : "existing", ...(created ? { temporaryPassword: password } : {}) },
  });
});

// Subscription of a company (manual for now: the payment link is a recurring Mercado Pago plan, and the
// platform admin records each payment; the day after the due date, unpaid, the company is blocked).
app.patch<{ Params: { id: string }; Body: BillingInput & LimitsInput }>("/api/v1/admin/tenants/:id", async (request, reply) => {
  await platformAdmin(request, reply);
  const fields = billingFields(request.body);
  if ("error" in fields) return reply.code(400).send(fields);
  const limits = limitFields(request.body);
  if ("error" in limits) return reply.code(400).send(limits);
  const { store } = await getServices();
  const tenantId = tenantFrom(request.params.id);
  const current = tenantId ? await store.getBilling(tenantId) : undefined;
  if (!tenantId || !current) return reply.code(404).send({ error: "tenant_not_found", message: "Empresa não encontrada." });
  if (!await planAllowed(store, fields.plan, current.plan)) return reply.code(400).send(INVALID_PLAN);
  if (Object.keys(limits).length) {
    const stored = (await store.planStatus(tenantId))!.overrides;
    await store.setLimitOverrides(tenantId, { ...stored, ...limits });
  }
  await store.setBilling(tenantId, {
    plan: fields.plan !== undefined ? fields.plan : current.plan,
    planPrice: fields.planPrice !== undefined ? fields.planPrice : current.planPrice,
    paymentUrl: fields.paymentUrl !== undefined ? fields.paymentUrl : current.paymentUrl,
    paidUntil: fields.paidUntil !== undefined ? fields.paidUntil : current.paidUntil,
  });
  request.log.info({ tenantId }, "tenant billing updated");
  return { id: tenantId, billing: await store.getBilling(tenantId), plan: await store.planStatus(tenantId) };
});

// ---------------------------------------------------------------------------
// Plans (Planos menu): what each plan costs and allows. A new price only suggests the price of new companies;
// each company keeps the price it closed (tenants.plan_price). A blank limit is unlimited.
interface LimitsInput { maxUnits?: unknown; maxMembers?: unknown; maxEstimates?: unknown }
const LIMIT_KEYS = ["maxUnits", "maxMembers", "maxEstimates"] as const;
const INVALID_LIMIT = { error: "invalid_limit", message: "Use números inteiros (de 0 a 100 000) nos limites, ou deixe em branco para ilimitado." };
const limitValue = (value: unknown): number | null | undefined =>
  value === null || value === "" ? null : Number.isInteger(value) && (value as number) >= 0 && (value as number) <= 100_000 ? value as number : undefined;
/** Limits sent: absent keeps, null or "" clears (unlimited, or the plan's for a company). */
function limitFields(body: LimitsInput | undefined): { error: string; message: string } | Partial<LimitOverrides> {
  const out: Partial<LimitOverrides> = {};
  for (const key of LIMIT_KEYS) {
    if (body?.[key] === undefined) continue;
    const value = limitValue(body[key]);
    if (value === undefined) return INVALID_LIMIT;
    out[key] = value;
  }
  return out;
}
type PlanBody = { name?: unknown; price?: unknown; blockEstimates?: unknown; active?: unknown } & LimitsInput;
function planFields(body: PlanBody | undefined, stored?: Plan): { error: string; message: string } | PlanInput {
  const name = body?.name === undefined && stored ? stored.name : personName(body?.name);
  if (name.length < 2 || name.length > 40) return { error: "invalid_plan_name", message: "Dê um nome ao plano (2 a 40 caracteres)." };
  let price = stored?.price ?? null;
  if (body?.price !== undefined) {
    if (body.price === null || body.price === "") price = null;
    else if (validPrice(body.price)) price = Math.round((body.price as number) * 100) / 100;
    else return { error: "invalid_plan_price", message: "Informe a mensalidade em reais (ex.: 297) ou deixe em branco." };
  }
  const limits = limitFields(body);
  if ("error" in limits) return limits;
  for (const key of ["blockEstimates", "active"] as const) {
    if (body?.[key] !== undefined && typeof body[key] !== "boolean") return { error: "invalid_plan", message: "Opção inválida no plano." };
  }
  return {
    name, price,
    maxUnits: limits.maxUnits !== undefined ? limits.maxUnits : stored?.maxUnits ?? null,
    maxMembers: limits.maxMembers !== undefined ? limits.maxMembers : stored?.maxMembers ?? null,
    maxEstimates: limits.maxEstimates !== undefined ? limits.maxEstimates : stored?.maxEstimates ?? null,
    blockEstimates: typeof body?.blockEstimates === "boolean" ? body.blockEstimates : stored?.blockEstimates ?? false,
    active: typeof body?.active === "boolean" ? body.active : stored?.active ?? true,
  };
}
const plansBody = async (store: PostgresStore) => {
  const [plans, companies] = await Promise.all([store.listPlans(), store.planCompanies()]);
  return { plans: plans.map((plan) => ({ ...plan, companies: companies.get(plan.id) ?? 0 })) };
};
app.get("/api/v1/admin/plans", async (request, reply) => {
  await platformAdmin(request, reply);
  return plansBody((await getServices()).store);
});
app.post<{ Body: PlanBody & { id?: unknown } }>("/api/v1/admin/plans", async (request, reply) => {
  await platformAdmin(request, reply);
  const fields = planFields(request.body);
  if ("error" in fields) return reply.code(400).send(fields);
  const id = isBlank(request.body?.id) ? slugOf(fields.name) : typeof request.body?.id === "string" ? request.body.id.trim().toLowerCase() : "";
  if (!PLAN_ID_RE.test(id)) return reply.code(400).send({ error: "invalid_plan_id", message: "Use no código do plano só letras minúsculas, números e hífen." });
  const { store } = await getServices();
  if (!await store.createPlan(id, fields)) return reply.code(409).send({ error: "plan_exists", message: "Já existe um plano com este código. Escolha outro nome." });
  return reply.code(201).send(await plansBody(store));
});
app.patch<{ Params: { id: string }; Body: PlanBody }>("/api/v1/admin/plans/:id", async (request, reply) => {
  await platformAdmin(request, reply);
  const { store } = await getServices();
  const stored = PLAN_ID_RE.test(request.params.id) ? await store.getPlan(request.params.id) : undefined;
  if (!stored) return reply.code(404).send({ error: "plan_not_found", message: "Plano não encontrado." });
  const fields = planFields(request.body, stored);
  if ("error" in fields) return reply.code(400).send(fields);
  await store.updatePlan(stored.id, fields);
  return plansBody(store);
});

// ---------------------------------------------------------------------------
// Comparar IA (Boxly menu): the same photos analysed by OpenAI and by Claude, side by side, to choose the provider.
// Nothing is stored as an estimate and plans are not counted; the photos are the admin's uploads (24 h).
const COMPARE_PROVIDERS = ["openai", "anthropic"] as const;
type CompareProvider = (typeof COMPARE_PROVIDERS)[number] | "demo";
const MODEL_RE = /^[a-z0-9][a-z0-9.\-]{2,59}$/;
const COMPARE_MODELS: Record<(typeof COMPARE_PROVIDERS)[number], string[]> = {
  openai: ["gpt-5.4-mini"],
  anthropic: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"],
};
function compareKey(provider: CompareProvider): string | undefined {
  if (provider === "openai") return readEnv(ENV.openaiKey);
  if (provider === "anthropic") return readEnv(ENV.anthropicKey);
  return undefined;
}
function compareDefaultModel(provider: CompareProvider): string {
  if (provider === "openai") return readEnv(ENV.openaiModel) ?? "gpt-5.4-mini";
  if (provider === "anthropic") return readEnv(ENV.anthropicModel) ?? DEFAULT_ANTHROPIC_VISION_MODEL;
  return "fixture-v1";
}
/** The demo fixture is offered only while the site itself runs on it (local development and tests). */
const compareProviders = (): CompareProvider[] => visionMode() === "demo" ? [...COMPARE_PROVIDERS, "demo"] : [...COMPARE_PROVIDERS];

app.get("/api/v1/admin/vision-compare", async (request, reply) => {
  await platformAdmin(request, reply);
  return {
    active: { provider: visionMode(), model: visionMode() === "demo" ? "fixture-v1" : compareDefaultModel(visionMode() as CompareProvider) },
    providers: compareProviders().map((id) => {
      const defaultModel = compareDefaultModel(id);
      const models = id === "demo" ? [defaultModel] : [...new Set([defaultModel, ...COMPARE_MODELS[id]])];
      return {
        id, configured: id === "demo" || Boolean(compareKey(id)), defaultModel,
        models: models.map((model) => ({ id: model, price: visionPrice(model) ?? null })),
      };
    }),
  };
});

app.post<{ Body: { provider?: unknown; model?: unknown; photos?: unknown; unitId?: unknown } }>("/api/v1/admin/vision-compare", async (request, reply) => {
  const principal = await platformAdmin(request, reply);
  const body = request.body ?? {};
  const provider = compareProviders().find((id) => id === body.provider);
  if (!provider) return reply.code(400).send({ error: "invalid_provider", message: "Escolha OpenAI ou Claude." });
  const model = isBlank(body.model) ? compareDefaultModel(provider) : body.model;
  if (typeof model !== "string" || !MODEL_RE.test(model)) return reply.code(400).send({ error: "invalid_model", message: "Nome de modelo inválido." });
  const photos = body.photos as { assetId?: unknown; sha256?: unknown }[] | undefined;
  if (!Array.isArray(photos) || photos.length < 1 || photos.length > 8 ||
    photos.some((photo) => typeof photo?.assetId !== "string" || typeof photo?.sha256 !== "string")) {
    return reply.code(400).send({ error: "invalid_photos", message: "Envie de uma a oito fotos." });
  }
  const key = compareKey(provider);
  if (provider !== "demo" && !key) {
    return reply.code(409).send({
      error: provider + "_key_missing",
      message: provider === "openai"
        ? "Cadastre OPENAI_API_KEY na Vercel (serviço da API) para testar a OpenAI."
        : "Cadastre ANTHROPIC_API_KEY na Vercel (serviço da API) para testar o Claude.",
    });
  }
  const services = await getServices();
  const { store } = services;
  await limit(store, "compare:" + actorKey(principal), 120, 3600, "Limite de comparações atingido. Aguarde e tente novamente.");
  const tenantId = principal.tenantId;
  const assets = await Promise.all(photos.map((photo) => store.getAsset(tenantId, photo.assetId as string)));
  if (assets.some((asset, index) => !asset || asset.sha256 !== photos[index]!.sha256)) {
    return reply.code(400).send({ error: "invalid_photo_reference", message: "Uma ou mais fotos expiraram. Envie as fotos de novo." });
  }
  const unit = await operatorUnit(store, principal, body.unitId);
  const vision = services.makeVision(provider, model, key);
  const startedAt = Date.now();
  let analysis: VisionAnalysis;
  try {
    const assetsSent: PhotoAsset[] = photos.map((photo) => ({ assetId: photo.assetId as string, sha256: photo.sha256 as string, view: "unknown" }));
    analysis = await vision.analyze({ tenantId, photos: assetsSent });
  } catch (error) {
    const code = error instanceof Error ? error.message.slice(0, 80) : "unknown";
    request.log.warn({ err: error, provider, model }, "vision compare failed");
    return reply.code(502).send({
      error: "analysis_failed", provider, model, durationMs: Date.now() - startedAt, detail: code,
      message: compareFailure(code),
    });
  }
  const durationMs = Date.now() - startedAt;
  const boxes = await store.getBoxes(tenantId, unit.id);
  const result = recommendBox("compare-" + randomUUID(), analysis, boxes);
  const inputTokens = analysis.usage?.inputTokens;
  const outputTokens = analysis.usage?.outputTokens;
  return {
    provider, model: analysis.model, requestedModel: model, promptVersion: analysis.promptVersion, durationMs,
    inputTokens: inputTokens ?? null, outputTokens: outputTokens ?? null,
    costUsd: visionCostUsd(analysis.model, inputTokens, outputTokens) ?? visionCostUsd(model, inputTokens, outputTokens),
    confidence: analysis.confidence, warnings: analysis.warnings, items: analysis.items,
    totalVolumeM3: result.totalVolumeM3, floorAreaM2: result.estimatedFloorAreaM2,
    unit: { id: unit.id, name: unit.name },
    box: result.recommendation ? { id: result.recommendation.box.id, label: result.recommendation.box.label, areaM2: boxFloorAreaM2(result.recommendation.box) } : null,
    status: result.status,
  };
});

/**
 * The AI that analyses a company's photos: the one chosen in Empresas → IA, or the site's VISION_PROVIDER.
 * A choice whose key was removed from the server falls back to the default instead of failing the customer.
 */
export async function visionFor(services: Services, tenantId: string): Promise<VisionAnalysisProvider> {
  const chosen = await services.store.getVision(tenantId);
  const provider = compareProviders().find((id) => id === chosen?.provider);
  if (!provider) return services.vision;
  const key = compareKey(provider);
  if (provider !== "demo" && !key) {
    app.log.warn({ tenantId, provider }, "company AI has no key on the server; using the default");
    return services.vision;
  }
  return services.makeVision(provider, chosen?.model ?? compareDefaultModel(provider), key);
}

// Empresas → IA: which AI and model analyse each company's photos (null: the site's default).
app.put<{ Params: { id: string }; Body: { provider?: unknown; model?: unknown } }>("/api/v1/admin/tenants/:id/vision", async (request, reply) => {
  await platformAdmin(request, reply);
  const { store } = await getServices();
  const tenantId = tenantFrom(request.params.id);
  if (!tenantId || !await store.getVision(tenantId)) return reply.code(404).send({ error: "tenant_not_found", message: "Empresa não encontrada." });
  const body = request.body ?? {};
  if (isBlank(body.provider)) {
    await store.setVision(tenantId, { provider: null, model: null });
    request.log.info({ tenantId }, "company AI set to the default");
    return { id: tenantId, vision: { provider: null, model: null } };
  }
  const provider = compareProviders().find((id) => id === body.provider);
  if (!provider) return reply.code(400).send({ error: "invalid_provider", message: "Escolha OpenAI, Claude ou o padrão do sistema." });
  const model = isBlank(body.model) ? null : body.model;
  if (model !== null && (typeof model !== "string" || !MODEL_RE.test(model))) return reply.code(400).send({ error: "invalid_model", message: "Nome de modelo inválido." });
  if (provider !== "demo" && !compareKey(provider)) {
    return reply.code(409).send({
      error: provider + "_key_missing",
      message: "Cadastre " + (provider === "openai" ? "OPENAI_API_KEY" : "ANTHROPIC_API_KEY") + " na Vercel antes de usar esta IA. Sem a chave, os clientes desta empresa ficariam sem análise.",
    });
  }
  await store.setVision(tenantId, { provider, model });
  request.log.info({ tenantId, provider, model }, "company AI changed");
  return { id: tenantId, vision: { provider, model } };
});

/** A readable reason for a failed comparison run. */
function compareFailure(code: string): string {
  if (code === "vision_provider_timeout") return "O provedor demorou demais para responder. Tente com menos fotos ou de novo em instantes.";
  if (code === "vision_provider_http_401" || code === "vision_provider_http_403") return "A chave do provedor foi recusada. Confira a chave cadastrada na Vercel.";
  if (code === "vision_provider_http_404" || code === "vision_provider_http_400") return "O provedor recusou o pedido. Confira o nome do modelo.";
  if (code === "vision_provider_http_429") return "O provedor limitou o uso (créditos ou limite por minuto). Confira o painel do provedor.";
  if (code === "vision_provider_refusal") return "O modelo recusou analisar estas fotos.";
  return "Não foi possível analisar as fotos com este provedor (" + code + ").";
}

// The company's own plan and use (Operação → Seu plano; the warning in Visão geral).
app.get("/api/v1/plan", async (request, reply) => {
  const principal = await operator(request, reply);
  const { store } = await getServices();
  const status = await store.planStatus(principal.tenantId);
  if (!status) throw new HttpError(404, "tenant_not_found", "Operação não encontrada.");
  const { overrides: _overrides, plan, ...rest } = status;
  return { ...rest, plan: plan ? { id: plan.id, name: plan.name } : null };
});
/** 5511988887777 → (11) 98888-7777. */
const phoneBR = (digits: string) => {
  const local = digits.startsWith("55") && digits.length >= 12 ? digits.slice(2) : digits;
  return local.length >= 10 ? `(${local.slice(0, 2)}) ${local.slice(2, -4)}-${local.slice(-4)}` : digits;
};
const brDate = (iso: string) => iso.slice(8, 10) + "/" + iso.slice(5, 7) + "/" + iso.slice(0, 4);
const planName = (status: PlanStatus) => status.plan ? "plano " + status.plan.name : "plano";
/** Units and team: a company at its plan's limit adds no more (what it already has stays). */
async function checkPlanLimit(store: PostgresStore, tenantId: string, kind: "units" | "members"): Promise<void> {
  const status = await store.planStatus(tenantId);
  const limit = status?.limits[kind];
  if (!status || limit === null || limit === undefined || status.usage[kind] < limit) return;
  const what = kind === "units" ? (limit === 1 ? "1 unidade" : limit + " unidades") : (limit === 1 ? "1 pessoa na equipe" : limit + " pessoas na equipe");
  throw new HttpError(403, kind === "units" ? "plan_limit_units" : "plan_limit_members", `O seu ${planName(status)} permite ${what}. Para ampliar, fale com a Boxly.`);
}

app.post<{ Params: { id: string }; Body: { months?: unknown } }>("/api/v1/admin/tenants/:id/payments", async (request, reply) => {
  await platformAdmin(request, reply);
  const months = request.body?.months ?? 1;
  if (!Number.isInteger(months) || (months as number) < 1 || (months as number) > 24) {
    return reply.code(400).send({ error: "invalid_months", message: "Informe quantos meses foram pagos (1 a 24)." });
  }
  const { store } = await getServices();
  const tenantId = tenantFrom(request.params.id);
  if (!tenantId || !await store.getBilling(tenantId)) return reply.code(404).send({ error: "tenant_not_found", message: "Empresa não encontrada." });
  await store.recordPayment(tenantId, months as number);
  request.log.info({ tenantId, months }, "tenant payment recorded");
  return { id: tenantId, billing: await store.getBilling(tenantId) };
});

// Privacy policy page (/privacidade/ or /privacidade/?empresa=<operação>): only data meant to be public.
app.get<{ Querystring: { empresa?: string } }>("/api/public/v1/privacy", async (request, reply) => {
  const requested = request.query?.empresa;
  const tenantId = !requested ? DEMO_TENANT : tenantFrom(requested);
  if (!tenantId) return reply.code(400).send({ error: "invalid_tenant", message: "Operação inválida." });
  const { store } = await getServices();
  const tenant = await store.getTenant(tenantId);
  if (!tenant) return reply.code(404).send({ error: "tenant_not_found", message: "Operação não encontrada." });
  // No cache: an owner who saves in Operação must see the change when opening the policy right after.
  reply.header("cache-control", "no-cache");
  return { name: tenant.name, legalName: tenant.legalName, cnpj: tenant.cnpj, privacyEmail: tenant.privacyEmail, whatsapp: tenant.whatsapp };
});

// History and audit (operators)
app.get<{ Querystring: { unitId?: string } }>("/api/v1/estimates", async (request, reply) => {
  const principal = await operator(request, reply);
  const unitId = listUnitFilter(principal, request.query?.unitId);
  const { store } = await getServices();
  return store.listEstimates(principal.tenantId, unitId);
});
// Photos of an estimate for the team, while they are kept (24 hours, or 30 days once a quote is requested).
app.get<{ Params: { id: string } }>("/api/v1/estimates/:id/photos", async (request, reply) => {
  const principal = await operator(request, reply);
  const { store } = await getServices();
  const estimate = await findEstimate(store, principal, request.params.id);
  const photoIds = (await store.getAssets(principal.tenantId, estimate.photoAssetIds)).map((asset) => asset.assetId);
  return { photoIds, photoCount: estimate.photoAssetIds.length };
});
app.get<{ Params: { id: string; assetId: string } }>("/api/v1/estimates/:id/photos/:assetId", async (request, reply) => {
  const principal = await operator(request, reply);
  const { store, images } = await getServices();
  const estimate = await findEstimate(store, principal, request.params.id);
  const asset = estimate.photoAssetIds.includes(request.params.assetId) ? await store.getAsset(principal.tenantId, request.params.assetId) : undefined;
  if (!asset) return reply.code(404).send({ error: "photo_not_found", message: "Foto não encontrada ou já excluída pelo prazo de guarda." });
  const image = await images.read(asset);
  return reply.header("cache-control", "private, max-age=300").header("x-content-type-options", "nosniff").type(image.mimeType).send(image.bytes);
});
app.get<{ Params: { id: string } }>("/api/v1/estimates/:id/audit", async (request, reply) => {
  const principal = await operator(request, reply);
  const { store } = await getServices();
  await findEstimate(store, principal, request.params.id);
  return store.listByEstimate(request.params.id, principal.tenantId);
});
