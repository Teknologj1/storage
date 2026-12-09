import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { HttpError, LocalAuthProvider, SupabaseAuthProvider, jwtSecondsLeft, parseCookies, serializeCookie } from "../src/auth.js";
import { StartupError } from "../src/config.js";

const jwt = (exp: number) => ["e30", Buffer.from(JSON.stringify({ exp })).toString("base64url"), "sig"].join(".");
const VALID = jwt(Math.floor(Date.now() / 1000) + 3600);
const calls: string[] = [];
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
      if (req.headers.apikey !== "sb_publishable_teste") return send(401, { message: "Invalid API key" });
      const input = body ? JSON.parse(body) : {};
      const session = { access_token: VALID, refresh_token: "rt-novo", expires_in: 3600, user: { id: "u1", email: "Dona@Boxly.test" } };
      if (req.url === "/auth/v1/token?grant_type=password") {
        if (input.email === "nova@boxly.test") return send(400, { error_code: "email_not_confirmed", msg: "Email not confirmed" });
        return input.password === "certa" ? send(200, session) : send(400, { error_code: "invalid_credentials", msg: "Invalid login credentials" });
      }
      if (req.url === "/auth/v1/token?grant_type=refresh_token") return input.refresh_token === "rt-valido" ? send(200, session) : send(400, { error_code: "refresh_token_not_found" });
      if (req.url === "/auth/v1/user") return req.headers.authorization === `Bearer ${VALID}` ? send(200, { id: "u1", email: "dona@boxly.test" }) : send(401, { msg: "invalid JWT" });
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
