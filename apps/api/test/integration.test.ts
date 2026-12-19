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
/** Also in OWNER_EMAILS: protected from changes made in the portal. */
const SECOND_OWNER = "socia@boxly.test";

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
    DATABASE_URL: databaseUrl, OWNER_EMAILS: `${OWNER}, ${SECOND_OWNER}`, LOCAL_AUTH_PASSWORD: PASSWORD,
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
  assert.deepEqual(ok.json().tenant, { id: "demo-tenant", name: "Operação de demonstração", role: "owner", unitId: null, customerPath: "/estimar/",
    billing: { paidUntil: null, daysLeft: null, blocked: false, plan: null, planName: null, planPrice: null, paymentUrl: null } });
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
  // "Em pé" must be true or false; only the item fields are kept, and "Empilha" wins over "Em pé".
  const items = created.json().items as Array<Record<string, unknown>>;
  assert.equal(items.find((item) => item.category === "sofa_3_seats")?.upright, true);
  const badUpright = await app.inject({ method: "PUT", url: `/api/public/v1/estimates/${id}/review`, headers: { cookie: customer }, payload: { items: [{ ...items[0], upright: "sim" }] } });
  assert.equal(badUpright.json().error, "invalid_review_items");
  const sent = items.map((item, i) => i === 1 ? { ...item, upright: true, extra: "x".repeat(50) } : item);
  const reviewed = await app.inject({ method: "PUT", url: `/api/public/v1/estimates/${id}/review`, headers: { cookie: customer }, payload: { items: sent } });
  assert.equal(reviewed.statusCode, 200, reviewed.body);
  const stored = reviewed.json().items as Array<Record<string, unknown>>;
  assert.equal(stored[1]!.extra, undefined);
  assert.equal(stored[1]!.upright, items[1]!.stackable !== true);
  assert.equal(reviewed.json().algorithmVersion, "space-fit-0.3.0");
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
  const listed = list.json().find((e: { estimateId: string }) => e.estimateId === id);
  assert.equal(listed.origin, "customer");
  assert.equal(listed.quote, null);
  // The team sees the photos of any estimate of the operation while they are kept.
  const photoList = await app.inject({ method: "GET", url: `/api/v1/estimates/${id}/photos`, headers: { cookie: owner } });
  assert.deepEqual(photoList.json(), { photoIds: photos.map((photo) => photo.assetId), photoCount: 2 });
  const bytes = await app.inject({ method: "GET", url: `/api/v1/estimates/${id}/photos/${photos[0]!.assetId}`, headers: { cookie: owner } });
  assert.equal(bytes.statusCode, 200);
  assert.equal(bytes.headers["content-type"], "image/png");
  assert.equal((await app.inject({ method: "GET", url: `/api/v1/estimates/${id}/photos/outra`, headers: { cookie: owner } })).statusCode, 404);
  assert.equal((await app.inject({ method: "GET", url: `/api/v1/estimates/${id}/photos`, headers: { cookie: customer } })).statusCode, 401);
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

