import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describeDatabaseError, ownerEmails, postgresPoolConfig } from "../src/config.js";
import { SCHEMA_SQL } from "../src/schema.js";
import { app, closeServices, normalizeApiPath } from "../src/server.js";

after(() => app.close());

test("migrations/001_init.sql matches the schema applied at startup", async () => {
  const file = await readFile(new URL("../migrations/001_init.sql", import.meta.url), "utf8");
  assert.equal(file.trim(), SCHEMA_SQL.trim());
});

test("Supabase pooler URL: sslmode and integration params are removed, TLS stays on without CA verification", () => {
  const config = postgresPoolConfig("postgresql://postgres.ref:p%40ss@aws-0-sa-east-1.pooler.supabase.com:6543/postgres?sslmode=require&supa=base-pooler.x", undefined);
  assert.equal(config.connectionString, "postgresql://postgres.ref:p%40ss@aws-0-sa-east-1.pooler.supabase.com:6543/postgres");
  assert.deepEqual(config.ssl, { rejectUnauthorized: false });
});

test("CA certificate enables full verification; local and sslmode=disable use plain connections", () => {
  assert.deepEqual(postgresPoolConfig("postgres://u:p@db.example.com:5432/x", "-----BEGIN CERTIFICATE-----\\nabc").ssl,
    { ca: "-----BEGIN CERTIFICATE-----\nabc", rejectUnauthorized: true });
  assert.equal(postgresPoolConfig("postgres://u:p@127.0.0.1:5434/x", undefined).ssl, false);
  assert.equal(postgresPoolConfig("postgres://u:p@db.example.com/x?sslmode=disable", undefined).ssl, false);
  assert.throws(() => postgresPoolConfig("mysql://u:p@h/x", undefined), /postgresql/);
});

test("database errors become operator messages without secrets", () => {
  assert.equal(describeDatabaseError({ code: "28P01", message: 'password authentication failed for user "postgres.ref"' }).code, "database_auth_failed");
  assert.equal(describeDatabaseError({ code: "XX000", message: "Tenant or user not found" }).code, "database_user_not_found");
  assert.equal(describeDatabaseError({ code: "SELF_SIGNED_CERT_IN_CHAIN", message: "self-signed certificate in certificate chain" }).code, "database_tls_failed");
  assert.equal(describeDatabaseError({ code: "ENOTFOUND", message: "getaddrinfo ENOTFOUND host" }).code, "database_host_not_found");
});

test("routes answer with or without the /api prefix", async () => {
  assert.equal(normalizeApiPath("/healthz"), "/api/healthz");
  assert.equal(normalizeApiPath("/api/v1/meta?x=1"), "/api/v1/meta?x=1");
  for (const url of ["/api/healthz", "/healthz"]) {
    const response = await app.inject({ method: "GET", url });
    assert.equal(response.statusCode, 200, url);
    assert.equal(response.json().status, "ok");
  }
  const meta = await app.inject({ method: "GET", url: "/api/v1/meta" });
  assert.equal(meta.statusCode, 200);
  assert.deepEqual(meta.json().allowedImageTypes, ["image/jpeg", "image/png", "image/webp"]);
});

test("same-origin browser calls are accepted on any host; unknown origins are refused", async () => {
  const same = await app.inject({ method: "GET", url: "/api/healthz", headers: { origin: "https://boxly.example.com", host: "boxly.example.com" } });
  assert.equal(same.statusCode, 200);
  const foreign = await app.inject({ method: "GET", url: "/api/healthz", headers: { origin: "https://evil.example", host: "boxly.example.com" } });
  assert.equal(foreign.statusCode, 403);
  const listed = await app.inject({ method: "GET", url: "/api/healthz", headers: { origin: "http://localhost:5173", host: "127.0.0.1:4100" } });
  assert.equal(listed.statusCode, 200);
  assert.equal(listed.headers["access-control-allow-origin"], "http://localhost:5173");
});

