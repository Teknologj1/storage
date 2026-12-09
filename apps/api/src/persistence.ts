import { Pool, type PoolConfig } from "pg";
import type { AuditEvent, AuditRepository } from "@espaco/audit";
import type { EstimateResult, StorageBox, VisionAnalysis } from "@espaco/estimation";

export interface ImageAssetRecord {
  assetId: string; tenantId: string; sha256: string; mimeType: string; byteSize: number; storagePath: string;
  /** Set when a customer uploaded the image through the public page. */
  customerSessionId?: string | null;
}
export interface Membership { tenantId: string; tenantName: string; role: "owner" | "operator" }
export interface TeamMember { email: string; role: Membership["role"]; userId: string | undefined; createdAt: string }
export interface EstimateRecord { tenantId: string; customerSessionId: string | null; analysis: VisionAnalysis; result: EstimateResult }
const ASSET_COLUMNS = "id,tenant_id,sha256,mime_type,byte_size,storage_path,customer_session_id";
const toAsset = (row: Record<string, any>): ImageAssetRecord => ({
  assetId: row.id, tenantId: row.tenant_id, sha256: String(row.sha256).trim(), mimeType: row.mime_type,
  byteSize: Number(row.byte_size), storagePath: row.storage_path, customerSessionId: row.customer_session_id ?? null,
});
// Arbitrary constant key that serializes concurrent schema setup across cold starts.
const SCHEMA_LOCK_KEY = 4_100_2026;

export class PostgresStore implements AuditRepository {
  private readonly pool: Pool;
  constructor(config: PoolConfig, options: { serverless: boolean }) {
    this.pool = new Pool({
      ...config,
      // Serverless functions should use the Supabase transaction pooler with a small pool.
      max: options.serverless ? 2 : 10,
      idleTimeoutMillis: 10_000,
      connectionTimeoutMillis: 8_000,
    });
    // An idle client can be dropped by the pooler; without this listener the error would crash the process.
    this.pool.on("error", () => undefined);
  }

