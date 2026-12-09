import { createHash, randomBytes, randomInt, timingSafeEqual } from "node:crypto";
import { StartupError } from "./config.js";

export interface AuthUser {
  id: string; email: string;
  /** Signed in with a temporary password created by an owner; must choose a new one before using the portal. */
  mustChangePassword?: boolean;
}
export interface AuthSession { accessToken: string; refreshToken: string; expiresIn: number; user: AuthUser }

/** Raised for a request the API refuses; the message is shown to the person using the portal. */
export class HttpError extends Error {
  constructor(readonly statusCode: number, readonly code: string, message: string, readonly headers: Record<string, string> = {}) {
    super(message);
    this.name = "HttpError";
  }
}

/** Login, token check and refresh. The portal never talks to the identity provider directly. */
export interface AuthProvider {
  readonly kind: "supabase" | "local";
  /** Undefined when the e-mail or password is wrong. */
  signIn(email: string, password: string): Promise<AuthSession | undefined>;
  /** Undefined when the token is invalid or expired. */
  getUser(accessToken: string): Promise<AuthUser | undefined>;
  refresh(refreshToken: string): Promise<AuthSession | undefined>;
  signOut(accessToken: string): Promise<void>;
  /** Account administration (needs the server's secret key); undefined when it is not configured. */
  readonly admin: AuthAdmin | undefined;
}

/** Accounts created and maintained by the API for the team (owners use the portal's Equipe menu). */
export interface AuthAdmin {
  /** Creates a confirmed account with a temporary password. Undefined when the e-mail already has an account. */
  createUser(email: string, temporaryPassword: string): Promise<{ id: string } | undefined>;
  /** Sets a password; temporary=true makes the person choose a new one at the next login. */
  setPassword(userId: string, password: string, temporary: boolean): Promise<void>;
  findUserId(email: string): Promise<string | undefined>;
}

/** Temporary password such as "Kp7m-Qx3t-Rw9z": upper and lower case, digits and a symbol, no look-alike characters. */
export function temporaryPassword(): string {
  const alphabet = "abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  for (;;) {
    const groups = [0, 1, 2].map(() => Array.from({ length: 4 }, () => alphabet[randomInt(alphabet.length)]).join(""));
    const value = groups.join("-");
    if (/[a-z]/.test(value) && /[A-Z]/.test(value) && /[0-9]/.test(value)) return value;
  }
}
export const MIN_PASSWORD_LENGTH = 8;

export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");
export const normalizeEmail = (value: string) => value.trim().toLowerCase();
export const EMAIL_RE = /^[^\s@]{1,64}@[^\s@]{1,190}\.[^\s@]{2,}$/;

// ---------------------------------------------------------------------------
// Cookies (HttpOnly, readable only by the API under /api)
export const COOKIE = { access: "boxly_at", refresh: "boxly_rt", customer: "boxly_cs" } as const;

export function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  for (const part of (header ?? "").split(";")) {
    const index = part.indexOf("=");
    if (index < 1) continue;
    const name = part.slice(0, index).trim();
    if (!name || name in cookies) continue;
    try { cookies[name] = decodeURIComponent(part.slice(index + 1).trim()); } catch { /* ignore malformed values */ }
  }
  return cookies;
}

export function serializeCookie(name: string, value: string, options: { maxAge: number; secure: boolean }): string {
  return [
    `${name}=${encodeURIComponent(value)}`, "Path=/api", `Max-Age=${Math.max(0, Math.floor(options.maxAge))}`,
    "HttpOnly", "SameSite=Lax", ...(options.secure ? ["Secure"] : []),
  ].join("; ");
}

/** Seconds until a JWT expires (negative when expired); undefined when the token is not a readable JWT. */
export function jwtSecondsLeft(token: string, now = Date.now()): number | undefined {
  const payload = token.split(".")[1];
  if (!payload) return undefined;
  try {
    const exp = (JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { exp?: unknown }).exp;
    return typeof exp === "number" ? exp - now / 1000 : undefined;
  } catch { return undefined; }
}

// ---------------------------------------------------------------------------
// Supabase Auth (GoTrue REST API), called only from the server.
/** app_metadata flag (only the server key can set it) for accounts holding a temporary password. */
const TEMPORARY_FLAG = "boxly_temporary_password";

