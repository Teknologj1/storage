import { test, after } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { describeDatabaseError, postgresPoolConfig } from "../src/config.js";
import { SCHEMA_SQL } from "../src/schema.js";
import { app, normalizeApiPath } from "../src/server.js";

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
  const badTenant = await app.inject({ method: "POST", url: "/api/v1/uploads" });
  assert.equal(badTenant.json().message, "Identificação da operação (tenantId) ausente ou inválida.");
  const badId = await app.inject({ method: "GET", url: "/api/v1/estimates/abc" });
  assert.equal(badId.json().message, "Estimativa não encontrada.");
});