test("owners manage the team: new account with a temporary password, roles, reset and removal", { skip }, async () => {
  const ip = "10.0.1.1";
  const owner = cookiesOf(await login(OTHER, PASSWORD, ip));
  const json = (cookie: string) => ({ cookie, "content-type": "application/json" });
  const team = await app.inject({ method: "GET", url: "/api/v1/team", headers: { cookie: owner } });
  assert.equal(team.statusCode, 200);
  assert.equal(team.json().canCreateAccounts, true);
  assert.deepEqual(team.json().members.map((m: { email: string; you: boolean }) => [m.email, m.you]), [[OTHER, true]]);

  assert.equal((await app.inject({ method: "POST", url: "/api/v1/team", headers: json(owner), payload: { email: "não é e-mail" } })).json().error, "invalid_email");
  assert.equal((await app.inject({ method: "POST", url: "/api/v1/team", headers: json(owner), payload: { email: "nova@boxly.test", role: "admin" } })).json().error, "invalid_role");
  const added = await app.inject({ method: "POST", url: "/api/v1/team", headers: json(owner), payload: { email: " Nova@Boxly.test ", role: "operator" } });
  assert.equal(added.statusCode, 201);
  assert.equal(added.json().account, "created");
  const temporary: string = added.json().temporaryPassword;
  assert.match(temporary, /^[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}$/);
  assert.equal((await app.inject({ method: "POST", url: "/api/v1/team", headers: json(owner), payload: { email: "nova@boxly.test" } })).statusCode, 409);

  // The new person signs in with the temporary password and must choose their own before working.
  assert.equal((await login("nova@boxly.test", PASSWORD, ip)).statusCode, 401);
  const first = await login("nova@boxly.test", temporary, ip);
  assert.equal(first.statusCode, 200);
  assert.equal(first.json().user.mustChangePassword, true);
  assert.equal(first.json().tenant.id, "outra");
  let nova = cookiesOf(first);
  const blocked = await app.inject({ method: "GET", url: "/api/v1/boxes", headers: { cookie: nova } });
  assert.equal(blocked.statusCode, 403);
  assert.equal(blocked.json().error, "password_change_required");
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/auth/session", headers: { cookie: nova } })).json().user.mustChangePassword, true);
  const change = (currentPassword: string, newPassword: string) =>
    app.inject({ method: "POST", url: "/api/v1/auth/password", headers: json(nova), payload: { currentPassword, newPassword } });
  assert.equal((await change("errada", "Nova-senha-123")).json().error, "invalid_current_password");
  assert.equal((await change(temporary, "curta1")).json().error, "weak_password");
  assert.equal((await change(temporary, "somenteletras")).json().error, "weak_password");
  const changed = await change(temporary, "Nova-senha-123");
  assert.equal(changed.statusCode, 200);
  assert.equal(changed.json().user.mustChangePassword, false);
  nova = cookiesOf(changed, nova);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/boxes", headers: { cookie: nova } })).statusCode, 200);
  assert.equal((await login("nova@boxly.test", temporary, ip)).statusCode, 401);
  assert.equal((await login("nova@boxly.test", "Nova-senha-123", ip)).json().user.mustChangePassword, false);

  // Operators do not manage the team; owners change roles, but never their own.
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/team", headers: { cookie: nova } })).json().error, "owner_required");
  assert.equal((await app.inject({ method: "PATCH", url: "/api/v1/team/" + encodeURIComponent(OTHER), headers: json(owner), payload: { role: "operator" } })).json().error, "member_is_you");
  assert.equal((await app.inject({ method: "PATCH", url: "/api/v1/team/nova%40boxly.test", headers: json(owner), payload: { role: "owner" } })).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/team", headers: { cookie: nova } })).statusCode, 200);

  // Forgotten password: the owner generates a new temporary one; the old password stops working.
  const reset = await app.inject({ method: "POST", url: "/api/v1/team/nova%40boxly.test/reset-password", headers: { cookie: owner } });
  assert.equal(reset.statusCode, 200);
  assert.equal((await login("nova@boxly.test", "Nova-senha-123", ip)).statusCode, 401);
  assert.equal((await login("nova@boxly.test", reset.json().temporaryPassword, ip)).json().user.mustChangePassword, true);

  // An account that already exists keeps its password, and one that opens another operation is not reset from here.
  const existing = await app.inject({ method: "POST", url: "/api/v1/team", headers: json(owner), payload: { email: OWNER, role: "operator" } });
  assert.equal(existing.json().account, "existing");
  assert.equal(existing.json().temporaryPassword, undefined);
  assert.equal((await app.inject({ method: "POST", url: "/api/v1/team/" + encodeURIComponent(OWNER) + "/reset-password", headers: { cookie: owner } })).json().error, "member_shared");
  assert.equal((await app.inject({ method: "DELETE", url: "/api/v1/team/" + encodeURIComponent(OWNER), headers: { cookie: owner } })).statusCode, 200);

  // Removing access works at once, even for an open session.
  assert.equal((await app.inject({ method: "DELETE", url: "/api/v1/team/nova%40boxly.test", headers: { cookie: owner } })).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/boxes", headers: { cookie: nova } })).json().error, "no_tenant_access");
  assert.equal((await app.inject({ method: "DELETE", url: "/api/v1/team/nova%40boxly.test", headers: { cookie: owner } })).statusCode, 404);
});

test("owners from OWNER_EMAILS are protected in the portal", { skip }, async () => {
  const owner = cookiesOf(await login(OWNER, PASSWORD, "10.0.1.2"));
  const members = (await app.inject({ method: "GET", url: "/api/v1/team", headers: { cookie: owner } })).json().members;
  assert.equal(members.find((m: { email: string }) => m.email === SECOND_OWNER).protected, true);
  for (const request of [
    { method: "PATCH" as const, url: "/api/v1/team/" + encodeURIComponent(SECOND_OWNER), payload: { role: "operator" } },
    { method: "DELETE" as const, url: "/api/v1/team/" + encodeURIComponent(SECOND_OWNER) },
    { method: "POST" as const, url: "/api/v1/team/" + encodeURIComponent(SECOND_OWNER) + "/reset-password" },
  ]) assert.equal((await app.inject({ ...request, headers: { cookie: owner } })).json().error, "member_protected");
});

test("quote request: own reviewed estimate only, one code per estimate, photos kept for 30 days", { skip }, async () => {
  const customer = cookiesOf(await app.inject({ method: "POST", url: "/api/public/v1/sessions", payload: {}, remoteAddress: "10.0.3.1" }));
  const { estimate: created, photos } = await estimate("/api/public/v1", customer);
  const id = created.json().estimateId;
  const quote = (payload: Record<string, unknown>, cookie = customer) =>
    app.inject({ method: "POST", url: `/api/public/v1/estimates/${id}/quote`, headers: { cookie }, payload, remoteAddress: "10.0.3.1" });
  const contact = { name: "  Ana   Souza ", whatsapp: "(11) 98765-4321", email: "Ana@Exemplo.com", contactConsent: true };

  const early = await quote(contact);
  assert.equal(early.statusCode, 409);
  assert.equal(early.json().error, "estimate_not_reviewed");
  await app.inject({ method: "PUT", url: `/api/public/v1/estimates/${id}/review`, headers: { cookie: customer }, payload: { items: created.json().items } });
  assert.equal((await quote({ ...contact, whatsapp: "1234" })).json().error, "invalid_whatsapp");
  assert.equal((await quote({ ...contact, email: "sem-arroba" })).json().error, "invalid_email");
  assert.equal((await quote({ ...contact, contactConsent: false })).json().error, "contact_consent_required");
  assert.equal((await quote({ ...contact, name: " " })).json().error, "invalid_name");

  const first = await quote(contact);
  assert.equal(first.statusCode, 201, first.body);
  assert.match(first.json().code, /^BX-[ACDEFGHJKMNPQRTUVWXY34679]{4}$/);
  assert.equal(first.json().whatsappUrl, null);
  const again = await quote({ ...contact, name: "Outro nome" });
  assert.equal(again.statusCode, 200);
  assert.equal(again.json().code, first.json().code);
  const stored = await db.query("SELECT name, whatsapp, email FROM quote_requests WHERE estimate_id=$1", [id]);
  assert.deepEqual(stored.rows[0], { name: "Ana Souza", whatsapp: "5511987654321", email: "ana@exemplo.com" });
  const kept = await db.query("SELECT bool_and(expires_at > now() + interval '29 days') AS ok FROM image_assets WHERE id = ANY($1)", [photos.map((p) => p.assetId)]);
  assert.equal(kept.rows[0].ok, true);

  // Another visitor cannot request a quote for it.
  const stranger = cookiesOf(await app.inject({ method: "POST", url: "/api/public/v1/sessions", payload: {}, remoteAddress: "10.0.3.2" }));
  assert.equal((await quote(contact, stranger)).statusCode, 404);
});

/** Owner session shared by the quote tests (logins are limited per e-mail). */
let quoteOwner = "";

test("operation settings: owners set the name and WhatsApp; quote links open the operation's WhatsApp", { skip }, async () => {
  await db.query("INSERT INTO tenant_members(tenant_id, email, role) VALUES ('demo-tenant', 'atendente@boxly.test', 'operator') ON CONFLICT DO NOTHING");
  const attendant = cookiesOf(await login("atendente@boxly.test", PASSWORD, "10.0.3.3"));
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/tenant", headers: { cookie: attendant } })).json().role, "operator");
  const refused = await app.inject({ method: "PUT", url: "/api/v1/tenant", headers: { cookie: attendant }, payload: { name: "X", whatsapp: "" } });
  assert.equal(refused.statusCode, 403);
  const owner = quoteOwner = cookiesOf(await login(OWNER, PASSWORD, "10.0.3.4"));
  assert.equal((await app.inject({ method: "PUT", url: "/api/v1/tenant", headers: { cookie: owner }, payload: { name: "Guarda Bem", whatsapp: "123" } })).statusCode, 400);
  const saved = await app.inject({ method: "PUT", url: "/api/v1/tenant", headers: { cookie: owner }, payload: { name: "Guarda Bem", whatsapp: "+55 (21) 3333-4444" } });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual({ name: saved.json().name, whatsapp: saved.json().whatsapp }, { name: "Guarda Bem", whatsapp: "552133334444" });

  const customer = cookiesOf(await app.inject({ method: "POST", url: "/api/public/v1/sessions", payload: {}, remoteAddress: "10.0.3.5" }));
  assert.equal((await app.inject({ method: "POST", url: "/api/public/v1/sessions", headers: { cookie: customer }, payload: {} })).json().tenant.name, "Guarda Bem");
  const { estimate: created } = await estimate("/api/public/v1", customer);
  const id = created.json().estimateId;
  await app.inject({ method: "PUT", url: `/api/public/v1/estimates/${id}/review`, headers: { cookie: customer }, payload: { items: created.json().items } });
  const requested = await app.inject({ method: "POST", url: `/api/public/v1/estimates/${id}/quote`, headers: { cookie: customer }, payload: { name: "Bruno", whatsapp: "21 99999-0000", contactConsent: true } });
  assert.equal(requested.statusCode, 201, requested.body);
  const link = new URL(requested.json().whatsappUrl);
  assert.equal(link.origin + link.pathname, "https://wa.me/552133334444");
  assert.match(link.searchParams.get("text")!, new RegExp("Guarda Bem.*Bruno[\\s\\S]*" + requested.json().code));
  // Back to the original name for the other tests.
  await app.inject({ method: "PUT", url: "/api/v1/tenant", headers: { cookie: owner }, payload: { name: "Operação de demonstração", whatsapp: "" } });
});

test("privacy data: owners fill legal name, CNPJ and e-mail in Operação; the public policy page reads them", { skip }, async () => {
  const owner = quoteOwner;
  const before = await app.inject({ method: "GET", url: "/api/public/v1/privacy" });
  assert.equal(before.statusCode, 200, before.body);
  assert.deepEqual(before.json(), { name: "Operação de demonstração", legalName: null, cnpj: null, privacyEmail: null, whatsapp: null });
  const put = (payload: object) => app.inject({
    method: "PUT", url: "/api/v1/tenant", headers: { cookie: owner }, payload: { name: "Operação de demonstração", whatsapp: "", ...payload },
  });
  assert.equal((await put({ cnpj: "11.222.333/0001-82" })).json().error, "invalid_cnpj");
  assert.equal((await put({ cnpj: "00000000000000" })).json().error, "invalid_cnpj");
  assert.equal((await put({ privacyEmail: "sem-arroba" })).json().error, "invalid_privacy_email");
  assert.equal((await put({ legalName: "X" })).json().error, "invalid_legal_name");
  assert.equal((await put({ cnpj: 123 })).statusCode, 400);

  // Alphanumeric CNPJ (issued since July 2026), typed without punctuation and in lower case.
  const saved = await put({ legalName: "  Guarda Bem  Self Storage Ltda. ", cnpj: "12abc34501de35", privacyEmail: " Privacidade@GuardaBem.com.br " });
  assert.equal(saved.statusCode, 200, saved.body);
  const { legalName, cnpj, privacyEmail } = saved.json();
  assert.deepEqual({ legalName, cnpj, privacyEmail }, { legalName: "Guarda Bem Self Storage Ltda.", cnpj: "12.ABC.345/01DE-35", privacyEmail: "privacidade@guardabem.com.br" });
  // A request that leaves the fields out keeps them.
  assert.equal((await put({})).json().cnpj, "12.ABC.345/01DE-35");

  const policy = await app.inject({ method: "GET", url: "/api/public/v1/privacy?empresa=demo-tenant" });
  assert.equal(policy.statusCode, 200);
  assert.deepEqual(policy.json(), { name: "Operação de demonstração", legalName: "Guarda Bem Self Storage Ltda.", cnpj: "12.ABC.345/01DE-35", privacyEmail: "privacidade@guardabem.com.br", whatsapp: null });
  assert.equal(policy.headers["cache-control"], "no-cache");
  assert.equal((await app.inject({ method: "GET", url: "/api/public/v1/privacy?empresa=nao-existe" })).statusCode, 404);
  assert.equal((await app.inject({ method: "GET", url: "/api/public/v1/privacy?empresa=" + encodeURIComponent("a b/c") })).statusCode, 400);

  // Numeric CNPJ too; blank or null clears.
  assert.equal((await put({ cnpj: "11222333000181" })).json().cnpj, "11.222.333/0001-81");
  const cleared = (await put({ legalName: "", cnpj: " ", privacyEmail: null })).json();
  assert.deepEqual([cleared.legalName, cleared.cnpj, cleared.privacyEmail], [null, null, null]);
});

test("team quotes: list, search, detail with photos, status changes; other operations see nothing", { skip }, async () => {
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/quotes" })).statusCode, 401);
  const owner = quoteOwner;
  const list = await app.inject({ method: "GET", url: "/api/v1/quotes", headers: { cookie: owner } });
  assert.equal(list.statusCode, 200, list.body);
  assert.equal(list.json().newCount, 2);
  const [latest, older] = list.json().quotes;
  assert.equal(latest.name, "Bruno");
  assert.equal(older.name, "Ana Souza");
  assert.ok(latest.totalVolumeM3 > 0);
  const search = await app.inject({ method: "GET", url: "/api/v1/quotes?q=" + older.code.slice(3).toLowerCase(), headers: { cookie: owner } });
  assert.deepEqual(search.json().quotes.map((q: { id: string }) => q.id), [older.id]);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/quotes?q=%25", headers: { cookie: owner } })).json().quotes.length, 0);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/quotes?status=xyz", headers: { cookie: owner } })).statusCode, 400);

  const detail = await app.inject({ method: "GET", url: `/api/v1/quotes/${older.id}`, headers: { cookie: owner } });
  assert.equal(detail.statusCode, 200);
  assert.equal(detail.json().photoIds.length, 2);
  assert.equal(detail.json().estimate.estimateId, older.estimateId);
  const photo = await app.inject({ method: "GET", url: `/api/v1/quotes/${older.id}/photos/${detail.json().photoIds[0]}`, headers: { cookie: owner } });
  assert.equal(photo.statusCode, 200);
  assert.equal(photo.headers["content-type"], "image/png");
  assert.deepEqual(photo.rawPayload, PNG_A);
  // A photo of another estimate is not served through this quote.
  const otherPhoto = (await app.inject({ method: "GET", url: `/api/v1/quotes/${latest.id}`, headers: { cookie: owner } })).json().photoIds[0];
  assert.equal((await app.inject({ method: "GET", url: `/api/v1/quotes/${older.id}/photos/${otherPhoto}`, headers: { cookie: owner } })).statusCode, 404);

  const changed = await app.inject({ method: "PATCH", url: `/api/v1/quotes/${older.id}`, headers: { cookie: owner }, payload: { status: "em_atendimento", notes: " Ligar à tarde " } });
  assert.equal(changed.statusCode, 200, changed.body);
  assert.deepEqual({ status: changed.json().status, notes: changed.json().notes }, { status: "em_atendimento", notes: "Ligar à tarde" });
  assert.equal((await app.inject({ method: "PATCH", url: `/api/v1/quotes/${older.id}`, headers: { cookie: owner }, payload: { status: "aprovada" } })).statusCode, 400);
  const filtered = await app.inject({ method: "GET", url: "/api/v1/quotes?status=em_atendimento", headers: { cookie: owner } });
  assert.deepEqual(filtered.json().quotes.map((q: { id: string }) => q.id), [older.id]);
  assert.equal(filtered.json().newCount, 1);

  // The team edits the items of a requested quote: the box and the area are recalculated from the volume.
  const edited = [
    { category: "Sofá de 3 lugares", quantity: 1, dimensionsM: { length: 2.1, width: 0.9, height: 0.9 }, confidence: 1, stackable: false, upright: true, evidence: "" },
    { category: "Caixa média", quantity: 8, dimensionsM: { length: 0.6, width: 0.4, height: 0.4 }, confidence: 1, stackable: false, evidence: "adicionado pela equipe" },
  ];
  const review = await app.inject({ method: "PUT", url: `/api/v1/estimates/${older.estimateId}/review`, headers: { cookie: owner }, payload: { items: edited } });
  assert.equal(review.statusCode, 200, review.body);
  const after = (await app.inject({ method: "GET", url: `/api/v1/quotes/${older.id}`, headers: { cookie: owner } })).json();
  assert.deepEqual(after.estimate.items.map((i: { category: string; quantity: number }) => [i.category, i.quantity]), [["Sofá de 3 lugares", 1], ["Caixa média", 8]]);
  assert.ok(Math.abs(after.estimate.estimatedFloorAreaM2 - Math.max((1.701 + 0.768) / after.estimate.recommendation.box.usableHeightM, 0.81) / 0.68) < 1e-9);
  assert.equal(after.quote.code, older.code);

  const other = cookiesOf(await login(OTHER, PASSWORD, "10.0.3.7"));
  assert.equal((await app.inject({ method: "PUT", url: `/api/v1/estimates/${older.estimateId}/review`, headers: { cookie: other }, payload: { items: edited } })).statusCode, 404);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/quotes", headers: { cookie: other } })).json().quotes.length, 0);
  assert.equal((await app.inject({ method: "GET", url: `/api/v1/quotes/${older.id}`, headers: { cookie: other } })).statusCode, 404);
  assert.equal((await app.inject({ method: "PATCH", url: `/api/v1/quotes/${older.id}`, headers: { cookie: other }, payload: { status: "perdida" } })).statusCode, 404);

  // Contact data of closed or lost requests is deleted 12 months after the last change.
  await db.query("UPDATE quote_requests SET status='perdida', updated_at = now() - interval '13 months' WHERE id=$1", [latest.id]);
  const cleanup = await app.inject({ method: "GET", url: "/api/internal/cleanup", headers: { authorization: "Bearer segredo-do-cron" } });
  assert.equal(cleanup.json().quotes, 1);
  assert.equal((await db.query("SELECT 1 FROM quote_requests WHERE id=$1", [latest.id])).rowCount, 0);
});

