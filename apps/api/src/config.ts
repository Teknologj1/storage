import type { PoolConfig } from "pg";

export const isVercel = Boolean(process.env.VERCEL);

/** Accepted names for each setting, in priority order (Vercel's Supabase integration uses the later ones). */
export const ENV = {
  databaseUrl: ["DATABASE_URL", "POSTGRES_URL"],
  databaseCaCert: ["DATABASE_CA_CERT"],
  supabaseUrl: ["SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL"],
  supabaseKey: ["SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY"],
  // Optional: Supabase Auth calls prefer the public key; without it they use the server key.
  supabasePublicKey: ["SUPABASE_PUBLISHABLE_KEY", "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", "SUPABASE_ANON_KEY", "NEXT_PUBLIC_SUPABASE_ANON_KEY"],
  supabaseBucket: ["SUPABASE_STORAGE_BUCKET"],
  visionProvider: ["VISION_PROVIDER"],
  openaiKey: ["OPENAI_API_KEY"],
  openaiModel: ["OPENAI_VISION_MODEL"],
  anthropicKey: ["ANTHROPIC_API_KEY"],
  anthropicModel: ["ANTHROPIC_VISION_MODEL"],
  cronSecret: ["CRON_SECRET"],
  uploadDir: ["UPLOAD_DIR"],
  allowedOrigins: ["ALLOWED_ORIGINS"],
  ownerEmails: ["OWNER_EMAILS"],
  // Who manages the platform (creates companies). Defaults to OWNER_EMAILS.
  platformAdminEmails: ["PLATFORM_ADMIN_EMAILS"],
  localAuthPassword: ["LOCAL_AUTH_PASSWORD"],
  dailyEstimateLimit: ["DAILY_ESTIMATE_LIMIT"],
  resendKey: ["RESEND_API_KEY"],
  emailFrom: ["EMAIL_FROM"],
  publicAppUrl: ["PUBLIC_APP_URL"],
} as const;

export function readEnv(names: readonly string[]): string | undefined {
  for (const name of names) {
    const value = process.env[name]?.trim();
    if (value) return value;
  }
  return undefined;
}

/** Which settings are present, without revealing any value. */
export const VISION_PROVIDERS = ["demo", "openai", "anthropic"] as const;
export type VisionMode = (typeof VISION_PROVIDERS)[number] | "invalid";

/**
 * VISION_PROVIDER as one of the known names, or "invalid". The value itself is never shown by the API:
 * a key pasted into the wrong variable would otherwise be published by /api/readyz and /api/v1/meta.
 */
export function visionMode(): VisionMode {
  const value = (readEnv(ENV.visionProvider) ?? "demo").trim().toLowerCase();
  return (VISION_PROVIDERS as readonly string[]).includes(value) ? value as VisionMode : "invalid";
}

/** VISION_PROVIDER holds something that looks like an API key instead of a provider name. */
export function visionProviderLooksLikeKey(): boolean {
  const value = readEnv(ENV.visionProvider)?.trim() ?? "";
  return /^(sk|sb)[-_]/i.test(value) || value.length > 24;
}

/** What is configured, as true/false only: never a value, since some of them are secrets. */
export function configPresence(): Record<string, boolean | string> {
  return {
    database: Boolean(readEnv(ENV.databaseUrl)),
    supabaseUrl: Boolean(readEnv(ENV.supabaseUrl)),
    supabaseKey: Boolean(readEnv(ENV.supabaseKey)),
    cronSecret: Boolean(readEnv(ENV.cronSecret)),
    ownerEmails: Boolean(readEnv(ENV.ownerEmails)),
    visionProvider: visionMode(),
    openaiKey: Boolean(readEnv(ENV.openaiKey)),
    anthropicKey: Boolean(readEnv(ENV.anthropicKey)),
    resendKey: Boolean(readEnv(ENV.resendKey)),
    emailFrom: Boolean(readEnv(ENV.emailFrom)),
  };
}

/** E-mails that own the default operation (OWNER_EMAILS, separated by commas). */
export function ownerEmails(): string[] {
  return emailList(readEnv(ENV.ownerEmails));
}