test("cleanup requires the cron secret", async () => {
  const response = await app.inject({ method: "GET", url: "/api/internal/cleanup" });
  assert.equal(response.statusCode, 401);
});

test("errors are answered in Portuguese, including framework errors", async () => {
  const notFound = await app.inject({ method: "GET", url: "/api/nao-existe" });
  assert.equal(notFound.statusCode, 404);
  assert.equal(notFound.json().message, "Endereço não encontrado na API.");
  const badJson = await app.inject({ method: "PUT", url: "/api/v1/boxes", headers: { "content-type": "application/json" }, payload: "{" });
  assert.equal(badJson.statusCode, 400);
  assert.equal(badJson.json().message, "Requisição inválida. Confira os dados enviados.");
  const signedOut = await app.inject({ method: "POST", url: "/api/v1/uploads" });
  assert.equal(signedOut.statusCode, 401);
  assert.equal(signedOut.json().message, "Entre com seu e-mail e senha para continuar.");
  const noCustomerSession = await app.inject({ method: "GET", url: "/api/public/v1/estimates/abc" });
  assert.equal(noCustomerSession.statusCode, 401);
  assert.equal(noCustomerSession.json().message, "Sessão de atendimento não encontrada. Recarregue a página para começar de novo.");
  const badLogin = await app.inject({ method: "POST", url: "/api/v1/auth/login", payload: { email: "x" } });
  assert.equal(badLogin.statusCode, 400);
  assert.equal(badLogin.json().message, "Informe e-mail e senha.");
});

test("operator data and customer flows need a session; health and metadata stay public", async () => {
  for (const url of ["/api/v1/boxes", "/api/v1/estimates", "/api/v1/auth/session", "/api/v1/estimates/00000000-0000-0000-0000-000000000000/audit"]) {
    assert.equal((await app.inject({ method: "GET", url })).statusCode, 401, url);
  }
  for (const [method, url] of [["POST", "/api/public/v1/uploads"], ["POST", "/api/public/v1/estimates"], ["PUT", "/api/public/v1/estimates/x/review"]] as const) {
    assert.equal((await app.inject({ method, url, payload: {} })).statusCode, 401, url);
  }
  assert.equal((await app.inject({ method: "GET", url: "/api/public/v1/meta" })).statusCode, 200);
  const logout = await app.inject({ method: "POST", url: "/api/v1/auth/logout" });
  assert.equal(logout.statusCode, 200);
  assert.ok(([] as string[]).concat(logout.headers["set-cookie"] ?? []).every((cookie) => cookie.includes("Max-Age=0")));
});

test("OWNER_EMAILS accepts commas, spaces, quotes and mixed case", () => {
  const previous = process.env.OWNER_EMAILS;
  process.env.OWNER_EMAILS = ' "Contato@Empresa.com.br", <ana@empresa.com.br>; joao@empresa.com.br nao-e-email ';
  try {
    assert.deepEqual(ownerEmails(), ["contato@empresa.com.br", "ana@empresa.com.br", "joao@empresa.com.br"]);
  } finally {
    if (previous === undefined) delete process.env.OWNER_EMAILS; else process.env.OWNER_EMAILS = previous;
  }
});

