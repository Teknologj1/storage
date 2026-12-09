import { Pool, type PoolConfig } from "pg";
import type { AuditEvent, AuditRepository } from "@espaco/audit";
import type { EstimateResult, StorageBox, VisionAnalysis } from "@espaco/estimation";

export interface ImageAssetRecord {
  assetId: string; tenantId: string; sha256: string; mimeType: string; byteSize: number; storagePath: string;
}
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
  async ensureTenant(tenantId: string): Promise<void> {
    await this.pool.query("INSERT INTO tenants(id) VALUES($1) ON CONFLICT(id) DO NOTHING", [tenantId]);
  }
  async getBoxes(tenantId: string): Promise<StorageBox[]> {
    await this.ensureTenant(tenantId);
    const result = await this.pool.query("SELECT box FROM storage_boxes WHERE tenant_id=$1 ORDER BY box_id", [tenantId]);
    return result.rows.map((row) => row.box as StorageBox);
  }
  async saveBoxes(tenantId: string, boxes: StorageBox[]): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("INSERT INTO tenants(id) VALUES($1) ON CONFLICT(id) DO NOTHING", [tenantId]);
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
    await this.ensureTenant(asset.tenantId);
    await this.pool.query(
      "INSERT INTO image_assets(id,tenant_id,sha256,mime_type,byte_size,storage_path) VALUES($1,$2,$3,$4,$5,$6)",
      [asset.assetId, asset.tenantId, asset.sha256, asset.mimeType, asset.byteSize, asset.storagePath],
    );
  }
  async getAsset(tenantId: string, assetId: string): Promise<ImageAssetRecord | undefined> {
    const result = await this.pool.query(
      "SELECT id,tenant_id,sha256,mime_type,byte_size,storage_path FROM image_assets WHERE tenant_id=$1 AND id=$2",
      [tenantId, assetId],
    );
    const row = result.rows[0];
    return row ? { assetId: row.id, tenantId: row.tenant_id, sha256: row.sha256.trim(), mimeType: row.mime_type, byteSize: Number(row.byte_size), storagePath: row.storage_path } : undefined;
  }
  async listExpiredAssets(): Promise<ImageAssetRecord[]> {
    const r = await this.pool.query("SELECT id,tenant_id,sha256,mime_type,byte_size,storage_path FROM image_assets WHERE expires_at <= now() LIMIT 500");
    return r.rows.map((row) => ({ assetId: row.id, tenantId: row.tenant_id, sha256: row.sha256.trim(), mimeType: row.mime_type, byteSize: Number(row.byte_size), storagePath: row.storage_path }));
  }
  async deleteAsset(assetId: string): Promise<void> { await this.pool.query("DELETE FROM image_assets WHERE id=$1", [assetId]); }
  async createEstimate(input: { estimateId: string; tenantId: string; analysis: VisionAnalysis; result: EstimateResult }): Promise<void> {
    await this.ensureTenant(input.tenantId);
    await this.pool.query(
      "INSERT INTO estimates(id,tenant_id,status,analysis,result) VALUES($1,$2,$3,$4::jsonb,$5::jsonb)",
      [input.estimateId, input.tenantId, input.result.status, JSON.stringify(input.analysis), JSON.stringify(input.result)],
    );
  }
  async updateEstimate(estimateId: string, analysis: VisionAnalysis, result: EstimateResult): Promise<void> {
    await this.pool.query(
      "UPDATE estimates SET status=$2,analysis=$3::jsonb,result=$4::jsonb WHERE id=$1",
      [estimateId, result.status, JSON.stringify(analysis), JSON.stringify(result)],
    );
  }
  async getEstimate(estimateId: string): Promise<{ tenantId: string; analysis: VisionAnalysis; result: EstimateResult } | undefined> {
    const r = await this.pool.query("SELECT tenant_id,analysis,result FROM estimates WHERE id=$1", [estimateId]);
    const row = r.rows[0];
    return row ? { tenantId: row.tenant_id, analysis: row.analysis as VisionAnalysis, result: row.result as EstimateResult } : undefined;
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
  async listByEstimate(estimateId: string): Promise<AuditEvent[]> {
    const r = await this.pool.query(
      "SELECT event_id,estimate_id,tenant_id,event_type,occurred_at,actor,payload FROM audit_events WHERE estimate_id=$1 ORDER BY occurred_at,event_id",
      [estimateId],
    );
    return r.rows.map((row) => ({
      eventId: row.event_id, estimateId: row.estimate_id, tenantId: row.tenant_id,
      type: row.event_type, occurredAt: new Date(row.occurred_at).toISOString(), actor: row.actor, payload: row.payload,
    })) as AuditEvent[];
  }
}