class SupabaseAuthAdmin implements AuthAdmin {
  private readonly headers: Record<string, string>;
  constructor(private readonly authUrl: string, adminKey: string, private readonly onPasswordChange: (userId: string) => void) {
    // New secret keys (sb_secret_...) go only in `apikey`; legacy service_role JWTs also in Authorization.
    this.headers = adminKey.startsWith("sb_") ? { apikey: adminKey } : { apikey: adminKey, authorization: `Bearer ${adminKey}` };
  }
  private async call(path: string, method: string, body?: unknown): Promise<{ status: number; data: Record<string, unknown> }> {
    let response: Response;
    try {
      response = await fetch(this.authUrl + path, {
        method,
        headers: { ...this.headers, ...(body === undefined ? {} : { "content-type": "application/json" }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(8_000),
      });
    } catch {
      throw new StartupError("auth_unreachable", "Não foi possível acessar o Supabase Auth. Confira SUPABASE_URL.");
    }
    const data = await response.json().catch(() => ({})) as Record<string, unknown>;
    if (response.status === 401 || response.status === 403) {
      throw new StartupError("auth_admin_rejected", "O Supabase Auth recusou a chave de administrador. Use a Secret key (sb_secret_...) ou a service_role em SUPABASE_SECRET_KEY.");
    }
    return { status: response.status, data };
  }
  private refused(status: number, data: Record<string, unknown>): never {
    const reason = `${data.error_code ?? ""} ${data.msg ?? ""} ${data.message ?? ""}`.toLowerCase();
    if (reason.includes("weak_password") || reason.includes("password")) {
      throw new HttpError(400, "weak_password", "O Supabase recusou a senha. Use pelo menos 8 caracteres, com letras maiúsculas, minúsculas e números.");
    }
    throw new StartupError("auth_admin_failed", `O Supabase Auth não concluiu a operação (HTTP ${status}).`);
  }

  async createUser(email: string, temporary: string): Promise<{ id: string } | undefined> {
    const { status, data } = await this.call("/admin/users", "POST", {
      email, password: temporary, email_confirm: true, app_metadata: { [TEMPORARY_FLAG]: true },
    });
    if ((status === 200 || status === 201) && typeof data.id === "string") return { id: data.id };
    const reason = `${data.error_code ?? ""} ${data.msg ?? ""} ${data.message ?? ""}`.toLowerCase();
    if (reason.includes("email_exists") || reason.includes("already")) return undefined;
    this.refused(status, data);
  }

  async setPassword(userId: string, password: string, temporary: boolean): Promise<void> {
    const { status, data } = await this.call(`/admin/users/${encodeURIComponent(userId)}`, "PUT", {
      password, app_metadata: { [TEMPORARY_FLAG]: temporary },
    });
    if (status === 404) throw new HttpError(404, "account_not_found", "Conta não encontrada no Supabase Auth.");
    if (status !== 200) this.refused(status, data);
    this.onPasswordChange(userId);
  }

  async findUserId(email: string): Promise<string | undefined> {
    const wanted = normalizeEmail(email);
    for (let page = 1; page <= 25; page++) {
      const { status, data } = await this.call(`/admin/users?page=${page}&per_page=200`, "GET");
      if (status !== 200) this.refused(status, data);
      const users = (data.users ?? []) as Array<{ id?: unknown; email?: unknown }>;
      const found = users.find((u) => typeof u.email === "string" && normalizeEmail(u.email) === wanted);
      if (found && typeof found.id === "string") return found.id;
      if (users.length < 200) return undefined;
    }
    return undefined;
  }
}
const USER_CACHE_MS = 60_000;
const USER_CACHE_MAX = 1_000;

export class SupabaseAuthProvider implements AuthProvider {
  readonly kind = "supabase";
  private readonly authUrl: string;
  private readonly userCache = new Map<string, { user: AuthUser; until: number }>();
  readonly admin: AuthAdmin | undefined;
  /** apiKey: publishable/anon or secret key for login calls; adminKey: secret (or service_role) key for account administration. */
  constructor(url: string, private readonly apiKey: string, adminKey?: string) {
    let origin: string;
    try { origin = new URL(url).origin; }
    catch { throw new StartupError("supabase_url_invalid", "SUPABASE_URL precisa ser a URL do projeto, por exemplo https://<project-ref>.supabase.co."); }
    this.authUrl = origin + "/auth/v1";
    this.admin = adminKey ? new SupabaseAuthAdmin(this.authUrl, adminKey, (userId) => this.forgetUser(userId)) : undefined;
  }
  /** Drops cached checks of a user's tokens, so a password change shows up at once. */
  private forgetUser(userId: string): void {
    for (const [key, entry] of this.userCache) if (entry.user.id === userId) this.userCache.delete(key);
  }

  private async call(path: string, init: { method: string; body?: unknown; token?: string }): Promise<{ status: number; data: Record<string, unknown> }> {
    let response: Response;
    try {
      response = await fetch(this.authUrl + path, {
        method: init.method,
        headers: {
          apikey: this.apiKey,
          ...(init.body === undefined ? {} : { "content-type": "application/json" }),
          ...(init.token ? { authorization: `Bearer ${init.token}` } : {}),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
        signal: AbortSignal.timeout(8_000),
      });
    } catch {
      throw new StartupError("auth_unreachable", "Não foi possível acessar o Supabase Auth. Confira SUPABASE_URL.");
    }
    const data = await response.json().catch(() => ({})) as Record<string, unknown>;
    return { status: response.status, data };
  }

  private toSession(data: Record<string, unknown>): AuthSession {
    const user = data.user as { id?: unknown; email?: unknown; app_metadata?: Record<string, unknown> } | undefined;
    if (typeof data.access_token !== "string" || typeof data.refresh_token !== "string" || typeof user?.id !== "string" || typeof user.email !== "string") {
      throw new StartupError("auth_unexpected_response", "O Supabase Auth respondeu de forma inesperada.");
    }
    const session = {
      accessToken: data.access_token, refreshToken: data.refresh_token,
      expiresIn: typeof data.expires_in === "number" ? data.expires_in : 3600,
      user: { id: user.id, email: normalizeEmail(user.email), mustChangePassword: user.app_metadata?.[TEMPORARY_FLAG] === true },
    };
    this.remember(session.accessToken, session.user);
    return session;
  }

  private rejected(status: number): never {
    if (status === 401 || status === 403) {
      throw new StartupError("auth_key_rejected", "O Supabase Auth recusou a chave da API. Confira SUPABASE_SECRET_KEY (ou SUPABASE_PUBLISHABLE_KEY).");
    }
    if (status === 429) throw new HttpError(429, "rate_limited", "Muitas tentativas de login. Aguarde alguns minutos e tente novamente.");
    throw new StartupError("auth_unavailable", `O Supabase Auth não respondeu como esperado (HTTP ${status}).`);
  }

  async signIn(email: string, password: string): Promise<AuthSession | undefined> {
    const { status, data } = await this.call("/token?grant_type=password", { method: "POST", body: { email, password } });
    if (status === 200) return this.toSession(data);
    if (status === 400 || status === 422) {
      const reason = `${data.error_code ?? ""} ${data.msg ?? ""} ${data.error_description ?? ""}`.toLowerCase();
      if (reason.includes("not_confirmed") || reason.includes("not confirmed")) {
        throw new HttpError(403, "email_not_confirmed", "Este e-mail ainda não foi confirmado no Supabase. Confirme o usuário em Authentication → Users.");
      }
      return undefined;
    }
    this.rejected(status);
  }

  async getUser(accessToken: string): Promise<AuthUser | undefined> {
    const key = sha256(accessToken);
    const cached = this.userCache.get(key);
    if (cached && cached.until > Date.now()) return cached.user;
    this.userCache.delete(key);
    const { status, data } = await this.call("/user", { method: "GET", token: accessToken });
    if (status === 200 && typeof data.id === "string" && typeof data.email === "string") {
      const metadata = data.app_metadata as Record<string, unknown> | undefined;
      const user = { id: data.id, email: normalizeEmail(data.email), mustChangePassword: metadata?.[TEMPORARY_FLAG] === true };
      this.remember(accessToken, user);
      return user;
    }
    if (status === 401 || status === 403) return undefined;
    this.rejected(status);
  }

  async refresh(refreshToken: string): Promise<AuthSession | undefined> {
    const { status, data } = await this.call("/token?grant_type=refresh_token", { method: "POST", body: { refresh_token: refreshToken } });
    if (status === 200) return this.toSession(data);
    if (status === 400 || status === 401 || status === 403 || status === 422) return undefined;
    this.rejected(status);
  }

  async signOut(accessToken: string): Promise<void> {
    this.userCache.delete(sha256(accessToken));
    // scope=local ends only this browser's session, not the user's other devices.
    await this.call("/logout?scope=local", { method: "POST", token: accessToken }).catch(() => undefined);
  }

  private remember(accessToken: string, user: AuthUser): void {
    const secondsLeft = jwtSecondsLeft(accessToken) ?? USER_CACHE_MS / 1000;
    const until = Date.now() + Math.min(USER_CACHE_MS, secondsLeft * 1000);
    if (until <= Date.now()) return;
    if (this.userCache.size >= USER_CACHE_MAX) this.userCache.delete(this.userCache.keys().next().value!);
    this.userCache.set(sha256(accessToken), { user, until });
  }
}

// ---------------------------------------------------------------------------
// Local development only (never on Vercel, never with Supabase configured): any e-mail logs in with
// LOCAL_AUTH_PASSWORD; access to an operation still depends on tenant_members (OWNER_EMAILS).
// Accounts created from the Equipe menu get their own password, kept in memory until the dev server restarts.
const LOCAL_ACCESS_SECONDS = 3600;
const LOCAL_REFRESH_SECONDS = 30 * 24 * 3600;

export class LocalAuthProvider implements AuthProvider {
  readonly kind = "local";
  private readonly tokens = new Map<string, { user: AuthUser; until: number; refresh: boolean; pair: string }>();
  private readonly accounts = new Map<string, { id: string; email: string; password: string; temporary: boolean }>();
  /** E-mails that already signed in with LOCAL_AUTH_PASSWORD: like an existing Supabase account, they keep their password. */
  private readonly known = new Set<string>();
  readonly admin: AuthAdmin;
  constructor(private readonly password: string | undefined) {
    const idFor = (email: string) => "local:" + sha256(normalizeEmail(email)).slice(0, 16);
    this.admin = {
      createUser: async (email, temporary) => {
        const key = normalizeEmail(email);
        if (this.accounts.has(key) || this.known.has(key)) return undefined;
        this.accounts.set(key, { id: idFor(key), email: key, password: temporary, temporary: true });
        return { id: idFor(key) };
      },
      setPassword: async (userId, newPassword, temporary) => {
        const email = [...this.accounts.values()].find((a) => a.id === userId)?.email
          ?? [...this.tokens.values()].find((t) => t.user.id === userId)?.user.email;
        if (!email) throw new HttpError(404, "account_not_found", "Conta não encontrada.");
        this.accounts.set(email, { id: userId, email, password: newPassword, temporary });
        for (const entry of this.tokens.values()) if (entry.user.id === userId) entry.user = { ...entry.user, mustChangePassword: temporary };
      },
      findUserId: async (email) => idFor(email),
    };
  }

  private issue(user: AuthUser): AuthSession {
    const accessToken = randomBytes(32).toString("base64url");
    const refreshToken = randomBytes(32).toString("base64url");
    this.tokens.set(sha256(accessToken), { user, until: Date.now() + LOCAL_ACCESS_SECONDS * 1000, refresh: false, pair: sha256(refreshToken) });
    this.tokens.set(sha256(refreshToken), { user, until: Date.now() + LOCAL_REFRESH_SECONDS * 1000, refresh: true, pair: sha256(accessToken) });
    return { accessToken, refreshToken, expiresIn: LOCAL_ACCESS_SECONDS, user };
  }
  private take(token: string, refresh: boolean): AuthUser | undefined {
    const entry = this.tokens.get(sha256(token));
    if (!entry || entry.refresh !== refresh || entry.until <= Date.now()) return undefined;
    return entry.user;
  }

  async signIn(email: string, password: string): Promise<AuthSession | undefined> {
    if (!this.password) {
      throw new HttpError(503, "local_auth_not_configured", "Login local desativado: defina LOCAL_AUTH_PASSWORD e OWNER_EMAILS em apps/api/.env.");
    }
    const key = normalizeEmail(email);
    const account = this.accounts.get(key);
    const given = Buffer.from(sha256(password));
    const expected = Buffer.from(sha256(account?.password ?? this.password));
    if (!timingSafeEqual(given, expected)) return undefined;
    if (!account) this.known.add(key);
    return this.issue({ id: account?.id ?? "local:" + sha256(key).slice(0, 16), email: key, mustChangePassword: account?.temporary ?? false });
  }
  async getUser(accessToken: string): Promise<AuthUser | undefined> { return this.take(accessToken, false); }
  async refresh(refreshToken: string): Promise<AuthSession | undefined> {
    const user = this.take(refreshToken, true);
    if (!user) return undefined;
    this.forget(sha256(refreshToken));
    return this.issue(user);
  }
  async signOut(accessToken: string): Promise<void> { this.forget(sha256(accessToken)); }
  private forget(hash: string): void {
    const entry = this.tokens.get(hash);
    this.tokens.delete(hash);
    if (entry) this.tokens.delete(entry.pair);
  }
}