test("owners delete a quote: contact data and old photos go, recent photos back to 24 hours, the estimate stays", { skip }, async () => {
  const customer = cookiesOf(await app.inject({ method: "POST", url: "/api/public/v1/sessions", payload: {}, remoteAddress: "10.0.3.8" }));
  const { estimate: created, photos } = await estimate("/api/public/v1", customer);
  const id = created.json().estimateId;
  await app.inject({ method: "PUT", url: `/api/public/v1/estimates/${id}/review`, headers: { cookie: customer }, payload: { items: created.json().items } });
  const request = () => app.inject({ method: "POST", url: `/api/public/v1/estimates/${id}/quote`, headers: { cookie: customer }, remoteAddress: "10.0.3.8",
    payload: { name: "Carla Teste", whatsapp: "(31) 98888-7777", contactConsent: true } });
  const requested = await request();
  assert.equal(requested.statusCode, 201, requested.body);
  const quoteId = (await db.query("SELECT id FROM quote_requests WHERE estimate_id=$1", [id])).rows[0].id as string;
  // One photo was sent two days ago (past the 24-hour rule); the other is recent.
  await db.query("UPDATE image_assets SET created_at = now() - interval '2 days' WHERE id=$1", [photos[0]!.assetId]);

  const remove = (cookie: string) => app.inject({ method: "DELETE", url: `/api/v1/quotes/${quoteId}`, headers: { cookie } });
  assert.equal((await app.inject({ method: "DELETE", url: `/api/v1/quotes/${quoteId}` })).statusCode, 401);
  const attendant = cookiesOf(await login("atendente@boxly.test", PASSWORD, "10.0.3.9"));
  const refused = await remove(attendant);
  assert.equal(refused.statusCode, 403);
  assert.equal(refused.json().error, "owner_required");
  const other = cookiesOf(await login(OTHER, PASSWORD, "10.0.3.10"));
  assert.equal((await remove(other)).statusCode, 404);

  const deleted = await remove(quoteOwner);
  assert.equal(deleted.statusCode, 200, deleted.body);
  assert.deepEqual(deleted.json(), { deleted: true, code: requested.json().code, photosDeleted: 1 });
  assert.equal((await db.query("SELECT 1 FROM quote_requests WHERE id=$1", [quoteId])).rowCount, 0);
  const left = await db.query("SELECT id, expires_at < now() + interval '25 hours' AS normal FROM image_assets WHERE id = ANY($1)", [photos.map((photo) => photo.assetId)]);
  assert.deepEqual(left.rows, [{ id: photos[1]!.assetId, normal: true }]);
  assert.equal((await app.inject({ method: "GET", url: `/api/v1/estimates/${id}`, headers: { cookie: quoteOwner } })).statusCode, 200);
  const audit = (await app.inject({ method: "GET", url: `/api/v1/estimates/${id}/audit`, headers: { cookie: quoteOwner } })).json();
  const event = audit.find((e: { type: string }) => e.type === "quote.deleted");
  assert.deepEqual(event.payload, { quoteId, code: requested.json().code, photosDeleted: 1 });
  assert.ok(!JSON.stringify(audit).includes("Carla"));
  assert.equal((await remove(quoteOwner)).json().error, "quote_not_found");
  // The customer may ask again: a new request with a new code.
  const again = await request();
  assert.equal(again.statusCode, 201, again.body);
  assert.notEqual(again.json().code, requested.json().code);
  const history = (await app.inject({ method: "GET", url: "/api/v1/estimates", headers: { cookie: quoteOwner } })).json();
  assert.deepEqual(history.find((e: { estimateId: string }) => e.estimateId === id).quote?.code, again.json().code);
});

test("row level security is on for every table (Supabase Data API sees nothing)", { skip }, async () => {
  const result = await db.query("SELECT relname, relrowsecurity FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' ORDER BY relname");
  assert.equal(result.rows.length, 12);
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

/** E-mails the API sent to Resend while `run` ran; nothing leaves the machine. */
async function withResend<T>(run: (sent: Array<Record<string, any>>) => Promise<T>): Promise<T> {
  const sent: Array<Record<string, any>> = [];
  const realFetch = globalThis.fetch;
  Object.assign(process.env, { RESEND_API_KEY: "re_test_key", EMAIL_FROM: "Boxly <avisos@boxly.test>", PUBLIC_APP_URL: "https://boxly.test" });
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.startsWith("https://api.resend.com/")) return realFetch(input, init);
    assert.equal(new Headers(init?.headers).get("authorization"), "Bearer re_test_key");
    sent.push(JSON.parse(String(init?.body)));
    return new Response(JSON.stringify({ id: "email-" + sent.length }), { status: 200, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try { return await run(sent); }
  finally {
    globalThis.fetch = realFetch;
    for (const name of ["RESEND_API_KEY", "EMAIL_FROM", "PUBLIC_APP_URL"]) delete process.env[name];
  }
}

test("box prices: only the team sees them; estimates and the public page never carry them", { skip }, async () => {
  const owner = quoteOwner || cookiesOf(await login(OWNER, PASSWORD, "10.0.6.1"));
  const current = (await app.inject({ method: "GET", url: "/api/v1/boxes", headers: { cookie: owner } })).json();
  assert.ok(current.every((box: { monthlyPrice: unknown }) => box.monthlyPrice === null));
  const priced = current.map((box: Record<string, unknown>, i: number) => ({ ...box, monthlyPrice: i === 0 ? 349.9 : null, extra: "não guardar" }));
  const bad = await app.inject({ method: "PUT", url: "/api/v1/boxes", headers: { cookie: owner }, payload: { boxes: priced.map((b: object) => ({ ...b, monthlyPrice: -1 })) } });
  assert.equal(bad.statusCode, 400);
  const saved = await app.inject({ method: "PUT", url: "/api/v1/boxes", headers: { cookie: owner }, payload: { boxes: priced } });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.equal(saved.json().boxes[0].monthlyPrice, 349.9);
  assert.equal(saved.json().boxes[0].extra, undefined);
  const stored = await db.query("SELECT box FROM storage_boxes WHERE tenant_id='demo-tenant'");
  assert.ok(stored.rows.every((row) => !("monthlyPrice" in row.box) && !("extra" in row.box)));

  const customer = cookiesOf(await app.inject({ method: "POST", url: "/api/public/v1/sessions", payload: {}, remoteAddress: "10.0.6.2" }));
  const { estimate: created } = await estimate("/api/public/v1", customer);
  assert.equal(created.statusCode, 201, created.body);
  assert.doesNotMatch(created.body, /monthlyPrice|349/);
  // Back to no prices.
  await app.inject({ method: "PUT", url: "/api/v1/boxes", headers: { cookie: owner }, payload: { boxes: current } });
});

test("quote notice by e-mail: owners by default, or the list set in Operação; never shown to customers", { skip }, async () => {
  const owner = quoteOwner || cookiesOf(await login(OWNER, PASSWORD, "10.0.6.3"));
  const requestQuote = async (address: string) => {
    const customer = cookiesOf(await app.inject({ method: "POST", url: "/api/public/v1/sessions", payload: {}, remoteAddress: address }));
    const { estimate: created } = await estimate("/api/public/v1", customer);
    const id = created.json().estimateId;
    await app.inject({ method: "PUT", url: `/api/public/v1/estimates/${id}/review`, headers: { cookie: customer }, payload: { items: created.json().items } });
    const response = await app.inject({ method: "POST", url: `/api/public/v1/estimates/${id}/quote`, headers: { cookie: customer }, payload: { name: "Carla", whatsapp: "11 91234-5678", contactConsent: true }, remoteAddress: address });
    assert.equal(response.statusCode, 201, response.body);
    return { code: response.json().code as string, customer };
  };
  await withResend(async (sent) => {
    const first = await requestQuote("10.0.6.4");
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0]!.to.sort(), [OWNER, SECOND_OWNER].sort());
    assert.match(sent[0]!.subject, new RegExp(first.code));
    assert.match(sent[0]!.text, /Carla[\s\S]*\+5511912345678[\s\S]*https:\/\/boxly\.test\/equipe\/\?cotacao=BX-/);

    const invalid = await app.inject({ method: "PUT", url: "/api/v1/tenant", headers: { cookie: owner }, payload: { name: "Operação de demonstração", notifyEmails: "a@b.co, nao-e-email" } });
    assert.equal(invalid.json().error, "invalid_notify_emails");
    const saved = await app.inject({ method: "PUT", url: "/api/v1/tenant", headers: { cookie: owner }, payload: { name: "Operação de demonstração", notifyEmails: "Vendas@Boxly.test; atendimento@boxly.test" } });
    assert.deepEqual(saved.json().notifyEmails, ["vendas@boxly.test", "atendimento@boxly.test"]);
    const second = await requestQuote("10.0.6.5");
    assert.deepEqual(sent[1]!.to, ["vendas@boxly.test", "atendimento@boxly.test"]);
    const session = await app.inject({ method: "POST", url: "/api/public/v1/sessions", headers: { cookie: second.customer }, payload: {} });
    assert.equal(session.json().tenant.notifyEmails, undefined);
    assert.doesNotMatch(session.body, /vendas@/);
  });
  await app.inject({ method: "PUT", url: "/api/v1/tenant", headers: { cookie: owner }, payload: { name: "Operação de demonstração", notifyEmails: "" } });
});

test("forgotten password: a link by e-mail that works once; unknown e-mails get the same answer", { skip }, async () => {
  // The local test login keeps a password per account once it has signed in.
  assert.equal((await login(OTHER, PASSWORD, "10.0.7.1")).statusCode, 200);
  await withResend(async (sent) => {
    const forgot = (email: string) => app.inject({ method: "POST", url: "/api/v1/auth/forgot", payload: { email }, remoteAddress: "10.0.7.2" });
    const unknown = await forgot("ninguem@boxly.test");
    const known = await forgot(OTHER.toUpperCase());
    assert.equal(unknown.statusCode, 200);
    assert.deepEqual(unknown.json(), known.json());
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0]!.to, [OTHER]);
    const token = new URL(/https:\/\/boxly\.test\/equipe\/\?redefinir=\S+/.exec(sent[0]!.text)![0]).searchParams.get("redefinir")!;
    const stored = await db.query("SELECT token_hash FROM password_resets WHERE email=$1", [OTHER]);
    assert.notEqual(stored.rows[0].token_hash, token);

    assert.deepEqual((await app.inject({ method: "POST", url: "/api/v1/auth/reset/check", payload: { token } })).json(), { email: OTHER });
    const weak = await app.inject({ method: "POST", url: "/api/v1/auth/reset", payload: { token, newPassword: "curta" } });
    assert.equal(weak.json().error, "weak_password");
    const done = await app.inject({ method: "POST", url: "/api/v1/auth/reset", payload: { token, newPassword: "nova-senha-123" } });
    assert.equal(done.statusCode, 200, done.body);
    assert.equal(done.json().user.email, OTHER);
    assert.equal((await app.inject({ method: "GET", url: "/api/v1/auth/session", headers: { cookie: cookiesOf(done) } })).statusCode, 200);
    const reused = await app.inject({ method: "POST", url: "/api/v1/auth/reset", payload: { token, newPassword: "outra-senha-456" } });
    assert.equal(reused.statusCode, 410);
    assert.equal((await login(OTHER, PASSWORD, "10.0.7.3")).statusCode, 401);
    assert.equal((await login(OTHER, "nova-senha-123", "10.0.7.3")).statusCode, 200);
  });
});

