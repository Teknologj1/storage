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
export interface EstimateRecord { tenantId: string; customerSessionId: string | null; analysis: VisionAnalysis; result: EstimateResult; photoAssetIds: string[] }
export interface TenantRecord {
  id: string; name: string; whatsapp: string | null;
  /** Privacy policy data (Operação menu); null until an owner fills it. */
  legalName: string | null; cnpj: string | null; privacyEmail: string | null;
  /** Who gets an e-mail for each new quote request; empty means the operation's owners. */
  notifyEmails: string[];
}
/** A catalog box as the team sees it: with its monthly price (null when not filled in). */
export type PricedBox = StorageBox & { monthlyPrice: number | null };
export type TenantUpdate = Omit<TenantRecord, "id">;
export const QUOTE_STATUSES = ["nova", "em_atendimento", "cotacao_enviada", "fechada", "perdida"] as const;
export type QuoteStatus = typeof QUOTE_STATUSES[number];
export interface QuoteRecord {
  id: string; tenantId: string; estimateId: string; code: string; name: string; whatsapp: string; email: string | null;
  status: QuoteStatus; notes: string; createdAt: string; updatedAt: string;
}
/** An estimate in the team's history: made by the customer (public page) or by the team, and its quote request. */
export interface EstimateListItem extends EstimateResult {
  origin: "customer" | "team";
  quote: { id: string; code: string; status: QuoteStatus } | null;
}
/** A quote in the team's list, with the estimate's numbers. */
export interface QuoteSummary extends QuoteRecord {
  boxLabel: string | null; totalVolumeM3: number; estimatedFloorAreaM2: number; estimateStatus: EstimateResult["status"];
}
const QUOTE_COLUMNS = "q.id,q.tenant_id,q.estimate_id,q.code,q.name,q.whatsapp,q.email,q.status,q.notes,q.created_at,q.updated_at";
const toQuote = (row: Record<string, any>): QuoteRecord => ({
  id: row.id, tenantId: row.tenant_id, estimateId: row.estimate_id, code: row.code, name: row.name, whatsapp: row.whatsapp,
  email: row.email ?? null, status: row.status, notes: row.notes, createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(),
});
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
  async getTenant(tenantId: string): Promise<TenantRecord | undefined> {
    const r = await this.pool.query("SELECT id, COALESCE(name, id) AS name, whatsapp, legal_name, cnpj, privacy_email, notify_emails FROM tenants WHERE id=$1", [tenantId]);
    const row = r.rows[0];
    return row ? {
      id: row.id, name: row.name, whatsapp: row.whatsapp ?? null,
      legalName: row.legal_name ?? null, cnpj: row.cnpj ?? null, privacyEmail: row.privacy_email ?? null,
      notifyEmails: row.notify_emails ?? [],
    } : undefined;
  }
  /** Operação menu: the name customers see, the WhatsApp for quote requests and the privacy policy data. */
  async updateTenant(tenantId: string, input: TenantUpdate): Promise<void> {
    await this.pool.query("UPDATE tenants SET name=$2, whatsapp=$3, legal_name=$4, cnpj=$5, privacy_email=$6, notify_emails=$7 WHERE id=$1",
      [tenantId, input.name, input.whatsapp, input.legalName, input.cnpj, input.privacyEmail, input.notifyEmails.length ? input.notifyEmails : null]);
  }
  async ownerEmails(tenantId: string): Promise<string[]> {
    const r = await this.pool.query("SELECT email FROM tenant_members WHERE tenant_id=$1 AND role='owner' ORDER BY created_at, email", [tenantId]);
    return r.rows.map((row) => row.email as string);
  }
  async isMemberAnywhere(email: string): Promise<boolean> {
    const r = await this.pool.query("SELECT 1 FROM tenant_members WHERE email=$1 LIMIT 1", [email]);
    return (r.rowCount ?? 0) > 0;
  }
  async createPasswordReset(tokenHash: string, email: string, minutes: number): Promise<void> {
    await this.pool.query("INSERT INTO password_resets(token_hash,email,expires_at) VALUES($1,$2,now() + make_interval(mins => $3))", [tokenHash, email, minutes]);
  }
  /** The e-mail of a reset link that is still valid (not used, not expired). */
  async findPasswordReset(tokenHash: string): Promise<string | undefined> {
    const r = await this.pool.query("SELECT email FROM password_resets WHERE token_hash=$1 AND used_at IS NULL AND expires_at > now()", [tokenHash]);
    return r.rows[0]?.email;
  }
  /** Marks the link used, and any other open link of the same e-mail with it. False if it was already used. */
  async usePasswordReset(tokenHash: string): Promise<boolean> {
    const r = await this.pool.query("UPDATE password_resets SET used_at=now() WHERE token_hash=$1 AND used_at IS NULL AND expires_at > now() RETURNING email", [tokenHash]);
    if (!r.rowCount) return false;
    await this.pool.query("UPDATE password_resets SET used_at=now() WHERE email=$1 AND used_at IS NULL", [r.rows[0].email]);
    return true;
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
    await this.pool.query("DELETE FROM password_resets WHERE expires_at < now() - interval '1 day'");
    return { sessions: sessions.rowCount ?? 0, rateLimits: limits.rowCount ?? 0 };
  }

  async getBoxes(tenantId: string): Promise<StorageBox[]> {
    const result = await this.pool.query("SELECT box FROM storage_boxes WHERE tenant_id=$1 ORDER BY box_id", [tenantId]);
    return result.rows.map((row) => row.box as StorageBox);
  }
  async getPricedBoxes(tenantId: string): Promise<PricedBox[]> {
    const result = await this.pool.query("SELECT box, monthly_price FROM storage_boxes WHERE tenant_id=$1 ORDER BY box_id", [tenantId]);
    return result.rows.map((row) => ({ ...(row.box as StorageBox), monthlyPrice: row.monthly_price === null ? null : Number(row.monthly_price) }));
  }
  /** Replaces the catalog. The price goes to its own column, so it never reaches an estimate. */
  async saveBoxes(tenantId: string, boxes: Array<StorageBox & { monthlyPrice?: number | null }>): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM storage_boxes WHERE tenant_id=$1", [tenantId]);
      for (const { monthlyPrice, ...box } of boxes) await client.query(
        "INSERT INTO storage_boxes(tenant_id,box_id,box,monthly_price) VALUES($1,$2,$3::jsonb,$4)",
        [tenantId, box.id, JSON.stringify(box), monthlyPrice ?? null],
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
  async getAssets(tenantId: string, assetIds: string[]): Promise<ImageAssetRecord[]> {
    if (!assetIds.length) return [];
    const result = await this.pool.query(`SELECT ${ASSET_COLUMNS} FROM image_assets WHERE tenant_id=$1 AND id = ANY($2::text[])`, [tenantId, assetIds]);
    const found = new Map(result.rows.map((row) => [row.id as string, toAsset(row)]));
    return assetIds.flatMap((id) => found.get(id) ?? []);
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
  async createEstimate(input: { estimateId: string; tenantId: string; customerSessionId: string | null; analysis: VisionAnalysis; result: EstimateResult; photoAssetIds: string[] }): Promise<void> {
    await this.pool.query(
      "INSERT INTO estimates(id,tenant_id,customer_session_id,status,analysis,result,photo_asset_ids) VALUES($1,$2,$3,$4,$5::jsonb,$6::jsonb,$7)",
      [input.estimateId, input.tenantId, input.customerSessionId, input.result.status, JSON.stringify(input.analysis), JSON.stringify(input.result), input.photoAssetIds],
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
    const r = await this.pool.query("SELECT tenant_id,customer_session_id,analysis,result,photo_asset_ids FROM estimates WHERE id=$1 AND tenant_id=$2", [estimateId, tenantId]);
    const row = r.rows[0];
    return row ? {
      tenantId: row.tenant_id, customerSessionId: row.customer_session_id ?? null, analysis: row.analysis as VisionAnalysis,
      result: row.result as EstimateResult, photoAssetIds: row.photo_asset_ids ?? [],
    } : undefined;
  }
  /** Whether the customer or an operator confirmed the item list (needed before a quote request). */
  async wasReviewed(estimateId: string): Promise<boolean> {
    const r = await this.pool.query("SELECT 1 FROM audit_events WHERE estimate_id=$1 AND event_type='inventory.reviewed' LIMIT 1", [estimateId]);
    return (r.rowCount ?? 0) > 0;
  }
  /** Keeps photos for longer (never shortens), e.g. 30 days once a quote is requested. */
  async extendAssets(tenantId: string, assetIds: string[], days: number): Promise<void> {
    if (!assetIds.length) return;
    await this.pool.query(
      "UPDATE image_assets SET expires_at=GREATEST(expires_at, now() + make_interval(days => $3)) WHERE tenant_id=$1 AND id = ANY($2::text[])",
      [tenantId, assetIds, days],
    );
  }

  // Quote requests
  /** Creates the request, or returns the one already made for this estimate. Codes are unique per operation. */
  async createQuote(input: { id: string; tenantId: string; estimateId: string; name: string; whatsapp: string; email: string | null }, newCode: () => string): Promise<{ quote: QuoteRecord; created: boolean }> {
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        const r = await this.pool.query(
          `INSERT INTO quote_requests AS q (id,tenant_id,estimate_id,code,name,whatsapp,email) VALUES($1,$2,$3,$4,$5,$6,$7)
           ON CONFLICT (estimate_id) DO NOTHING RETURNING ${QUOTE_COLUMNS}`,
          [input.id, input.tenantId, input.estimateId, newCode(), input.name, input.whatsapp, input.email],
        );
        if (r.rows[0]) return { quote: toQuote(r.rows[0]), created: true };
        const existing = await this.pool.query(`SELECT ${QUOTE_COLUMNS} FROM quote_requests q WHERE q.tenant_id=$1 AND q.estimate_id=$2`, [input.tenantId, input.estimateId]);
        if (existing.rows[0]) return { quote: toQuote(existing.rows[0]), created: false };
      } catch (error) {
        // Another request already uses this code in the operation: draw a new one.
        if ((error as { code?: string }).code !== "23505") throw error;
      }
    }
    throw new Error("quote_code_unavailable");
  }
  async listQuotes(tenantId: string, filter: { status?: QuoteStatus; search?: string }): Promise<QuoteSummary[]> {
    const r = await this.pool.query(
      `SELECT ${QUOTE_COLUMNS}, e.result FROM quote_requests q JOIN estimates e ON e.id=q.estimate_id
       WHERE q.tenant_id=$1 AND ($2::text IS NULL OR q.status=$2)
         AND ($3::text IS NULL OR q.code ILIKE '%' || $3 || '%' OR q.name ILIKE '%' || $3 || '%' OR q.whatsapp LIKE '%' || $3 || '%')
       ORDER BY q.created_at DESC LIMIT 200`,
      [tenantId, filter.status ?? null, filter.search ?? null],
    );
    return r.rows.map((row) => {
      const result = row.result as EstimateResult;
      return {
        ...toQuote(row), boxLabel: result.recommendation?.box.label ?? null, totalVolumeM3: result.totalVolumeM3,
        estimatedFloorAreaM2: result.estimatedFloorAreaM2, estimateStatus: result.status,
      };
    });
  }
  async countNewQuotes(tenantId: string): Promise<number> {
    const r = await this.pool.query("SELECT count(*)::int AS n FROM quote_requests WHERE tenant_id=$1 AND status='nova'", [tenantId]);
    return Number(r.rows[0].n);
  }
  async getQuote(tenantId: string, quoteId: string): Promise<QuoteRecord | undefined> {
    const r = await this.pool.query(`SELECT ${QUOTE_COLUMNS} FROM quote_requests q WHERE q.tenant_id=$1 AND q.id=$2`, [tenantId, quoteId]);
    return r.rows[0] ? toQuote(r.rows[0]) : undefined;
  }
  async updateQuote(tenantId: string, quoteId: string, changes: { status?: QuoteStatus; notes?: string }): Promise<QuoteRecord | undefined> {
    const r = await this.pool.query(
      `UPDATE quote_requests q SET status=COALESCE($3, q.status), notes=COALESCE($4, q.notes), updated_at=now()
       WHERE q.tenant_id=$1 AND q.id=$2 RETURNING ${QUOTE_COLUMNS}`,
      [tenantId, quoteId, changes.status ?? null, changes.notes ?? null],
    );
    return r.rows[0] ? toQuote(r.rows[0]) : undefined;
  }
  /** Deletes a request and its contact data; returns it, or undefined when it is not in this operation. */
  async deleteQuote(tenantId: string, quoteId: string): Promise<QuoteRecord | undefined> {
    const r = await this.pool.query(`DELETE FROM quote_requests AS q WHERE q.tenant_id=$1 AND q.id=$2 RETURNING ${QUOTE_COLUMNS}`, [tenantId, quoteId]);
    return r.rows[0] ? toQuote(r.rows[0]) : undefined;
  }
  /** Photos go back to the normal retention (hours after upload); returns those whose time is already over. */
  async restoreAssetRetention(tenantId: string, assetIds: string[], hours: number): Promise<ImageAssetRecord[]> {
    if (!assetIds.length) return [];
    const r = await this.pool.query(
      `UPDATE image_assets SET expires_at = created_at + make_interval(hours => $3) WHERE tenant_id=$1 AND id = ANY($2::text[])
       RETURNING ${ASSET_COLUMNS}, expires_at <= now() AS expired`,
      [tenantId, assetIds, hours],
    );
    return r.rows.filter((row) => row.expired).map(toAsset);
  }
  /** Contact data is kept until 12 months after the request was closed or lost (privacy policy). */
  async pruneClosedQuotes(): Promise<number> {
    const r = await this.pool.query("DELETE FROM quote_requests WHERE status IN ('fechada', 'perdida') AND updated_at < now() - interval '12 months'");
    return r.rowCount ?? 0;
  }
  async countEstimatesSince(tenantId: string, hours: number): Promise<number> {
    const r = await this.pool.query("SELECT count(*)::int AS n FROM estimates WHERE tenant_id=$1 AND created_at > now() - make_interval(hours => $2)", [tenantId, hours]);
    return Number(r.rows[0].n);
  }
  /** History: newest first, with where it came from and the quote request made for it, if any. */
  async listEstimates(tenantId: string): Promise<EstimateListItem[]> {
    const r = await this.pool.query(
      `SELECT e.result, e.customer_session_id IS NOT NULL AS from_customer, q.id AS quote_id, q.code AS quote_code, q.status AS quote_status
       FROM estimates e LEFT JOIN quote_requests q ON q.estimate_id=e.id AND q.tenant_id=e.tenant_id
       WHERE e.tenant_id=$1 ORDER BY e.created_at DESC LIMIT 200`, [tenantId]);
    return r.rows.map((row) => ({
      ...row.result as EstimateResult,
      origin: row.from_customer ? "customer" : "team",
      quote: row.quote_id ? { id: row.quote_id, code: row.quote_code, status: row.quote_status } : null,
    }));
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