  async migrate(schema: string): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock($1)", [SCHEMA_LOCK_KEY]);
      await client.query(schema);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK").catch(() => undefined);
      throw error;
    } finally { client.release(); }
  }
  async ping(): Promise<void> { await this.pool.query("SELECT 1"); }
  async close(): Promise<void> { await this.pool.end(); }
  async ensureTenant(tenantId: string, name: string): Promise<void> {
    await this.pool.query("INSERT INTO tenants(id,name) VALUES($1,$2) ON CONFLICT(id) DO UPDATE SET name=COALESCE(tenants.name, EXCLUDED.name)", [tenantId, name]);
  }
  async getTenant(tenantId: string): Promise<{ id: string; name: string } | undefined> {
    const r = await this.pool.query("SELECT id, COALESCE(name, id) AS name FROM tenants WHERE id=$1", [tenantId]);
    return r.rows[0] ? { id: r.rows[0].id, name: r.rows[0].name } : undefined;
  }
  async ensureMember(tenantId: string, email: string, role: Membership["role"]): Promise<void> {
    await this.pool.query("INSERT INTO tenant_members(tenant_id,email,role) VALUES($1,$2,$3) ON CONFLICT DO NOTHING", [tenantId, email, role]);
  }
  async listMemberships(email: string): Promise<Membership[]> {
    const r = await this.pool.query(
      "SELECT m.tenant_id, COALESCE(t.name, t.id) AS name, m.role FROM tenant_members m JOIN tenants t ON t.id=m.tenant_id WHERE m.email=$1 ORDER BY m.created_at, m.tenant_id",
      [email],
    );
    return r.rows.map((row) => ({ tenantId: row.tenant_id, tenantName: row.name, role: row.role }));
  }

  // Team of an operation (Equipe menu).
  async listMembers(tenantId: string): Promise<TeamMember[]> {
    const r = await this.pool.query("SELECT email, role, user_id, created_at FROM tenant_members WHERE tenant_id=$1 ORDER BY role DESC, created_at, email", [tenantId]);
    return r.rows.map(toMember);
  }
  async getMember(tenantId: string, email: string): Promise<TeamMember | undefined> {
    const r = await this.pool.query("SELECT email, role, user_id, created_at FROM tenant_members WHERE tenant_id=$1 AND email=$2", [tenantId, email]);
    return r.rows[0] ? toMember(r.rows[0]) : undefined;
  }
  /** False when the e-mail is already in the team. */
  async addMember(tenantId: string, email: string, role: Membership["role"], userId: string | undefined): Promise<boolean> {
    const r = await this.pool.query("INSERT INTO tenant_members(tenant_id,email,role,user_id) VALUES($1,$2,$3,$4) ON CONFLICT DO NOTHING", [tenantId, email, role, userId ?? null]);
    return (r.rowCount ?? 0) > 0;
  }
  async setMemberRole(tenantId: string, email: string, role: Membership["role"]): Promise<void> {
    await this.pool.query("UPDATE tenant_members SET role=$3 WHERE tenant_id=$1 AND email=$2", [tenantId, email, role]);
  }
  async removeMember(tenantId: string, email: string): Promise<void> {
    await this.pool.query("DELETE FROM tenant_members WHERE tenant_id=$1 AND email=$2", [tenantId, email]);
  }
  async countOwners(tenantId: string): Promise<number> {
    const r = await this.pool.query("SELECT count(*)::int AS n FROM tenant_members WHERE tenant_id=$1 AND role='owner'", [tenantId]);
    return r.rows[0].n;
  }
  /** Remembers the Auth account behind an e-mail (needed to reset its password). */
  async linkUserId(email: string, userId: string): Promise<void> {
    await this.pool.query("UPDATE tenant_members SET user_id=$2 WHERE email=$1 AND user_id IS DISTINCT FROM $2", [email, userId]);
  }

  // Customer sessions (public estimate page). Only the SHA-256 of the cookie token is stored.
  async createCustomerSession(input: { id: string; tenantId: string; tokenHash: string; expiresAt: Date }): Promise<void> {
    await this.pool.query("INSERT INTO customer_sessions(id,tenant_id,token_hash,expires_at) VALUES($1,$2,$3,$4)", [input.id, input.tenantId, input.tokenHash, input.expiresAt]);
  }
  async getCustomerSession(tokenHash: string): Promise<{ sessionId: string; tenantId: string; expiresAt: string } | undefined> {
    const r = await this.pool.query("SELECT id, tenant_id, expires_at FROM customer_sessions WHERE token_hash=$1 AND expires_at > now()", [tokenHash]);
    const row = r.rows[0];
    return row ? { sessionId: row.id, tenantId: row.tenant_id, expiresAt: new Date(row.expires_at).toISOString() } : undefined;
  }

  /** Counts one hit in the current fixed window and returns the total for that window. */
  async hit(bucket: string, windowSeconds: number): Promise<number> {
    const r = await this.pool.query(
      `INSERT INTO rate_limits(bucket,window_start,hits) VALUES($1, to_timestamp(floor(extract(epoch FROM now()) / $2) * $2), 1)
       ON CONFLICT (bucket, window_start) DO UPDATE SET hits = rate_limits.hits + 1 RETURNING hits`,
      [bucket, windowSeconds],
    );
    return Number(r.rows[0].hits);
  }
  /** Removes expired customer sessions and old rate-limit windows. */
  async pruneAccessRecords(): Promise<{ sessions: number; rateLimits: number }> {
    const sessions = await this.pool.query("DELETE FROM customer_sessions WHERE expires_at < now() - interval '1 day'");
    const limits = await this.pool.query("DELETE FROM rate_limits WHERE window_start < now() - interval '2 days'");
    return { sessions: sessions.rowCount ?? 0, rateLimits: limits.rowCount ?? 0 };
  }

  async getBoxes(tenantId: string): Promise<StorageBox[]> {
    const result = await this.pool.query("SELECT box FROM storage_boxes WHERE tenant_id=$1 ORDER BY box_id", [tenantId]);
    return result.rows.map((row) => row.box as StorageBox);
  }
  async saveBoxes(tenantId: string, boxes: StorageBox[]): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM storage_boxes WHERE tenant_id=$1", [tenantId]);
      for (const box of boxes) await client.query(
        "INSERT INTO storage_boxes(tenant_id,box_id,box) VALUES($1,$2,$3::jsonb)",
        [tenantId, box.id, JSON.stringify(box)],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
  }
  async addAsset(asset: ImageAssetRecord): Promise<void> {
    await this.pool.query(
      "INSERT INTO image_assets(id,tenant_id,sha256,mime_type,byte_size,storage_path,customer_session_id) VALUES($1,$2,$3,$4,$5,$6,$7)",
      [asset.assetId, asset.tenantId, asset.sha256, asset.mimeType, asset.byteSize, asset.storagePath, asset.customerSessionId ?? null],
    );
  }
  async getAsset(tenantId: string, assetId: string): Promise<ImageAssetRecord | undefined> {
    const result = await this.pool.query(`SELECT ${ASSET_COLUMNS} FROM image_assets WHERE tenant_id=$1 AND id=$2`, [tenantId, assetId]);
    return result.rows[0] ? toAsset(result.rows[0]) : undefined;
  }
  async listExpiredAssets(): Promise<ImageAssetRecord[]> {
    const r = await this.pool.query(`SELECT ${ASSET_COLUMNS} FROM image_assets WHERE expires_at <= now() LIMIT 500`);
    return r.rows.map(toAsset);
  }
  async deleteAsset(assetId: string): Promise<void> { await this.pool.query("DELETE FROM image_assets WHERE id=$1", [assetId]); }
  async createEstimate(input: { estimateId: string; tenantId: string; customerSessionId: string | null; analysis: VisionAnalysis; result: EstimateResult }): Promise<void> {
    await this.pool.query(
      "INSERT INTO estimates(id,tenant_id,customer_session_id,status,analysis,result) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb)",
      [input.estimateId, input.tenantId, input.customerSessionId, input.result.status, JSON.stringify(input.analysis), JSON.stringify(input.result)],
    );
  }
  async updateEstimate(estimateId: string, analysis: VisionAnalysis, result: EstimateResult): Promise<void> {
    await this.pool.query(
      "UPDATE estimates SET status=$2,analysis=$3::jsonb,result=$4::jsonb WHERE id=$1",
      [estimateId, result.status, JSON.stringify(analysis), JSON.stringify(result)],
    );
  }
  /** Only returns the estimate when it belongs to the tenant. */
  async getEstimate(tenantId: string, estimateId: string): Promise<EstimateRecord | undefined> {
    const r = await this.pool.query("SELECT tenant_id,customer_session_id,analysis,result FROM estimates WHERE id=$1 AND tenant_id=$2", [estimateId, tenantId]);
    const row = r.rows[0];
    return row ? { tenantId: row.tenant_id, customerSessionId: row.customer_session_id ?? null, analysis: row.analysis as VisionAnalysis, result: row.result as EstimateResult } : undefined;
  }
  async countEstimatesSince(tenantId: string, hours: number): Promise<number> {
    const r = await this.pool.query("SELECT count(*)::int AS n FROM estimates WHERE tenant_id=$1 AND created_at > now() - make_interval(hours => $2)", [tenantId, hours]);
    return Number(r.rows[0].n);
  }
  async listEstimates(tenantId: string): Promise<EstimateResult[]> {
    const r = await this.pool.query("SELECT result FROM estimates WHERE tenant_id=$1 ORDER BY created_at DESC LIMIT 200", [tenantId]);
    return r.rows.map((row) => row.result as EstimateResult);
  }
  async append(event: AuditEvent): Promise<void> {
    await this.pool.query(
      "INSERT INTO audit_events(event_id,estimate_id,tenant_id,event_type,occurred_at,actor,payload) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb)",
      [event.eventId, event.estimateId, event.tenantId, event.type, event.occurredAt, event.actor, JSON.stringify(event.payload)],
    );
  }
  async listByEstimate(estimateId: string, tenantId?: string): Promise<AuditEvent[]> {
    const r = await this.pool.query(
      "SELECT event_id,estimate_id,tenant_id,event_type,occurred_at,actor,payload FROM audit_events WHERE estimate_id=$1 AND ($2::text IS NULL OR tenant_id=$2) ORDER BY occurred_at,event_id",
      [estimateId, tenantId ?? null],
    );
    return r.rows.map((row) => ({
      eventId: row.event_id, estimateId: row.estimate_id, tenantId: row.tenant_id,
      type: row.event_type, occurredAt: new Date(row.occurred_at).toISOString(), actor: row.actor, payload: row.payload,
    })) as AuditEvent[];
  }
}

function toMember(row: { email: string; role: Membership["role"]; user_id: string | null; created_at: Date }): TeamMember {
  return { email: row.email, role: row.role, userId: row.user_id ?? undefined, createdAt: new Date(row.created_at).toISOString() };
}