// ---------------------------------------------------------------------------
// Companies (tenants) and units (matriz and filiais)
const REDE = "rede-guarda-tudo";
const REDE_OWNER = "dono@rede.test";
const REDE_OPERATOR = "op@rede.test";
const jsonHeaders = (cookie: string) => ({ cookie, "content-type": "application/json" });
/** Signs in with a temporary password and chooses a permanent one; returns the session cookie. */
async function firstLogin(email: string, temporary: string, ip: string): Promise<string> {
  const first = await login(email, temporary, ip);
  assert.equal(first.statusCode, 200, first.body);
  const changed = await app.inject({ method: "POST", url: "/api/v1/auth/password", headers: jsonHeaders(cookiesOf(first)), payload: { currentPassword: temporary, newPassword: "Senha-forte-123" } });
  assert.equal(changed.statusCode, 200, changed.body);
  return cookiesOf(changed, cookiesOf(first));
}

test("platform admin creates a company with its first owner; nobody else can", { skip }, async () => {
  // The earlier tests used up the login limit of these e-mails.
  await db.query("DELETE FROM rate_limits");
  const admin = cookiesOf(await login(OWNER, PASSWORD, "10.0.8.1"));
  const session = await app.inject({ method: "GET", url: "/api/v1/auth/session", headers: { cookie: admin } });
  assert.equal(session.json().user.platformAdmin, true);
  const other = cookiesOf(await login(OTHER, "nova-senha-123", "10.0.8.2"));
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/admin/tenants", headers: { cookie: other } })).json().error, "platform_admin_required");

  const bad = await app.inject({ method: "POST", url: "/api/v1/admin/tenants", headers: jsonHeaders(admin), payload: { name: "Rede", ownerEmail: "sem-arroba" } });
  assert.equal(bad.json().error, "invalid_email");
  const created = await app.inject({ method: "POST", url: "/api/v1/admin/tenants", headers: jsonHeaders(admin), payload: { name: "Rede Guarda Tudo", ownerEmail: " Dono@Rede.test " } });
  assert.equal(created.statusCode, 201, created.body);
  const { billing: newBilling, ...newTenant } = created.json().tenant;
  assert.deepEqual(newTenant, { id: REDE, name: "Rede Guarda Tudo", customerPath: "/estimar/?empresa=" + REDE });
  assert.deepEqual(newBilling, { plan: null, planName: null, planPrice: null, paymentUrl: null, paidUntil: null, daysLeft: null, blocked: false });
  assert.equal(created.json().owner.account, "created");
  const again = await app.inject({ method: "POST", url: "/api/v1/admin/tenants", headers: jsonHeaders(admin), payload: { name: "Rede Guarda Tudo", ownerEmail: "x@rede.test" } });
  assert.equal(again.json().error, "tenant_exists");

  const list = await app.inject({ method: "GET", url: "/api/v1/admin/tenants", headers: { cookie: admin } });
  assert.equal(list.statusCode, 200, list.body);
  const rede = list.json().tenants.find((t: { id: string }) => t.id === REDE);
  assert.deepEqual({ owners: rede.owners, units: rede.units, members: rede.members }, { owners: [REDE_OWNER], units: 1, members: 1 });

  const redeOwner = await firstLogin(REDE_OWNER, created.json().owner.temporaryPassword, "10.0.8.3");
  const ownSession = (await app.inject({ method: "GET", url: "/api/v1/auth/session", headers: { cookie: redeOwner } })).json();
  assert.deepEqual([ownSession.tenant.id, ownSession.tenant.role, ownSession.user.platformAdmin], [REDE, "owner", false]);
  // The new company starts with the sample catalog in its matriz, and sees nothing of the others.
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/boxes", headers: { cookie: redeOwner } })).json().length, 3);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/estimates", headers: { cookie: redeOwner } })).json().length, 0);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/quotes", headers: { cookie: redeOwner } })).json().quotes.length, 0);
});

