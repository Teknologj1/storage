import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { HttpError, LocalAuthProvider, SupabaseAuthProvider, jwtSecondsLeft, parseCookies, serializeCookie, temporaryPassword } from "../src/auth.js";
import { StartupError } from "../src/config.js";

const jwt = (exp: number) => ["e30", Buffer.from(JSON.stringify({ exp })).toString("base64url"), "sig"].join(".");
const VALID = jwt(Math.floor(Date.now() / 1000) + 3600);
const calls: string[] = [];
const adminBodies: unknown[] = [];
/** app_metadata flag the mock reports for user u1 (set by the admin API). */
let temporaryFlag = false;
let server: Server;
let base = "";

// Minimal stand-in for Supabase Auth (GoTrue).
before(async () => {
  server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => { body += chunk; });
    req.on("end", () => {
      calls.push(`${req.method} ${req.url} apikey=${req.headers.apikey}`);
      const send = (status: number, data: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(data)); };
      const input = body ? JSON.parse(body) : {};
      if (req.url?.startsWith("/auth/v1/admin/")) {
        const legacy = req.headers.apikey === "eyJ.service.role" && req.headers.authorization === "Bearer eyJ.service.role";
        if (req.headers.apikey !== "sb_secret_teste" && !legacy) return send(401, { message: "Invalid API key" });
        if (legacy) return send(200, { users: [] });
        if (req.method === "POST" && req.url === "/auth/v1/admin/users") {
          adminBodies.push(input);
          return input.email === "existe@boxly.test"
            ? send(422, { code: 422, error_code: "email_exists", msg: "A user with this email address has already been registered" })
            : send(200, { id: "u-novo", email: input.email });
        }
        if (req.method === "PUT" && req.url === "/auth/v1/admin/users/u1") {
          adminBodies.push(input);
          if (input.password.length < 6) return send(422, { error_code: "weak_password", msg: "Password should be at least 6 characters." });
          temporaryFlag = input.app_metadata?.boxly_temporary_password === true;
          return send(200, { id: "u1" });
        }
        if (req.method === "PUT") return send(404, { error_code: "user_not_found" });
        if (req.method === "GET" && req.url === "/auth/v1/admin/users?page=1&per_page=200") {
          return send(200, { users: [{ id: "u-existe", email: "Existe@Boxly.test" }, { id: "u1", email: "dona@boxly.test" }] });
        }
        return send(404, {});
      }
      if (req.headers.apikey !== "sb_publishable_teste") return send(401, { message: "Invalid API key" });
      const session = { access_token: VALID, refresh_token: "rt-novo", expires_in: 3600, user: { id: "u1", email: "Dona@Boxly.test" } };
      if (req.url === "/auth/v1/token?grant_type=password") {
        if (input.email === "nova@boxly.test") return send(400, { error_code: "email_not_confirmed", msg: "Email not confirmed" });
        return input.password === "certa" ? send(200, session) : send(400, { error_code: "invalid_credentials", msg: "Invalid login credentials" });
      }
      if (req.url === "/auth/v1/token?grant_type=refresh_token") return input.refresh_token === "rt-valido" ? send(200, session) : send(400, { error_code: "refresh_token_not_found" });
      if (req.url === "/auth/v1/user") return req.headers.authorization === `Bearer ${VALID}` ? send(200, { id: "u1", email: "dona@boxly.test", app_metadata: { provider: "email", boxly_temporary_password: temporaryFlag } }) : send(401, { msg: "invalid JWT" });
      if (req.url === "/auth/v1/logout?scope=local") return send(204, {});
      send(404, {});
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => new Promise<void>((resolve) => server.close(() => resolve())));

test("cookies are parsed and written as HttpOnly, SameSite=Lax under /api", () => {
  assert.deepEqual(parseCookies("a=1; boxly_at=x%3Dy; a=2; bad"), { a: "1", boxly_at: "x=y" });
  assert.equal(serializeCookie("boxly_at", "v=1", { maxAge: 60.7, secure: true }), "boxly_at=v%3D1; Path=/api; Max-Age=60; HttpOnly; SameSite=Lax; Secure");
  assert.equal(serializeCookie("boxly_at", "", { maxAge: 0, secure: false }), "boxly_at=; Path=/api; Max-Age=0; HttpOnly; SameSite=Lax");
});

test("JWT expiry is read without verifying the token", () => {
  assert.ok((jwtSecondsLeft(VALID) ?? 0) > 3500);
  assert.ok((jwtSecondsLeft(jwt(1)) ?? 0) < 0);
  assert.equal(jwtSecondsLeft("opaco"), undefined);
});

test("Supabase Auth: password login, user check (cached), refresh and logout", async () => {
  const auth = new SupabaseAuthProvider(base + "/qualquer/caminho", "sb_publishable_teste");
  const session = await auth.signIn("dona@boxly.test", "certa");
  assert.equal(session?.user.email, "dona@boxly.test");
  assert.equal(session?.refreshToken, "rt-novo");
  assert.equal(await auth.signIn("dona@boxly.test", "errada"), undefined);
  await assert.rejects(auth.signIn("nova@boxly.test", "certa"), (error: unknown) => error instanceof HttpError && error.code === "email_not_confirmed");

  calls.length = 0;
  assert.equal((await auth.getUser(VALID))?.id, "u1");
  assert.equal(calls.length, 0, "the token from the login is already known");
  assert.equal(await auth.getUser("outro-token"), undefined);
  assert.equal(calls.length, 1);

  assert.equal((await auth.refresh("rt-valido"))?.accessToken, VALID);
  assert.equal(await auth.refresh("rt-usado"), undefined);
  await auth.signOut(VALID);
  assert.ok(calls.includes("POST /auth/v1/logout?scope=local apikey=sb_publishable_teste"));
});

test("Supabase Auth: a rejected key or an unreachable host is a configuration error", async () => {
  const wrongKey = new SupabaseAuthProvider(base, "sb_publishable_errada");
  await assert.rejects(wrongKey.signIn("dona@boxly.test", "certa"), (error: unknown) => error instanceof StartupError && error.code === "auth_key_rejected");
  const offline = new SupabaseAuthProvider("http://127.0.0.1:9", "sb_publishable_teste");
  await assert.rejects(offline.getUser("x"), (error: unknown) => error instanceof StartupError && error.code === "auth_unreachable");
  assert.throws(() => new SupabaseAuthProvider("nao-é-url", "k"), StartupError);
});

test("local login (development only) needs LOCAL_AUTH_PASSWORD", async () => {
  await assert.rejects(new LocalAuthProvider(undefined).signIn("a@b.co", "x"), (error: unknown) => error instanceof HttpError && error.statusCode === 503);
  const auth = new LocalAuthProvider("segredo");
  assert.equal(await auth.signIn("a@b.co", "errado"), undefined);
  const session = await auth.signIn(" A@B.co ", "segredo");
  assert.equal(session?.user.email, "a@b.co");
  assert.equal((await auth.getUser(session!.accessToken))?.email, "a@b.co");
  assert.equal(await auth.getUser(session!.refreshToken), undefined, "a refresh token is not an access token");
  const renewed = await auth.refresh(session!.refreshToken);
  assert.ok(renewed);
  assert.equal(await auth.getUser(session!.accessToken), undefined, "the old pair is gone after a refresh");
  await auth.signOut(renewed!.accessToken);
  assert.equal(await auth.refresh(renewed!.refreshToken), undefined, "logout also ends the refresh token");
});

test("temporary passwords are easy to read aloud and hard to guess", () => {
  const seen = new Set<string>();
  for (let i = 0; i < 200; i++) {
    const value = temporaryPassword();
    assert.match(value, /^[A-Za-z0-9]{4}-[A-Za-z0-9]{4}-[A-Za-z0-9]{4}$/);
    assert.ok(/[a-z]/.test(value) && /[A-Z]/.test(value) && /[0-9]/.test(value));
    assert.doesNotMatch(value, /[0O1lI]/, "no look-alike characters");
    seen.add(value);
  }
  assert.equal(seen.size, 200);
});

test("Supabase Auth admin: creates confirmed accounts, sets passwords and finds users", async () => {
  const auth = new SupabaseAuthProvider(base, "sb_publishable_teste", "sb_secret_teste");
  assert.equal(new SupabaseAuthProvider(base, "sb_publishable_teste").admin, undefined, "no admin without the secret key");
  const admin = auth.admin!;
  adminBodies.length = 0;
  assert.deepEqual(await admin.createUser("nova@boxly.test", "Abcd-Efgh-2345"), { id: "u-novo" });
  assert.deepEqual(adminBodies[0], { email: "nova@boxly.test", password: "Abcd-Efgh-2345", email_confirm: true, app_metadata: { boxly_temporary_password: true } });
  assert.equal(await admin.createUser("existe@boxly.test", "Abcd-Efgh-2345"), undefined, "an existing account keeps its password");
  assert.equal(await admin.findUserId(" EXISTE@boxly.test"), "u-existe");
  assert.equal(await admin.findUserId("ninguem@boxly.test"), undefined);

  // The flag from app_metadata reaches the session, and a change is seen at once (the cached check is dropped).
  temporaryFlag = false;
  const session = await auth.signIn("dona@boxly.test", "certa");
  assert.equal(session?.user.mustChangePassword, false);
  await admin.setPassword("u1", "Wxyz-Abcd-6789", true);
  assert.equal((await auth.getUser(VALID))?.mustChangePassword, true);
  await admin.setPassword("u1", "minha-senha-1", false);
  assert.equal((await auth.getUser(VALID))?.mustChangePassword, false);
  await assert.rejects(admin.setPassword("u1", "123", false), (error: unknown) => error instanceof HttpError && error.code === "weak_password");
  await assert.rejects(admin.setPassword("ausente", "minha-senha-1", false), (error: unknown) => error instanceof HttpError && error.statusCode === 404);

  const wrong = new SupabaseAuthProvider(base, "sb_publishable_teste", "sb_secret_errada").admin!;
  await assert.rejects(wrong.findUserId("a@b.co"), (error: unknown) => error instanceof StartupError && error.code === "auth_admin_rejected");
  const legacy = new SupabaseAuthProvider(base, "sb_publishable_teste", "eyJ.service.role").admin!;
  assert.equal(await legacy.findUserId("a@b.co"), undefined, "a legacy service_role key also goes in Authorization");
});

test("local accounts (development): temporary password, own password, existing e-mails kept", async () => {
  const auth = new LocalAuthProvider("segredo");
  await auth.signIn("ja@b.co", "segredo");
  assert.equal(await auth.admin.createUser("ja@b.co", "Temp-0000-Aa11"), undefined, "already signed in: keeps the shared password");
  const created = await auth.admin.createUser("nova@b.co", "Temp-0000-Aa11");
  assert.ok(created);
  assert.equal(await auth.signIn("nova@b.co", "segredo"), undefined);
  const first = await auth.signIn("nova@b.co", "Temp-0000-Aa11");
  assert.equal(first?.user.mustChangePassword, true);
  await auth.admin.setPassword(created!.id, "minha-senha-1", false);
  assert.equal((await auth.getUser(first!.accessToken))?.mustChangePassword, false);
  assert.equal(await auth.signIn("nova@b.co", "Temp-0000-Aa11"), undefined);
  assert.equal((await auth.signIn("nova@b.co", "minha-senha-1"))?.user.mustChangePassword, false);
});