test("a key pasted into VISION_PROVIDER is never shown by /readyz or /meta", async () => {
  const previous = process.env.VISION_PROVIDER;
  const pasted = "sk-proj-" + "FAKEKEYFOR".repeat(6);
  process.env.VISION_PROVIDER = pasted;
  try {
    const ready = await app.inject({ method: "GET", url: "/api/readyz" });
    assert.equal(ready.statusCode, 503);
    assert.equal(ready.json().error.code, "vision_provider_invalid");
    assert.match(ready.json().error.message, /recebeu uma chave de API/);
    assert.equal(ready.json().config.visionProvider, "invalid");
    for (const url of ["/api/public/v1/meta", "/api/v1/meta"]) {
      const meta = await app.inject({ method: "GET", url });
      assert.equal(meta.json().visionProvider, "invalid");
      assert.ok(!meta.body.toLowerCase().includes("fakekeyfor"), url);
    }
    assert.ok(!ready.body.toLowerCase().includes("fakekeyfor"));
    // A plain typo gets the plain message.
    await closeServices();
    process.env.VISION_PROVIDER = "opneai";
    assert.match((await app.inject({ method: "GET", url: "/api/readyz" })).json().error.message, /deve ser "demo", "openai" ou "anthropic"/);
  } finally {
    if (previous === undefined) delete process.env.VISION_PROVIDER; else process.env.VISION_PROVIDER = previous;
    await closeServices();
  }
});

test("VISION_PROVIDER=anthropic without a key is reported by /readyz; /meta names the provider", async () => {
  const previous = { provider: process.env.VISION_PROVIDER, key: process.env.ANTHROPIC_API_KEY };
  process.env.VISION_PROVIDER = "anthropic";
  delete process.env.ANTHROPIC_API_KEY;
  try {
    const ready = await app.inject({ method: "GET", url: "/api/readyz" });
    assert.equal(ready.statusCode, 503);
    assert.equal(ready.json().error.code, "anthropic_key_missing");
    assert.equal(ready.json().config.anthropicKey, false);
    const meta = await app.inject({ method: "GET", url: "/api/public/v1/meta" });
    assert.equal(meta.json().visionProvider, "anthropic");
  } finally {
    if (previous.provider === undefined) delete process.env.VISION_PROVIDER; else process.env.VISION_PROVIDER = previous.provider;
    if (previous.key !== undefined) process.env.ANTHROPIC_API_KEY = previous.key;
    await closeServices();
  }
});

test("cost estimate: known models, dated names and unknown ones", async () => {
  const { visionCostUsd, visionPrice } = await import("@espaco/vision-provider/pricing.js");
  assert.deepEqual(visionPrice("gpt-5.4-mini-2026-03-17"), [0.75, 4.5]);
  assert.equal(visionPrice("gpt-5.4-minimal"), undefined);
  assert.equal(visionCostUsd("claude-opus-5-5", 10_000, 2_000), 0.08);
  assert.equal(visionCostUsd("modelo-novo", 10_000, 2_000), null);
  assert.equal(visionCostUsd("claude-haiku-5-5", undefined, 10), null);
});

test("each company's estimates go to the AI chosen for it; a choice without a key falls back to the default", async () => {
  const { visionFor } = await import("../src/server.js");
  const made: string[] = [];
  const fallback = { providerName: "openai", analyze: async () => { throw new Error("unused"); } };
  let chosen: { provider: string | null; model: string | null } | undefined = { provider: "anthropic", model: "claude-haiku-5-5" };
  const services = {
    vision: fallback,
    store: { getVision: async () => chosen },
    makeVision: (provider: string, model: string, key: string | undefined) => { made.push(provider + "|" + model + "|" + (key ? "key" : "-")); return { providerName: provider, analyze: fallback.analyze }; },
  } as never;
  const saved = process.env.ANTHROPIC_API_KEY;
  try {
    process.env.ANTHROPIC_API_KEY = "sk-ant-test-not-real";
    assert.equal((await visionFor(services, "empresa")).providerName, "anthropic");
    assert.deepEqual(made, ["anthropic|claude-haiku-5-5|key"]);
    chosen = { provider: "anthropic", model: null };
    await visionFor(services, "empresa");
    assert.equal(made.at(-1), "anthropic|claude-opus-5-5|key");
    delete process.env.ANTHROPIC_API_KEY;
    assert.equal(await visionFor(services, "empresa"), fallback);
    chosen = { provider: null, model: null };
    assert.equal(await visionFor(services, "empresa"), fallback);
    assert.equal(made.length, 2);
  } finally {
    if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved;
  }
});