test("units: a filial operator sees only their unit; a size with no box free is skipped; each unit has its link", { skip }, async () => {
  const owner = cookiesOf(await login(REDE_OWNER, "Senha-forte-123", "10.0.9.1"));
  const addUnit = (name: string, whatsapp?: string) => app.inject({ method: "POST", url: "/api/v1/units", headers: jsonHeaders(owner), payload: { name, ...(whatsapp ? { whatsapp } : {}) } });
  const centro = await addUnit("Filial Centro", "(11) 98888-7777");
  assert.equal(centro.statusCode, 201, centro.body);
  assert.deepEqual(centro.json(), {
    id: "filial-centro", name: "Filial Centro", kind: "filial", whatsapp: "5511988887777", address: null,
    customerPath: `/estimar/?empresa=${REDE}&unidade=filial-centro`,
  });
  const twin = await addUnit("Filial Centro");
  assert.equal(twin.json().id, "filial-centro-2");
  assert.equal((await app.inject({ method: "DELETE", url: "/api/v1/units/filial-centro-2", headers: { cookie: owner } })).statusCode, 200);
  assert.equal((await app.inject({ method: "DELETE", url: "/api/v1/units/matriz", headers: { cookie: owner } })).json().error, "main_unit");
  assert.equal((await addUnit("Filial", "123")).json().error, "invalid_whatsapp");

  // Team by unit: the operator of a filial.
  assert.equal((await app.inject({ method: "POST", url: "/api/v1/team", headers: jsonHeaders(owner), payload: { email: REDE_OPERATOR, unitId: "nao-existe" } })).json().error, "invalid_unit");
  const added = await app.inject({ method: "POST", url: "/api/v1/team", headers: jsonHeaders(owner), payload: { email: REDE_OPERATOR, role: "operator", unitId: "filial-centro" } });
  assert.equal(added.statusCode, 201, added.body);
  assert.equal(added.json().member.unitId, "filial-centro");
  const operatorCookie = await firstLogin(REDE_OPERATOR, added.json().temporaryPassword, "10.0.9.2");
  const opSession = (await app.inject({ method: "GET", url: "/api/v1/auth/session", headers: { cookie: operatorCookie } })).json();
  assert.equal(opSession.tenant.unitId, "filial-centro");
  assert.equal(opSession.tenant.customerPath, `/estimar/?empresa=${REDE}&unidade=filial-centro`);
  const opUnits = (await app.inject({ method: "GET", url: "/api/v1/units", headers: { cookie: operatorCookie } })).json();
  assert.deepEqual(opUnits.units.map((u: { id: string }) => u.id), ["filial-centro"]);
  assert.equal(opUnits.canManage, false);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/boxes?unitId=matriz", headers: { cookie: operatorCookie } })).json().error, "unit_forbidden");

  // An estimate in the matriz picks some box; with no box of that size free in the filial, the filial picks another.
  const { estimate: inMain } = await estimate("/api/v1", owner);
  assert.equal(inMain.statusCode, 201, inMain.body);
  const reviewed = await app.inject({ method: "PUT", url: `/api/v1/estimates/${inMain.json().estimateId}/review`, headers: { cookie: owner }, payload: { items: inMain.json().items } });
  const mainBox: string = reviewed.json().recommendation.box.id;
  const filialBoxes = (await app.inject({ method: "GET", url: "/api/v1/boxes", headers: { cookie: operatorCookie } })).json();
  assert.equal(filialBoxes.length, 3);
  assert.ok(filialBoxes.every((b: { freeCount: unknown }) => b.freeCount === null));
  const saved = await app.inject({ method: "PUT", url: "/api/v1/boxes", headers: jsonHeaders(operatorCookie), payload: {
    unitId: "filial-centro", boxes: filialBoxes.map((b: { id: string }) => ({ ...b, freeCount: b.id === mainBox ? 0 : 4 })),
  } });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.equal((await app.inject({ method: "PUT", url: "/api/v1/boxes", headers: jsonHeaders(operatorCookie), payload: { boxes: filialBoxes.map((b: object) => ({ ...b, freeCount: 1.5 })) } })).statusCode, 400);
  const { estimate: inFilial } = await estimate("/api/v1", operatorCookie);
  assert.equal(inFilial.statusCode, 201, inFilial.body);
  const filialResult = await app.inject({ method: "PUT", url: `/api/v1/estimates/${inFilial.json().estimateId}/review`, headers: { cookie: operatorCookie }, payload: { items: inFilial.json().items } });
  assert.notEqual(filialResult.json().recommendation?.box.id, mainBox);
  // The matriz catalog is untouched.
  assert.ok((await app.inject({ method: "GET", url: "/api/v1/boxes", headers: { cookie: owner } })).json().every((b: { freeCount: unknown }) => b.freeCount === null));

  // Rented or vacated: the free count goes up and down, never below zero.
  const stock = (delta: number, boxId = mainBox) => app.inject({ method: "POST", url: "/api/v1/boxes/stock", headers: jsonHeaders(operatorCookie), payload: { unitId: "filial-centro", boxId, delta } });
  assert.equal((await stock(2)).json().freeCount, 2);
  assert.equal((await stock(-5)).json().freeCount, 0);
  assert.equal((await stock(1, "nao-existe")).statusCode, 404);
  assert.equal((await stock(0)).statusCode, 400);

  // History and estimates follow the unit.
  assert.equal((await app.inject({ method: "GET", url: `/api/v1/estimates/${inMain.json().estimateId}`, headers: { cookie: operatorCookie } })).statusCode, 404);
  const opHistory = (await app.inject({ method: "GET", url: "/api/v1/estimates", headers: { cookie: operatorCookie } })).json();
  assert.deepEqual(opHistory.map((e: { estimateId: string; unitId: string }) => [e.estimateId, e.unitId]), [[inFilial.json().estimateId, "filial-centro"]]);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/estimates", headers: { cookie: owner } })).json().length, 2);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/estimates?unitId=matriz", headers: { cookie: owner } })).json().length, 1);

  // The customer link of the filial: its catalog, its WhatsApp, its team.
  assert.equal((await app.inject({ method: "POST", url: "/api/public/v1/sessions", payload: { tenantId: REDE, unitId: "nao-existe" } })).statusCode, 404);
  const opened = await app.inject({ method: "POST", url: "/api/public/v1/sessions", payload: { tenantId: REDE, unitId: "filial-centro" }, remoteAddress: "10.0.9.9" });
  assert.equal(opened.statusCode, 201, opened.body);
  assert.deepEqual(opened.json().unit, { id: "filial-centro", name: "Filial Centro", kind: "filial", address: null });
  const customerCookie = cookiesOf(opened);
  const { estimate: byCustomer } = await estimate("/api/public/v1", customerCookie);
  assert.equal(byCustomer.statusCode, 201, byCustomer.body);
  const customerId = byCustomer.json().estimateId;
  await app.inject({ method: "PUT", url: `/api/public/v1/estimates/${customerId}/review`, headers: { cookie: customerCookie }, payload: { items: byCustomer.json().items } });
  const quote = await app.inject({ method: "POST", url: `/api/public/v1/estimates/${customerId}/quote`, headers: { cookie: customerCookie }, payload: { name: "Carla", whatsapp: "(21) 97777-6666", contactConsent: true } });
  assert.equal(quote.statusCode, 201, quote.body);
  assert.equal(quote.json().tenantName, "Rede Guarda Tudo – Filial Centro");
  assert.match(quote.json().whatsappUrl, /^https:\/\/wa\.me\/5511988887777\?text=/);
  const opQuotes = (await app.inject({ method: "GET", url: "/api/v1/quotes", headers: { cookie: operatorCookie } })).json();
  assert.deepEqual([opQuotes.quotes.length, opQuotes.quotes[0].unitId, opQuotes.newCount], [1, "filial-centro", 1]);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/quotes?unitId=matriz", headers: { cookie: owner } })).json().quotes.length, 0);
  assert.equal((await app.inject({ method: "GET", url: `/api/v1/quotes/${opQuotes.quotes[0].id}`, headers: { cookie: operatorCookie } })).statusCode, 200);

  // A unit in use cannot be deleted; promoting the operator to owner clears the unit.
  assert.equal((await app.inject({ method: "DELETE", url: "/api/v1/units/filial-centro", headers: { cookie: owner } })).json().error, "unit_has_members");
  const moved = await app.inject({ method: "PATCH", url: `/api/v1/team/${REDE_OPERATOR}`, headers: jsonHeaders(owner), payload: { unitId: "matriz" } });
  assert.equal(moved.json().member.unitId, null);
  assert.equal((await app.inject({ method: "DELETE", url: "/api/v1/units/filial-centro", headers: { cookie: owner } })).json().error, "unit_has_estimates");
  const renamed = await app.inject({ method: "PATCH", url: "/api/v1/units/filial-centro", headers: jsonHeaders(owner), payload: { name: "Filial Centro SP", whatsapp: "" } });
  assert.deepEqual([renamed.json().name, renamed.json().whatsapp], ["Filial Centro SP", null]);
  assert.equal((await app.inject({ method: "PATCH", url: "/api/v1/units/filial-centro", headers: jsonHeaders(operatorCookie), payload: { name: "X" } })).statusCode, 403);
});

test("box catalog keeps the total of each size; free boxes never go above it", { skip }, async () => {
  const owner = cookiesOf(await login(REDE_OWNER, "Senha-forte-123", "10.0.10.1"));
  const boxes = (await app.inject({ method: "GET", url: "/api/v1/boxes", headers: { cookie: owner } })).json();
  assert.ok(boxes.every((b: { totalCount: unknown }) => b.totalCount === null));
  const [first] = boxes;
  const save = (list: object[]) => app.inject({ method: "PUT", url: "/api/v1/boxes", headers: jsonHeaders(owner), payload: { boxes: list } });
  const tooMany = await save(boxes.map((b: { id: string }) => b.id === first.id ? { ...b, totalCount: 2, freeCount: 3 } : b));
  assert.deepEqual([tooMany.statusCode, tooMany.json().error], [400, "free_above_total"]);
  assert.equal((await save(boxes.map((b: object) => ({ ...b, totalCount: -1 })))).statusCode, 400);
  const saved = await save(boxes.map((b: { id: string }) => b.id === first.id ? { ...b, totalCount: 10, freeCount: 9 } : b));
  assert.equal(saved.statusCode, 200, saved.body);
  const stored = saved.json().boxes.find((b: { id: string }) => b.id === first.id);
  assert.deepEqual([stored.totalCount, stored.freeCount], [10, 9]);
  const stock = (delta: number) => app.inject({ method: "POST", url: "/api/v1/boxes/stock", headers: jsonHeaders(owner), payload: { boxId: first.id, delta } });
  assert.equal((await stock(5)).json().freeCount, 10);
  assert.equal((await stock(-3)).json().freeCount, 7);
});