/** E-mails that manage the platform (Empresas menu): PLATFORM_ADMIN_EMAILS, or OWNER_EMAILS when it is not set. */
export function platformAdminEmails(): string[] {
  const configured = readEnv(ENV.platformAdminEmails);
  return configured ? emailList(configured) : ownerEmails();
}

function emailList(value: string | undefined): string[] {
  // Tolerates quotes or <angle brackets> pasted together with the value.
  return [...new Set((value ?? "").split(/[,;\s]+/)
    .map((email) => email.replace(/^["'<]+|["'>]+$/g, "").trim().toLowerCase())
    .filter((email) => /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)))];
}

/** A configuration or dependency problem that keeps the API from serving data. Messages are safe to show to the operator. */
export class StartupError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = "StartupError";
  }
}

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
// libpq/integration parameters that node-postgres either misreads or does not need.
// In particular `sslmode=require` would make node-postgres verify the certificate against the
// public CA list, which the Supabase pooler certificate does not chain to.
const DRIVER_ONLY_PARAMS = ["sslmode", "sslrootcert", "sslcert", "sslkey", "sslnegotiation", "uselibpqcompat", "supa", "pgbouncer", "connection_limit", "pool_timeout"];

export function postgresPoolConfig(connectionString: string, caCert = readEnv(ENV.databaseCaCert)): PoolConfig {
  let url: URL;
  try {
    url = new URL(connectionString);
  } catch {
    throw new StartupError("database_url_invalid", "DATABASE_URL (ou POSTGRES_URL) não é uma URL PostgreSQL válida. Verifique se a senha tem caracteres especiais sem codificação.");
  }
  if (url.protocol !== "postgres:" && url.protocol !== "postgresql:") {
    throw new StartupError("database_url_invalid", "DATABASE_URL (ou POSTGRES_URL) precisa começar com postgresql://.");
  }
  const sslmode = url.searchParams.get("sslmode")?.toLowerCase();
  for (const param of DRIVER_ONLY_PARAMS) url.searchParams.delete(param);
  const local = LOCAL_HOSTS.has(url.hostname);
  const ssl: PoolConfig["ssl"] = sslmode === "disable" || (local && !sslmode)
    ? false
    : caCert
      // Full verification when the Supabase CA certificate is provided (Database settings → SSL configuration).
      ? { ca: caCert.replace(/\\n/g, "\n"), rejectUnauthorized: true }
      // Encrypted connection without CA verification (Supabase's default recommendation for node-postgres).
      : { rejectUnauthorized: false };
  return { connectionString: url.toString(), ssl };
}

/** Translates driver/network errors into codes and operator-facing messages without leaking secrets. */
export function describeDatabaseError(error: unknown): StartupError {
  if (error instanceof StartupError) return error;
  const err = error as { code?: string; message?: string };
  const code = err?.code ?? "";
  const message = err?.message ?? "";
  if (code === "28P01" || code === "28000") return new StartupError("database_auth_failed", "O banco recusou usuário ou senha. Copie novamente a connection string do Supabase (Transaction pooler) e confira a senha do banco.");
  if (/tenant or user not found/i.test(message)) return new StartupError("database_user_not_found", "O pooler do Supabase não reconheceu o usuário. Na string do Transaction pooler o usuário tem o formato postgres.<project-ref>.");
  if (code === "3D000") return new StartupError("database_not_found", "O banco informado na connection string não existe.");
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return new StartupError("database_host_not_found", "O host do banco não foi encontrado. Confira o endereço na connection string.");
  if (code === "ECONNREFUSED" || code === "ETIMEDOUT" || code === "ECONNRESET" || /timeout/i.test(message)) return new StartupError("database_unreachable", "Não foi possível conectar ao banco a tempo. Use o Transaction pooler do Supabase (porta 6543) e confira se o projeto não está pausado.");
  if (/certificate|self[- ]signed|SSL|TLS/i.test(code + " " + message)) return new StartupError("database_tls_failed", "Falha na conexão TLS com o banco. Se definiu DATABASE_CA_CERT, confira o certificado; caso contrário remova a variável.");
  if (code === "42501") return new StartupError("database_permission_denied", "O usuário do banco não tem permissão para criar ou alterar as tabelas da aplicação.");
  return new StartupError("database_error", "Falha ao preparar o banco" + (code ? ` (código ${code})` : "") + ". Consulte os logs da API.");
}
