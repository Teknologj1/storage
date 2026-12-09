// Runs against a real PostgreSQL database: TEST_DATABASE_URL=postgres://.../boxly_test pnpm test
// The database is wiped first, so its name must contain "test". Without the variable, these tests are skipped.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import pg from "pg";

const databaseUrl = process.env.TEST_DATABASE_URL;
const skip = databaseUrl ? false : "defina TEST_DATABASE_URL para rodar os testes com PostgreSQL";
const PASSWORD = "senha-de-teste";
const OWNER = "dona@boxly.test";
const OTHER = "outro@boxly.test";

type App = typeof import("../src/server.js")["app"];
type Inject = Awaited<ReturnType<App["inject"]>>;
let app: App;
let closeServices: () => Promise<void>;
let uploadDir = "";
let db: pg.Client;

// Two 1×1 PNGs with different colors.
const PNG_A = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
const PNG_B = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==", "base64");

before(async () => {
  if (!databaseUrl) return;
  if (!new URL(databaseUrl).pathname.includes("test")) throw new Error("TEST_DATABASE_URL precisa apontar para um banco de teste (nome com 'test').");
  db = new pg.Client({ connectionString: databaseUrl });
  await db.connect();
  await db.query("DROP SCHEMA public CASCADE; CREATE SCHEMA public;");
  uploadDir = await mkdtemp(join(tmpdir(), "boxly-uploads-"));
  for (const name of ["VERCEL", "SUPABASE_URL", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY", "DAILY_ESTIMATE_LIMIT", "POSTGRES_URL"]) delete process.env[name];
  Object.assign(process.env, {
    DATABASE_URL: databaseUrl, OWNER_EMAILS: OWNER, LOCAL_AUTH_PASSWORD: PASSWORD,
    UPLOAD_DIR: uploadDir, VISION_PROVIDER: "demo", CRON_SECRET: "segredo-do-cron",
  });
  ({ app, closeServices } = await import("../src/server.js"));
  // Prepares the schema, the demo operation and its owner.
  assert.equal((await app.inject({ method: "GET", url: "/api/readyz" })).statusCode, 200);
  await db.query("INSERT INTO tenants(id, name) VALUES ('outra', 'Outra operação')");
  await db.query("INSERT INTO tenant_members(tenant_id, email, role) VALUES ('outra', $1, 'owner')", [OTHER]);
});

after(async () => {
  if (!databaseUrl) return;
  await app.close();
  await closeServices();
  await db.end();
  await rm(uploadDir, { recursive: true, force: true });
});

/** The cookies a response sets, as a Cookie header for the next request. */
function cookiesOf(response: Inject, previous = ""): string {
  const jar = new Map(previous.split("; ").filter(Boolean).map((pair) => pair.split("=") as [string, string]));
  for (const cookie of response.cookies as Array<{ name: string; value: string; maxAge?: number }>) {
    if (cookie.maxAge === 0) jar.delete(cookie.name); else jar.set(cookie.name, cookie.value);
  }
  return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
}
async function login(email: string, password = PASSWORD, remoteAddress?: string): Promise<Inject> {
  return app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email, password }, ...(remoteAddress ? { remoteAddress } : {}) });
}
function multipart(bytes: Buffer) {
  const boundary = "----boxly-test";
  return {
    headers: { "content-type": `multipart/form-data; boundary=${boundary}` },
    payload: Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="foto.png"\r\nContent-Type: image/png\r\n\r\n`),
      bytes, Buffer.from(`\r\n--${boundary}--\r\n`),
    ]),
  };
}
/** Upload two photos and request an estimate through /api/v1 (operator) or /api/public/v1 (customer). */
async function estimate(base: string, cookie: string): Promise<{ estimate: Inject; photos: Array<{ assetId: string; sha256: string }> }> {
  const photos = [];
  for (const bytes of [PNG_A, PNG_B]) {
    const { headers, payload } = multipart(bytes);
    const upload = await app.inject({ method: "POST", url: `${base}/uploads`, headers: { ...headers, cookie }, payload });
    assert.equal(upload.statusCode, 201, upload.body);
    photos.push({ assetId: upload.json().assetId, sha256: upload.json().sha256 });
  }
  const created = await app.inject({ method: "POST", url: `${base}/estimates`, headers: { cookie }, payload: { consentAccepted: true, photos } });
  return { estimate: created, photos };
}

test("operator login: wrong password is refused; the session lives in HttpOnly cookies", { skip }, async () => {
  const wrong = await login(OWNER, "errada");
  assert.equal(wrong.statusCode, 401);
  assert.equal(wrong.json().message, "E-mail ou senha incorretos.");
  assert.equal((await login("nao-é-email")).statusCode, 400);

  const ok = await login(OWNER);
  assert.equal(ok.statusCode, 200, ok.body);
  assert.deepEqual(ok.json().tenant, { id: "demo-tenant", name: "Operação de demonstração", role: "owner", customerPath: "/estimar/" });
  const setCookie = ([] as string[]).concat(ok.headers["set-cookie"] ?? []);
  assert.equal(setCookie.length, 2);
  for (const cookie of setCookie) assert.match(cookie, /; Path=\/api; Max-Age=\d+; HttpOnly; SameSite=Lax/);

  const session = await app.inject({ method: "GET", url: "/api/v1/auth/session", headers: { cookie: cookiesOf(ok) } });
  assert.equal(session.statusCode, 200);
  assert.equal(session.json().user.email, OWNER);
});

test("without a session, operator routes answer 401 and the portal goes to the login screen", { skip }, async () => {
  for (const [method, url] of [["GET", "/api/v1/boxes"], ["GET", "/api/v1/estimates"], ["GET", "/api/v1/auth/session"], ["POST", "/api/v1/uploads"]] as const) {
    const response = await app.inject({ method, url });
    assert.equal(response.statusCode, 401, url);
    assert.equal(response.json().error, "auth_required");
  }
});

test("a signed-in user without an operation is refused at login", { skip }, async () => {
  const response = await login("sem-acesso@boxly.test");
  assert.equal(response.statusCode, 403);
  assert.equal(response.json().error, "no_tenant_access");
  assert.match(response.json().message, /^Senha correta, mas sem-acesso@boxly\.test ainda não tem acesso/);
  assert.equal(response.headers["set-cookie"], undefined);
});

test("each operator sees only their own operation's catalog, estimates and audit", { skip }, async () => {
  const owner = cookiesOf(await login(OWNER));
  const other = cookiesOf(await login(OTHER));

  const { estimate: created } = await estimate("/api/v1", owner);
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().estimateId;

  assert.equal((await app.inject({ method: "GET", url: "/api/v1/boxes", headers: { cookie: owner } })).json().length, 3);
  assert.deepEqual((await app.inject({ method: "GET", url: "/api/v1/boxes", headers: { cookie: other } })).json(), []);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/estimates", headers: { cookie: other } })).json().length, 0);
  for (const url of [`/api/v1/estimates/${id}`, `/api/v1/estimates/${id}/audit`]) {
    assert.equal((await app.inject({ method: "GET", url, headers: { cookie: other } })).statusCode, 404, url);
    assert.equal((await app.inject({ method: "GET", url, headers: { cookie: owner } })).statusCode, 200, url);
  }
  const review = await app.inject({ method: "PUT", url: `/api/v1/estimates/${id}/review`, headers: { cookie: other }, payload: { items: created.json().items } });
  assert.equal(review.statusCode, 404);

  // Asking for another operation explicitly is refused, in the header or in the body.
  const forbidden = await app.inject({ method: "GET", url: "/api/v1/boxes", headers: { cookie: other, "x-tenant-id": "demo-tenant" } });
  assert.equal(forbidden.statusCode, 403);
  assert.equal(forbidden.json().error, "tenant_forbidden");
  const box = { id: "x", label: "X", usableLengthM: 1, usableWidthM: 1, usableHeightM: 1, doorWidthM: 1, doorHeightM: 1, available: true };
  const put = await app.inject({ method: "PUT", url: "/api/v1/boxes", headers: { cookie: other }, payload: { tenantId: "demo-tenant", boxes: [box] } });
  assert.equal(put.statusCode, 403);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/boxes", headers: { cookie: owner } })).json().length, 3);

  const audit = await app.inject({ method: "GET", url: `/api/v1/estimates/${id}/audit`, headers: { cookie: owner } });
  const requested = audit.json().find((e: { type: string }) => e.type === "estimate.requested");
  assert.equal(requested.actor, "operator");
  assert.equal(requested.payload.channel, "operator_portal");
});

test("customer page: a session per visitor, limited to its own estimates", { skip }, async () => {
  assert.equal((await app.inject({ method: "POST", url: "/api/public/v1/sessions", payload: { tenantId: "nao-existe" } })).statusCode, 404);
  // Plain /estimar/ (no ?empresa=) opens the main operation.
  const main = await app.inject({ method: "POST", url: "/api/public/v1/sessions", payload: {} });
  assert.equal(main.statusCode, 201);
  assert.equal(main.json().tenant.id, "demo-tenant");
  const opened = await app.inject({ method: "POST", url: "/api/public/v1/sessions", payload: { tenantId: "demo-tenant" } });
  assert.equal(opened.statusCode, 201, opened.body);
  assert.equal(opened.json().tenant.name, "Operação de demonstração");
  const customer = cookiesOf(opened);
  assert.match(customer, /^boxly_cs=/);
  // Opening the page again keeps the same session.
  const again = await app.inject({ method: "POST", url: "/api/public/v1/sessions", headers: { cookie: customer }, payload: { tenantId: "demo-tenant" } });
  assert.equal(again.statusCode, 200);
  assert.equal(again.headers["set-cookie"], undefined);

  const { estimate: created, photos } = await estimate("/api/public/v1", customer);
  assert.equal(created.statusCode, 201, created.body);
  const id = created.json().estimateId;
  const reviewed = await app.inject({ method: "PUT", url: `/api/public/v1/estimates/${id}/review`, headers: { cookie: customer }, payload: { items: created.json().items } });
  assert.equal(reviewed.statusCode, 200, reviewed.body);
  assert.equal((await app.inject({ method: "GET", url: `/api/public/v1/estimates/${id}`, headers: { cookie: customer } })).statusCode, 200);

  // Another visitor cannot read it or reuse its photos; the customer cookie opens no operator route.
  const stranger = cookiesOf(await app.inject({ method: "POST", url: "/api/public/v1/sessions", payload: { tenantId: "demo-tenant" } }));
  assert.equal((await app.inject({ method: "GET", url: `/api/public/v1/estimates/${id}`, headers: { cookie: stranger } })).statusCode, 404);
  const reuse = await app.inject({ method: "POST", url: "/api/public/v1/estimates", headers: { cookie: stranger }, payload: { consentAccepted: true, photos } });
  assert.equal(reuse.statusCode, 400);
  assert.equal(reuse.json().error, "invalid_photo_reference");
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/estimates", headers: { cookie: customer } })).statusCode, 401);
  assert.equal((await app.inject({ method: "GET", url: `/api/public/v1/estimates/${id}`, headers: { cookie: "boxly_cs=forjado" } })).statusCode, 401);

  // The operation sees the customer's estimate, recorded as coming from the public page.
  const owner = cookiesOf(await login(OWNER));
  const list = await app.inject({ method: "GET", url: "/api/v1/estimates", headers: { cookie: owner } });
  assert.ok(list.json().some((e: { estimateId: string }) => e.estimateId === id));
  const audit = await app.inject({ method: "GET", url: `/api/v1/estimates/${id}/audit`, headers: { cookie: owner } });
  const actors = Object.fromEntries(audit.json().map((e: { type: string; actor: string }) => [e.type, e.actor]));
  assert.deepEqual(actors, {
    "estimate.requested": "customer", "photos.accepted": "system", "vision.completed": "system",
    "inventory.reviewed": "customer", "recommendation.generated": "system",
  });
  assert.equal(audit.json().find((e: { type: string }) => e.type === "estimate.requested").payload.channel, "public_page");
});

test("an expired access token is renewed with the refresh cookie; logout ends both", { skip }, async () => {
  const cookies = cookiesOf(await login(OWNER));
  const refreshOnly = cookies.split("; ").filter((c) => c.startsWith("boxly_rt=")).join("; ");
  const renewed = await app.inject({ method: "GET", url: "/api/v1/auth/session", headers: { cookie: refreshOnly } });
  assert.equal(renewed.statusCode, 200);
  const fresh = cookiesOf(renewed, refreshOnly);
  assert.match(fresh, /boxly_at=/);

  const logout = await app.inject({ method: "POST", url: "/api/v1/auth/logout", headers: { cookie: fresh } });
  assert.equal(logout.statusCode, 200);
  assert.ok(([] as string[]).concat(logout.headers["set-cookie"] ?? []).every((c) => c.includes("Max-Age=0")));
  const afterLogout = await app.inject({ method: "GET", url: "/api/v1/auth/session", headers: { cookie: fresh } });
  assert.equal(afterLogout.statusCode, 401);
  assert.equal(afterLogout.json().error, "session_expired");
});

test("login attempts are limited per e-mail and per address", { skip }, async () => {
  for (let attempt = 1; attempt <= 8; attempt++) assert.equal((await login("alvo@boxly.test", "errada", "10.0.0.8")).statusCode, 401);
  const blocked = await login("alvo@boxly.test", "errada", "10.0.0.9");
  assert.equal(blocked.statusCode, 429);
  assert.ok(Number(blocked.headers["retry-after"]) > 0);
  assert.equal(blocked.json().message, "Muitas tentativas de login. Aguarde 15 minutos e tente novamente.");
  // Other people on the same network can still sign in until the address limit.
  assert.equal((await login(OWNER, PASSWORD, "10.0.0.8")).statusCode, 200);
});

test("the daily estimate limit protects each operation", { skip }, async () => {
  const other = cookiesOf(await login(OTHER));
  process.env.DAILY_ESTIMATE_LIMIT = "1";
  try {
    assert.equal((await estimate("/api/v1", other)).estimate.statusCode, 201);
    const blocked = (await estimate("/api/v1", other)).estimate;
    assert.equal(blocked.statusCode, 429);
    assert.equal(blocked.json().error, "daily_limit_reached");
  } finally {
    delete process.env.DAILY_ESTIMATE_LIMIT;
  }
});

test("row level security is on for every table (Supabase Data API sees nothing)", { skip }, async () => {
  const result = await db.query("SELECT relname, relrowsecurity FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY relname");
  assert.equal(result.rows.length, 8);
  for (const row of result.rows) assert.equal(row.relrowsecurity, true, row.relname);
});

test("the cron cleanup also removes expired customer sessions and old rate-limit windows", { skip }, async () => {
  await db.query("UPDATE customer_sessions SET expires_at = now() - interval '2 days'");
  await db.query("UPDATE image_assets SET expires_at = now() - interval '1 minute'");
  const response = await app.inject({ method: "GET", url: "/api/internal/cleanup", headers: { authorization: "Bearer segredo-do-cron" } });
  assert.equal(response.statusCode, 200);
  const body = response.json();
  assert.ok(body.deleted >= 4);
  assert.equal(body.failed, 0);
  assert.ok(body.sessions >= 3);
});