test("billing: the day after the due date unpaid the company is blocked; a recorded payment frees it", { skip }, async () => {
  await db.query("DELETE FROM rate_limits");
  const admin = cookiesOf(await login(OWNER, PASSWORD, "10.0.11.1"));
  const owner = cookiesOf(await login(REDE_OWNER, "Senha-forte-123", "10.0.11.2"));
  const today = (await db.query("SELECT to_char((now() AT TIME ZONE 'America/Sao_Paulo')::date, 'YYYY-MM-DD') AS d")).rows[0].d as string;
  const shift = async (days: number) => (await db.query("SELECT to_char($1::date + $2::int, 'YYYY-MM-DD') AS d", [today, days])).rows[0].d as string;
  const patch = (payload: object, cookie = admin) => app.inject({ method: "PATCH", url: `/api/v1/admin/tenants/${REDE}`, headers: jsonHeaders(cookie), payload });

  assert.equal((await patch({ plan: "essencial" }, owner)).json().error, "platform_admin_required");
  assert.equal((await patch({ plan: "ouro" })).json().error, "invalid_plan");
  assert.equal((await patch({ paymentUrl: "http://pagar.test" })).json().error, "invalid_payment_url");
  assert.equal((await patch({ paidUntil: "2026-02-30" })).json().error, "invalid_due_date");
  const link = "https://www.mercadopago.com.br/subscriptions/checkout?preapproval_plan_id=teste";
  // Due today: still open, with a warning for the owner.
  const set = await patch({ plan: "profissional", planPrice: 497, paymentUrl: link, paidUntil: today });
  assert.equal(set.statusCode, 200, set.body);
  assert.deepEqual(set.json().billing, { plan: "profissional", planName: "Profissional", planPrice: 497, paymentUrl: link, paidUntil: today, daysLeft: 0, blocked: false });
  const due = (await app.inject({ method: "GET", url: "/api/v1/auth/session", headers: { cookie: owner } })).json();
  assert.deepEqual(due.tenant.billing, { paidUntil: today, daysLeft: 0, blocked: false, plan: "profissional", planName: "Profissional", planPrice: 497, paymentUrl: link });
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/boxes", headers: { cookie: owner } })).statusCode, 200);
  const customer = cookiesOf(await app.inject({ method: "POST", url: "/api/public/v1/sessions", payload: { tenantId: REDE }, remoteAddress: "10.0.11.9" }));

  // Due yesterday: the panel, the operators and the customer link are blocked; the session still says why.
  const yesterday = await shift(-1);
  assert.equal((await patch({ paidUntil: yesterday })).json().billing.blocked, true);
  const blocked = await app.inject({ method: "GET", url: "/api/v1/boxes", headers: { cookie: owner } });
  assert.deepEqual([blocked.statusCode, blocked.json().error], [402, "subscription_overdue"]);
  const blockedSession = (await app.inject({ method: "GET", url: "/api/v1/auth/session", headers: { cookie: owner } })).json();
  assert.deepEqual([blockedSession.tenant.billing.blocked, blockedSession.tenant.billing.paymentUrl], [true, link]);
  const operatorSession = cookiesOf(await login(REDE_OPERATOR, "Senha-forte-123", "10.0.11.3"));
  const opBilling = (await app.inject({ method: "GET", url: "/api/v1/auth/session", headers: { cookie: operatorSession } })).json().tenant.billing;
  assert.deepEqual(opBilling, { paidUntil: yesterday, daysLeft: -1, blocked: true });
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/quotes", headers: { cookie: operatorSession } })).statusCode, 402);
  const suspended = await app.inject({ method: "POST", url: "/api/public/v1/sessions", payload: { tenantId: REDE }, remoteAddress: "10.0.11.8" });
  assert.deepEqual([suspended.statusCode, suspended.json().error, suspended.json().tenant.name], [403, "tenant_suspended", "Rede Guarda Tudo"]);
  const { headers: uploadHeaders, payload: uploadBody } = multipart(PNG_A);
  const during = await app.inject({ method: "POST", url: "/api/public/v1/uploads", headers: { ...uploadHeaders, cookie: customer }, payload: uploadBody });
  assert.deepEqual([during.statusCode, during.json().error], [403, "tenant_suspended"]);
  // Other companies keep working.
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/boxes", headers: { cookie: admin } })).statusCode, 200);

  const list = (await app.inject({ method: "GET", url: "/api/v1/admin/tenants", headers: { cookie: admin } })).json();
  const rede = list.tenants.find((t: { id: string }) => t.id === REDE);
  assert.equal(rede.billing.blocked, true);
  assert.ok(rede.plan.usage.estimates >= 1);
  assert.equal(rede.plan.limits.units, 3);

  // Paid late: the month counts from today.
  assert.equal((await app.inject({ method: "POST", url: `/api/v1/admin/tenants/${REDE}/payments`, headers: jsonHeaders(admin), payload: { months: 0 } })).statusCode, 400);
  const paid = await app.inject({ method: "POST", url: `/api/v1/admin/tenants/${REDE}/payments`, headers: jsonHeaders(admin), payload: { months: 1 } });
  assert.equal(paid.statusCode, 200, paid.body);
  const nextMonth = (await db.query("SELECT to_char(($1::date + interval '1 month')::date, 'YYYY-MM-DD') AS d", [today])).rows[0].d;
  assert.deepEqual([paid.json().billing.paidUntil, paid.json().billing.blocked], [nextMonth, false]);
  assert.equal((await app.inject({ method: "GET", url: "/api/v1/boxes", headers: { cookie: owner } })).statusCode, 200);
  // Paid on time: the cycle keeps its day.
  const again = await app.inject({ method: "POST", url: `/api/v1/admin/tenants/${REDE}/payments`, headers: jsonHeaders(admin), payload: { months: 12 } });
  const yearAfter = (await db.query("SELECT to_char(($1::date + interval '13 months')::date, 'YYYY-MM-DD') AS d", [today])).rows[0].d;
  assert.equal(again.json().billing.paidUntil, yearAfter);
  // No due date: not billed, never blocked.
  assert.deepEqual((await patch({ paidUntil: null })).json().billing.daysLeft, null);
});

test("usage cycle: from the due day to the day before the next one; no due date, the calendar month", async () => {
  const { usageCycle } = await import("../src/persistence.js");
  assert.deepEqual(usageCycle("2026-03-15", "2026-12-17"), { start: "2026-12-15", end: "2027-01-14" });
  assert.deepEqual(usageCycle("2026-03-15", "2026-12-10"), { start: "2026-11-15", end: "2026-12-14" });
  assert.deepEqual(usageCycle("2026-03-15", "2026-12-15"), { start: "2026-12-15", end: "2027-01-14" });
  assert.deepEqual(usageCycle("2026-05-20", "2027-01-05"), { start: "2026-12-20", end: "2027-01-19" });
  assert.deepEqual(usageCycle("2026-01-31", "2027-02-27"), { start: "2027-01-31", end: "2027-02-27" });
  assert.deepEqual(usageCycle("2026-01-31", "2027-03-01"), { start: "2027-02-28", end: "2027-03-30" });
  assert.deepEqual(usageCycle(null, "2027-02-10"), { start: "2027-02-01", end: "2027-02-28" });
});

test("plans: the platform admin sets what each plan allows; companies at a limit add no more", { skip }, async () => {
  await db.query("DELETE FROM rate_limits");
  const admin = cookiesOf(await login(OWNER, PASSWORD, "10.0.13.1"));
  const owner = cookiesOf(await login(REDE_OWNER, "Senha-forte-123", "10.0.13.2"));
  const plans = (cookie = admin) => app.inject({ method: "GET", url: "/api/v1/admin/plans", headers: { cookie } });
  const newPlan = (payload: object) => app.inject({ method: "POST", url: "/api/v1/admin/plans", headers: jsonHeaders(admin), payload });
  const editPlan = (id: string, payload: object) => app.inject({ method: "PATCH", url: `/api/v1/admin/plans/${id}`, headers: jsonHeaders(admin), payload });
  const company = (payload: object) => app.inject({ method: "PATCH", url: `/api/v1/admin/tenants/${REDE}`, headers: jsonHeaders(admin), payload });
  const myPlan = async () => (await app.inject({ method: "GET", url: "/api/v1/plan", headers: { cookie: owner } })).json();

  assert.equal((await plans(owner)).json().error, "platform_admin_required");
  const seeded = (await plans()).json().plans;
  assert.deepEqual(seeded.map((p: { id: string }) => p.id), ["essencial", "profissional", "rede", "cortesia"]);
  assert.deepEqual(seeded[0], { id: "essencial", name: "Essencial", price: 297, maxUnits: 1, maxMembers: 3, maxEstimates: 150, blockEstimates: false, active: true, sort: 1, companies: 0 });
  assert.equal(seeded[1].companies, 1);

  assert.equal((await newPlan({ name: "X" })).json().error, "invalid_plan_name");
  assert.equal((await newPlan({ name: "Teste", maxUnits: -1 })).json().error, "invalid_limit");
  assert.equal((await newPlan({ name: "Teste", price: "caro" })).json().error, "invalid_plan_price");
  const created = await newPlan({ name: "Teste Bloqueio", price: 99, maxUnits: 1, maxMembers: 1, maxEstimates: 0, blockEstimates: true });
  assert.equal(created.statusCode, 201, created.body);
  assert.ok(created.json().plans.some((p: { id: string; maxEstimates: number }) => p.id === "teste-bloqueio" && p.maxEstimates === 0));
  assert.equal((await newPlan({ name: "Teste Bloqueio" })).statusCode, 409);
  assert.equal((await editPlan("nao-existe", { name: "Nada" })).statusCode, 404);

  // A new plan price does not change what a company already pays.
  const repriced = await editPlan("profissional", { price: 597 });
  assert.equal(repriced.json().plans.find((p: { id: string }) => p.id === "profissional").price, 597);
  const companies = (await app.inject({ method: "GET", url: "/api/v1/admin/tenants", headers: { cookie: admin } })).json().tenants;
  const rede = companies.find((t: { id: string }) => t.id === REDE);
  assert.deepEqual([rede.billing.planPrice, rede.plan.plan.id, rede.plan.limits.units], [497, "profissional", 3]);

  // Units: an override for this company; at the limit, no more units; what exists stays.
  const status = await myPlan();
  assert.equal(status.overrides, undefined);
  assert.deepEqual(status.plan, { id: "profissional", name: "Profissional" });
  const units = status.usage.units as number;
  assert.equal((await company({ maxUnits: "três" })).json().error, "invalid_limit");
  assert.equal((await company({ maxUnits: units })).json().plan.limits.units, units);
  const addUnit = () => app.inject({ method: "POST", url: "/api/v1/units", headers: jsonHeaders(owner), payload: { name: "Filial Limite" } });
  const refused = await addUnit();
  assert.deepEqual([refused.statusCode, refused.json().error], [403, "plan_limit_units"]);
  assert.match(refused.json().message, /plano Profissional permite \d+ unidade/);
  await company({ maxUnits: units + 1 });
  const extra = await addUnit();
  assert.equal(extra.statusCode, 201, extra.body);
  assert.equal((await app.inject({ method: "DELETE", url: `/api/v1/units/${extra.json().id}`, headers: { cookie: owner } })).statusCode, 200);
  const cleared = (await company({ maxUnits: null })).json().plan;
  assert.deepEqual([cleared.overrides.maxUnits, cleared.limits.units], [null, 3]);

  // Team.
  await company({ maxMembers: status.usage.members });
  const member = await app.inject({ method: "POST", url: "/api/v1/team", headers: jsonHeaders(owner), payload: { email: "mais1@rede.test", role: "operator" } });
  assert.deepEqual([member.statusCode, member.json().error], [403, "plan_limit_members"]);
  await company({ maxMembers: "" });

  // Estimates: by default the excess only shows; a plan may block it, for the customer and for the team.
  await company({ plan: "teste-bloqueio" });
  const customer = cookiesOf(await app.inject({ method: "POST", url: "/api/public/v1/sessions", payload: { tenantId: REDE }, remoteAddress: "10.0.13.9" }));
  const blockedCustomer = (await estimate("/api/public/v1", customer)).estimate;
  assert.deepEqual([blockedCustomer.statusCode, blockedCustomer.json().error], [429, "plan_estimates_reached"]);
  assert.match(blockedCustomer.json().message, /WhatsApp( \(\d\d\) \d{4,5}-\d{4})?\.$/);
  const blockedTeam = (await estimate("/api/v1", owner)).estimate;
  assert.match(blockedTeam.json().message, /0 estimativas neste ciclo \(até \d\d\/\d\d\/\d{4}\)/);
  await editPlan("teste-bloqueio", { blockEstimates: false });
  const over = (await estimate("/api/v1", owner)).estimate;
  assert.equal(over.statusCode, 201, over.body);
  const after = await myPlan();
  assert.ok(after.usage.estimates > after.limits.estimates);

  // An inactive plan stays on who has it; no other company can get it.
  await editPlan("teste-bloqueio", { active: false });
  assert.equal((await company({ plan: "teste-bloqueio", planPrice: 99 })).statusCode, 200);
  const newCompany = await app.inject({ method: "POST", url: "/api/v1/admin/tenants", headers: jsonHeaders(admin), payload: { name: "Sem Plano", ownerEmail: "dono@semplano.test", plan: "teste-bloqueio" } });
  assert.equal(newCompany.json().error, "invalid_plan");
  await company({ plan: "profissional", planPrice: 497 });
});

test("network: the customer picks the unit; a smaller free box in another unit is offered and the quote can go there", { skip }, async () => {
  await db.query("DELETE FROM rate_limits");
  const admin = cookiesOf(await login(OWNER, PASSWORD, "10.0.14.1"));
  const created = await app.inject({ method: "POST", url: "/api/v1/admin/tenants", headers: jsonHeaders(admin), payload: { name: "Rede Norte Sul", ownerEmail: "dono@nortesul.test" } });
  assert.equal(created.statusCode, 201, created.body);
  const NS = created.json().tenant.id as string;
  const owner = await firstLogin("dono@nortesul.test", created.json().owner.temporaryPassword, "10.0.14.2");
  assert.equal((await app.inject({ method: "POST", url: "/api/v1/units", headers: jsonHeaders(owner), payload: { name: "Filial Sul", address: "x".repeat(121) } })).json().error, "invalid_address");
  const sul = await app.inject({ method: "POST", url: "/api/v1/units", headers: jsonHeaders(owner), payload: { name: "Filial Sul", address: " Rua das Flores, 10 –  Vila Sul " } });
  assert.equal(sul.statusCode, 201, sul.body);
  assert.equal(sul.json().address, "Rua das Flores, 10 – Vila Sul");

  // The company link: two units, none chosen yet; the customer picks one.
  const opened = await app.inject({ method: "POST", url: "/api/public/v1/sessions", payload: { tenantId: NS }, remoteAddress: "10.0.14.9" });
  assert.equal(opened.statusCode, 201, opened.body);
  assert.equal(opened.json().unitChosen, false);
  assert.deepEqual(opened.json().units.map((u: { id: string }) => u.id), ["matriz", "filial-sul"]);
  assert.equal(opened.json().units[1].address, "Rua das Flores, 10 – Vila Sul");
  const customer = cookiesOf(opened);
  const pick = (unitId: string) => app.inject({ method: "PUT", url: "/api/public/v1/sessions/unit", headers: jsonHeaders(customer), payload: { unitId } });
  assert.equal((await pick("nao-existe")).json().error, "invalid_unit");
  assert.equal((await pick("matriz")).json().unit.id, "matriz");

  // First estimate: every box free; it shows the box the items need, and no other unit has a smaller one free.
  const first = (await estimate("/api/public/v1", customer)).estimate;
  assert.equal(first.statusCode, 201, first.body);
  const review = (id: string, items: unknown) => app.inject({ method: "PUT", url: `/api/public/v1/estimates/${id}/review`, headers: { cookie: customer }, payload: { items } });
  const ideal = (await review(first.json().estimateId, first.json().items)).json();
  const idealId = ideal.recommendation.box.id as string;
  assert.deepEqual(ideal.network, []);

  // That size is taken in the matriz and free (counted) in Filial Sul.
  const catalog = async (unitId: string) => (await app.inject({ method: "GET", url: `/api/v1/boxes?unitId=${unitId}`, headers: { cookie: owner } })).json();
  const save = async (unitId: string, freeOfIdeal: number) => {
    const boxes = (await catalog(unitId)).map((b: { id: string; monthlyPrice: number | null }) => ({ ...b, monthlyPrice: b.id === idealId ? 199 : b.monthlyPrice, freeCount: b.id === idealId ? freeOfIdeal : null, totalCount: b.id === idealId ? 5 : null }));
    const saved = await app.inject({ method: "PUT", url: "/api/v1/boxes", headers: jsonHeaders(owner), payload: { unitId, boxes } });
    assert.equal(saved.statusCode, 200, saved.body);
  };
  await save("matriz", 0);
  await save("filial-sul", 2);
  const second = (await estimate("/api/public/v1", customer)).estimate;
  const reviewed = await review(second.json().estimateId, second.json().items);
  const result = reviewed.json();
  assert.notEqual(result.recommendation?.box.id, idealId);
  assert.deepEqual(result.network.map((o: { unit: { id: string }; box: { id: string } }) => [o.unit.id, o.box.id]), [["filial-sul", idealId]]);
  assert.equal(result.network[0].unit.address, "Rua das Flores, 10 – Vila Sul");
  assert.ok(!reviewed.body.includes("monthlyPrice") && !reviewed.body.includes("freeCount"));

  // The quote goes to Filial Sul, recalculated with its catalog; the team sees where it came from.
  const quote = await app.inject({ method: "POST", url: `/api/public/v1/estimates/${second.json().estimateId}/quote`, headers: jsonHeaders(customer), payload: { name: "Lia", whatsapp: "(11) 95555-4444", contactConsent: true, unitId: "filial-sul" } });
  assert.equal(quote.statusCode, 201, quote.body);
  assert.deepEqual([quote.json().unit.id, quote.json().recommendation.box.id, quote.json().tenantName], ["filial-sul", idealId, "Rede Norte Sul – Filial Sul"]);
  assert.equal((await app.inject({ method: "GET", url: `/api/public/v1/estimates/${second.json().estimateId}`, headers: { cookie: customer } })).statusCode, 200);
  const list = (await app.inject({ method: "GET", url: "/api/v1/quotes", headers: { cookie: owner } })).json().quotes;
  const detail = (await app.inject({ method: "GET", url: `/api/v1/quotes/${list[0].id}`, headers: { cookie: owner } })).json();
  assert.deepEqual([detail.quote.unitId, detail.quote.originUnitId, detail.estimate.recommendation.box.id], ["filial-sul", "matriz", idealId]);
  const sulRow = detail.network.find((r: { unit: { id: string } }) => r.unit.id === "filial-sul");
  assert.deepEqual([sulRow.current, sulRow.box.id, sulRow.monthlyPrice, sulRow.freeCount], [true, idealId, 199, 2]);
  assert.equal(detail.network.find((r: { unit: { id: string } }) => r.unit.id === "matriz").current, false);

  // The matriz can hand it back; filial staff cannot move quotes.
  const back = await app.inject({ method: "PATCH", url: `/api/v1/quotes/${list[0].id}`, headers: jsonHeaders(owner), payload: { unitId: "matriz" } });
  assert.deepEqual([back.json().unitId, back.json().originUnitId], ["matriz", "matriz"]);
  assert.equal((await app.inject({ method: "PATCH", url: `/api/v1/quotes/${list[0].id}`, headers: jsonHeaders(owner), payload: { unitId: "nao-existe" } })).statusCode, 404);
  const member = await app.inject({ method: "POST", url: "/api/v1/team", headers: jsonHeaders(owner), payload: { email: "op@nortesul.test", role: "operator", unitId: "filial-sul" } });
  const sulStaff = await firstLogin("op@nortesul.test", member.json().temporaryPassword, "10.0.14.3");
  assert.equal((await app.inject({ method: "PATCH", url: `/api/v1/quotes/${list[0].id}`, headers: jsonHeaders(sulStaff), payload: { unitId: "filial-sul" } })).json().error, "unit_move_not_allowed");

  // Back on the company link, the visitor keeps the unit picked; a unit's own link comes with it chosen.
  await pick("filial-sul");
  const again = await app.inject({ method: "POST", url: "/api/public/v1/sessions", headers: { cookie: customer }, payload: { tenantId: NS } });
  assert.deepEqual([again.statusCode, again.json().unit.id, again.json().unitChosen], [200, "filial-sul", true]);
  const direct = await app.inject({ method: "POST", url: "/api/public/v1/sessions", payload: { tenantId: NS, unitId: "filial-sul" }, remoteAddress: "10.0.14.8" });
  assert.deepEqual([direct.json().unit.id, direct.json().unitChosen], ["filial-sul", true]);
});

test("appearance: owners set color, welcome and logo; customer page and companies' sites read them", { skip }, async () => {
  const owner = cookiesOf(await login(OTHER, "nova-senha-123", "10.0.20.1"));
  assert.equal((await app.inject({ method: "PUT", url: "/api/v1/tenant/brand", payload: { color: "#ff0000" } })).statusCode, 401);
  assert.equal((await app.inject({ method: "PUT", url: "/api/v1/tenant/brand", headers: { cookie: owner }, payload: { color: "vermelho" } })).json().error, "invalid_color");
  assert.equal((await app.inject({ method: "PUT", url: "/api/v1/tenant/brand", headers: { cookie: owner }, payload: { color: "#FFCC00", welcome: "x".repeat(161) } })).json().error, "invalid_welcome");
  const saved = await app.inject({ method: "PUT", url: "/api/v1/tenant/brand", headers: { cookie: owner }, payload: { color: "#FFCC00", welcome: "  Olá!\nSomos a  Outra.  " } });
  assert.equal(saved.statusCode, 200, saved.body);
  assert.deepEqual(saved.json().brand, { color: "#ffcc00", welcome: "Olá! Somos a Outra.", logoUrl: null });

  // Logo: images only, served publicly with a new address for each version.
  const { headers, payload } = multipart(Buffer.from("not an image"));
  assert.equal((await app.inject({ method: "PUT", url: "/api/v1/tenant/logo", headers: { ...headers, cookie: owner }, payload })).statusCode, 415);
  const png = multipart(PNG_A);
  const uploaded = await app.inject({ method: "PUT", url: "/api/v1/tenant/logo", headers: { ...png.headers, cookie: owner }, payload: png.payload });
  assert.equal(uploaded.statusCode, 200, uploaded.body);
  const logoUrl: string = uploaded.json().brand.logoUrl;
  assert.match(logoUrl, /^\/api\/public\/v1\/tenants\/outra\/logo\?v=\d+$/);
  const logo = await app.inject({ method: "GET", url: logoUrl, headers: { origin: "https://site-da-empresa.com.br" } });
  assert.equal(logo.statusCode, 200);
  assert.equal(logo.headers["content-type"], "image/png");
  assert.match(String(logo.headers["cache-control"]), /immutable/);
  assert.deepEqual(logo.rawPayload, PNG_A);

  // The customer page gets the appearance with the session; the button on the company's site reads it from any origin.
  const session = await app.inject({ method: "POST", url: "/api/public/v1/sessions", payload: { tenantId: "outra" } });
  assert.deepEqual(session.json().tenant.brand, { color: "#ffcc00", welcome: "Olá! Somos a Outra.", logoUrl });
  assert.equal(session.json().tenant.notifyEmails, undefined);
  const brand = await app.inject({ method: "GET", url: "/api/public/v1/tenants/outra/brand", headers: { origin: "https://site-da-empresa.com.br" } });
  assert.equal(brand.statusCode, 200, brand.body);
  assert.equal(brand.headers["access-control-allow-origin"], "*");
  assert.equal(brand.json().color, "#ffcc00");
  // Other routes still refuse foreign origins.
  assert.equal((await app.inject({ method: "POST", url: "/api/public/v1/sessions", headers: { origin: "https://site-da-empresa.com.br" }, payload: { tenantId: "outra" } })).statusCode, 403);

  const removed = await app.inject({ method: "DELETE", url: "/api/v1/tenant/logo", headers: { cookie: owner } });
  assert.equal(removed.json().brand.logoUrl, null);
  assert.equal((await app.inject({ method: "GET", url: logoUrl })).statusCode, 404);
});

test("inside another company's site the customer session goes in a header, not in the blocked cookie", { skip }, async () => {
  const opened = await app.inject({ method: "POST", url: "/api/public/v1/sessions", payload: { tenantId: "demo-tenant", embed: true } });
  assert.equal(opened.statusCode, 201, opened.body);
  const token: string = opened.json().sessionToken;
  assert.match(token, /^[A-Za-z0-9_-]{40,}$/);
  // A normal page never sees the token: it stays in the HttpOnly cookie.
  assert.equal((await app.inject({ method: "POST", url: "/api/public/v1/sessions", payload: { tenantId: "demo-tenant" } })).json().sessionToken, undefined);
  // Opening again with the header keeps the same session.
  const again = await app.inject({ method: "POST", url: "/api/public/v1/sessions", headers: { "x-customer-session": token }, payload: { tenantId: "demo-tenant", embed: true } });
  assert.equal(again.statusCode, 200);
  assert.equal(again.json().sessionToken, token);
  // The whole flow works with the header alone, no cookie.
  const photos = [];
  for (const bytes of [PNG_A, PNG_B]) {
    const { headers, payload } = multipart(bytes);
    const upload = await app.inject({ method: "POST", url: "/api/public/v1/uploads", headers: { ...headers, "x-customer-session": token }, payload });
    assert.equal(upload.statusCode, 201, upload.body);
    photos.push({ assetId: upload.json().assetId, sha256: upload.json().sha256 });
  }
  const created = await app.inject({ method: "POST", url: "/api/public/v1/estimates", headers: { "x-customer-session": token }, payload: { consentAccepted: true, photos } });
  assert.equal(created.statusCode, 201, created.body);
  assert.equal((await app.inject({ method: "GET", url: `/api/public/v1/estimates/${created.json().estimateId}`, headers: { "x-customer-session": token } })).statusCode, 200);
  assert.equal((await app.inject({ method: "GET", url: `/api/public/v1/estimates/${created.json().estimateId}`, headers: { "x-customer-session": "x".repeat(43) } })).statusCode, 401);
});

test("comparar IA: the platform admin runs the same photos on each provider; nothing becomes an estimate", { skip }, async () => {
  await db.query("DELETE FROM rate_limits");
  const savedKey = process.env.ANTHROPIC_API_KEY;
  delete process.env.ANTHROPIC_API_KEY;
  try {
    const admin = cookiesOf(await login(OWNER, PASSWORD, "10.0.14.1"));
    const owner = cookiesOf(await login(REDE_OWNER, "Senha-forte-123", "10.0.14.2"));
    const compare = (payload: object, cookie = admin) => app.inject({ method: "POST", url: "/api/v1/admin/vision-compare", headers: jsonHeaders(cookie), payload });

    assert.equal((await app.inject({ method: "GET", url: "/api/v1/admin/vision-compare", headers: { cookie: owner } })).json().error, "platform_admin_required");
    const options = (await app.inject({ method: "GET", url: "/api/v1/admin/vision-compare", headers: { cookie: admin } })).json();
    assert.deepEqual(options.providers.map((p: { id: string }) => p.id), ["openai", "anthropic", "demo"]);
    const claude = options.providers.find((p: { id: string }) => p.id === "anthropic");
    assert.equal(claude.configured, false);
    assert.deepEqual(claude.models.map((m: { id: string }) => m.id), ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"]);
    assert.deepEqual(claude.models[0].price, [4, 20]);
    assert.deepEqual(options.providers[0].models[0], { id: "gpt-5.4-mini", price: [0.75, 4.5] });

    const photos = [];
    for (const bytes of [PNG_A, PNG_B]) {
      const { headers, payload } = multipart(bytes);
      const upload = await app.inject({ method: "POST", url: "/api/v1/uploads", headers: { ...headers, cookie: admin }, payload });
      assert.equal(upload.statusCode, 201, upload.body);
      photos.push({ assetId: upload.json().assetId, sha256: upload.json().sha256 });
    }
    const before = (await db.query("SELECT count(*)::int AS n FROM estimates")).rows[0].n;
    const run = await compare({ provider: "demo", photos });
    assert.equal(run.statusCode, 200, run.body);
    const body = run.json();
    assert.equal(body.provider, "demo");
    assert.equal(body.items.length, 4);
    assert.ok(body.totalVolumeM3 > 0 && body.floorAreaM2 > 0);
    assert.equal(body.unit.id, "matriz");
    assert.equal(typeof body.durationMs, "number");
    assert.equal(body.costUsd, null);
    assert.equal((await db.query("SELECT count(*)::int AS n FROM estimates")).rows[0].n, before);

    assert.equal((await compare({ provider: "demo", photos }, owner)).json().error, "platform_admin_required");
    const missing = await compare({ provider: "anthropic", model: "claude-haiku-5-5", photos });
    assert.equal(missing.statusCode, 409);
    assert.equal(missing.json().error, "anthropic_key_missing");
    assert.equal((await compare({ provider: "gemini", photos })).json().error, "invalid_provider");
    assert.equal((await compare({ provider: "demo", model: "Modelo X", photos })).json().error, "invalid_model");
    assert.equal((await compare({ provider: "demo", photos: [] })).json().error, "invalid_photos");
    assert.equal((await compare({ provider: "demo", photos: [{ ...photos[0], sha256: "0".repeat(64) }] })).json().error, "invalid_photo_reference");
  } finally {
    if (savedKey !== undefined) process.env.ANTHROPIC_API_KEY = savedKey;
  }
});

test("IA por empresa: the platform admin picks the AI of each company; a provider without a key is refused", { skip }, async () => {
  await db.query("DELETE FROM rate_limits");
  const saved = { openai: process.env.OPENAI_API_KEY, anthropic: process.env.ANTHROPIC_API_KEY };
  delete process.env.OPENAI_API_KEY; delete process.env.ANTHROPIC_API_KEY;
  try {
    const admin = cookiesOf(await login(OWNER, PASSWORD, "10.0.15.1"));
    const owner = cookiesOf(await login(REDE_OWNER, "Senha-forte-123", "10.0.15.2"));
    const setAi = (payload: object, id = REDE, cookie = admin) => app.inject({ method: "PUT", url: `/api/v1/admin/tenants/${id}/vision`, headers: jsonHeaders(cookie), payload });
    const overview = async () => (await app.inject({ method: "GET", url: "/api/v1/admin/tenants", headers: { cookie: admin } })).json().tenants.find((t: { id: string }) => t.id === REDE);

    assert.deepEqual((await overview()).vision, { provider: null, model: null });
    assert.equal((await setAi({ provider: "demo" }, REDE, owner)).json().error, "platform_admin_required");
    assert.equal((await setAi({ provider: "demo" }, "nao-existe")).statusCode, 404);
    assert.equal((await setAi({ provider: "gemini" })).json().error, "invalid_provider");
    const missing = await setAi({ provider: "anthropic", model: "claude-haiku-5-5" });
    assert.equal(missing.statusCode, 409);
    assert.equal(missing.json().error, "anthropic_key_missing");
    assert.equal((await setAi({ provider: "demo", model: "Modelo X" })).json().error, "invalid_model");

    process.env.ANTHROPIC_API_KEY = "sk-ant-test-not-real";
    const ok = await setAi({ provider: "anthropic", model: "claude-haiku-5-5" });
    assert.equal(ok.statusCode, 200, ok.body);
    assert.deepEqual((await overview()).vision, { provider: "anthropic", model: "claude-haiku-5-5" });
    assert.deepEqual((await db.query("SELECT vision_provider, vision_model FROM tenants WHERE id=$1", [REDE])).rows[0], { vision_provider: "anthropic", vision_model: "claude-haiku-5-5" });

    assert.deepEqual((await setAi({ provider: null })).json().vision, { provider: null, model: null });
    assert.deepEqual((await overview()).vision, { provider: null, model: null });
  } finally {
    if (saved.openai !== undefined) process.env.OPENAI_API_KEY = saved.openai;
    if (saved.anthropic !== undefined) process.env.ANTHROPIC_API_KEY = saved.anthropic; else delete process.env.ANTHROPIC_API_KEY;
  }
});
