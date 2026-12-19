import { Pool, type PoolConfig } from "pg";
import type { AuditEvent, AuditRepository } from "@espaco/audit";
import type { EstimateResult, StorageBox, VisionAnalysis } from "@espaco/estimation";

export interface ImageAssetRecord {
  assetId: string; tenantId: string; sha256: string; mimeType: string; byteSize: number; storagePath: string;
  /** Set when a customer uploaded the image through the public page. */
  customerSessionId?: string | null;
}
/**
 * Subscription of a company. paidUntil is the due date (YYYY-MM-DD, São Paulo time); the day after it, unpaid,
 * the company is blocked. Without paidUntil the company is not billed and never blocked.
 */
export interface Billing { plan: string | null; planName: string | null; planPrice: number | null; paymentUrl: string | null; paidUntil: string | null; daysLeft: number | null; blocked: boolean }
/** unitId: the unit (filial) a person works in; null means the whole company (owners and matriz staff). */
export interface Membership { tenantId: string; tenantName: string; role: "owner" | "operator"; unitId: string | null; billing: Billing }
// Dates of the subscription follow Brazilian time, so a company is not blocked at 9 p.m. the day before.
const TODAY = "(now() AT TIME ZONE 'America/Sao_Paulo')::date";
const billingColumns = (t: string) =>
  `${t}.plan, (SELECT p.name FROM plans p WHERE p.id=${t}.plan) AS plan_name, ${t}.plan_price, ${t}.payment_url, to_char(${t}.paid_until, 'YYYY-MM-DD') AS paid_until, (${t}.paid_until - ${TODAY}) AS days_left`;
const toBilling = (row: Record<string, any>): Billing => {
  const daysLeft = row.days_left === null || row.days_left === undefined ? null : Number(row.days_left);
  return {
    plan: row.plan ?? null, planName: row.plan_name ?? null, planPrice: row.plan_price === null || row.plan_price === undefined ? null : Number(row.plan_price),
    paymentUrl: row.payment_url ?? null, paidUntil: row.paid_until ?? null, daysLeft, blocked: daysLeft !== null && daysLeft < 0,
  };
};
/** A plan sold to companies; a null limit is unlimited. */
export interface Plan {
  id: string; name: string; price: number | null; maxUnits: number | null; maxMembers: number | null; maxEstimates: number | null;
  /** On: new estimates are refused once the cycle's allowance is used; off: they go on and the excess shows. */
  blockEstimates: boolean; active: boolean; sort: number;
}
export type PlanInput = Omit<Plan, "id" | "sort">;
/** Limits set for one company (null: the plan's). */
export interface LimitOverrides { maxUnits: number | null; maxMembers: number | null; maxEstimates: number | null }
/** What a company may use and what it uses now; estimates count in the cycle of its due date. */
export interface PlanStatus {
  plan: Plan | null; overrides: LimitOverrides;
  limits: { units: number | null; members: number | null; estimates: number | null; blockEstimates: boolean };
  usage: { units: number; members: number; estimates: number };
  cycle: { start: string; end: string };
}
const toPlan = (row: Record<string, any>): Plan => ({
  id: row.id, name: row.name, price: row.price === null ? null : Number(row.price),
  maxUnits: row.max_units, maxMembers: row.max_members, maxEstimates: row.max_estimates,
  blockEstimates: row.block_estimates, active: row.active, sort: row.sort,
});
/** Today in Brazil (YYYY-MM-DD). */
export const todaySaoPaulo = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Sao_Paulo" }).format(new Date());
const isoDate = (d: Date) => d.toISOString().slice(0, 10);
const dayIn = (year: number, month: number, day: number) => new Date(Date.UTC(year, month, Math.min(day, new Date(Date.UTC(year, month + 1, 0)).getUTCDate())));
/**
 * The allowance cycle that contains `today`: from the due day of one month to the day before the due day of the
 * next (due on the 15th: 15th to 14th; a due day missing in a month falls on its last day). Without a due date,
 * the calendar month.
 */
export function usageCycle(paidUntil: string | null, today: string): { start: string; end: string } {
  const [y, m] = today.split("-").map(Number) as [number, number];
  if (!paidUntil) return { start: isoDate(new Date(Date.UTC(y, m - 1, 1))), end: isoDate(new Date(Date.UTC(y, m, 0))) };
  const day = Number(paidUntil.slice(8, 10));
  let start = dayIn(y, m - 1, day);
  if (isoDate(start) > today) start = dayIn(y, m - 2, day);
  const next = dayIn(start.getUTCFullYear(), start.getUTCMonth() + 1, day);
  return { start: isoDate(start), end: isoDate(new Date(next.getTime() - 86400000)) };
}
const effective = (override: number | null, plan: Plan | null, key: "maxUnits" | "maxMembers" | "maxEstimates") =>
  override ?? (plan ? plan[key] : null);
export interface TeamMember { email: string; role: Membership["role"]; unitId: string | null; userId: string | undefined; createdAt: string }
export interface EstimateRecord { tenantId: string; unitId: string; customerSessionId: string | null; analysis: VisionAnalysis; result: EstimateResult; photoAssetIds: string[] }
/** The main unit of every company; it always exists and cannot be deleted. */
export const MAIN_UNIT = "matriz";
export interface UnitRecord { id: string; name: string; kind: "matriz" | "filial"; whatsapp: string | null; address: string | null }
/** A company as the platform admin sees it. */
export interface TenantOverview {
  id: string; name: string; createdAt: string; owners: string[]; members: number; units: number; estimates30d: number; quotes30d: number;
  billing: Billing;
  /** Plan, limits and use in the current cycle. */
  plan: PlanStatus;
  /** AI chosen for this company; null: the site's default. */
  vision: TenantVision;
}
export interface TenantVision { provider: string | null; model: string | null }
export interface TenantRecord {
  id: string; name: string; whatsapp: string | null;
  /** Privacy policy data (Operação menu); null until an owner fills it. */
  legalName: string | null; cnpj: string | null; privacyEmail: string | null;
  /** Who gets an e-mail for each new quote request; empty means the operation's owners. */
  notifyEmails: string[];
  /** Appearance (Operação → Aparência): main color (#rrggbb), short welcome and logo version (null without a logo). */
  brand: TenantBrand;
}
export interface TenantBrand { color: string | null; welcome: string | null; logoVersion: string | null }
/**
 * A catalog box as the team sees it: with its monthly price and how many are free (null when not filled in;
 * a free count of null means the unit does not track it and only Pausar/Ativar counts).
 */
export type PricedBox = StorageBox & { monthlyPrice: number | null; freeCount: number | null; totalCount: number | null };
export type BoxInput = StorageBox & { monthlyPrice?: number | null; freeCount?: number | null; totalCount?: number | null };
export type TenantUpdate = Omit<TenantRecord, "id" | "brand">;
export const QUOTE_STATUSES = ["nova", "em_atendimento", "cotacao_enviada", "fechada", "perdida"] as const;
export type QuoteStatus = typeof QUOTE_STATUSES[number];
export interface QuoteRecord {
  id: string; tenantId: string; unitId: string; estimateId: string; code: string; name: string; whatsapp: string; email: string | null;
  status: QuoteStatus; notes: string; createdAt: string; updatedAt: string;
  /** The unit of the customer's link, when the quote went to another unit. */
  originUnitId: string | null;
}
/** An estimate in the team's history: made by the customer (public page) or by the team, and its quote request. */
export interface EstimateListItem extends EstimateResult {
  unitId: string;
  origin: "customer" | "team";
  quote: { id: string; code: string; status: QuoteStatus } | null;
}
/** A quote in the team's list, with the estimate's numbers. */
export interface QuoteSummary extends QuoteRecord {
  boxLabel: string | null; totalVolumeM3: number; estimatedFloorAreaM2: number; estimateStatus: EstimateResult["status"];
}
// The unit comes from the estimate, so a quote always follows the unit where it was estimated.
const QUOTE_COLUMNS = "q.id,q.tenant_id,q.estimate_id,q.code,q.name,q.whatsapp,q.email,q.status,q.notes,q.created_at,q.updated_at,q.origin_unit_id,"
  + "(SELECT e2.unit_id FROM estimates e2 WHERE e2.id=q.estimate_id) AS unit_id";
const toQuote = (row: Record<string, any>): QuoteRecord => ({
  id: row.id, tenantId: row.tenant_id, unitId: row.unit_id ?? MAIN_UNIT, estimateId: row.estimate_id, code: row.code, name: row.name, whatsapp: row.whatsapp,
  email: row.email ?? null, status: row.status, notes: row.notes, createdAt: new Date(row.created_at).toISOString(), updatedAt: new Date(row.updated_at).toISOString(),
  originUnitId: row.origin_unit_id ?? null,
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
    await this.pool.query("INSERT INTO tenant_units(tenant_id,id,name,kind) VALUES($1,$2,'Matriz','matriz') ON CONFLICT DO NOTHING", [tenantId, MAIN_UNIT]);
  }
  /** The AI chosen for a company by the platform admin (null: the site's default). */
  async getVision(tenantId: string): Promise<TenantVision | undefined> {
    const r = await this.pool.query("SELECT vision_provider, vision_model FROM tenants WHERE id=$1", [tenantId]);
    const row = r.rows[0];
    return row ? { provider: row.vision_provider ?? null, model: row.vision_model ?? null } : undefined;
  }
  async setVision(tenantId: string, vision: TenantVision): Promise<void> {
    await this.pool.query("UPDATE tenants SET vision_provider=$2, vision_model=$3 WHERE id=$1", [tenantId, vision.provider, vision.model]);
  }
  async tenantExists(tenantId: string): Promise<boolean> {
    const r = await this.pool.query("SELECT 1 FROM tenants WHERE id=$1", [tenantId]);
    return (r.rowCount ?? 0) > 0;
  }
  /** Platform admin: every company with its owners and a little activity. */
  async listTenantsOverview(): Promise<TenantOverview[]> {
    const r = await this.pool.query(`
      SELECT t.id, COALESCE(t.name, t.id) AS name, t.created_at,
        COALESCE((SELECT array_agg(m.email ORDER BY m.created_at) FROM tenant_members m WHERE m.tenant_id=t.id AND m.role='owner'), '{}') AS owners,
        (SELECT count(*)::int FROM tenant_members m WHERE m.tenant_id=t.id) AS members,
        (SELECT count(*)::int FROM tenant_units u WHERE u.tenant_id=t.id) AS units,
        (SELECT count(*)::int FROM estimates e WHERE e.tenant_id=t.id AND e.created_at > now() - interval '30 days') AS estimates30d,
        (SELECT count(*)::int FROM quote_requests q WHERE q.tenant_id=t.id AND q.created_at > now() - interval '30 days') AS quotes30d,
        ${billingColumns("t")},
        t.max_units, t.max_members, t.max_estimates, t.vision_provider, t.vision_model
      FROM tenants t ORDER BY t.created_at, t.id`);
    const plans = new Map((await this.listPlans()).map((plan) => [plan.id, plan]));
    const today = todaySaoPaulo();
    const cycles = r.rows.map((row) => usageCycle(row.paid_until ?? null, today));
    const counts = await this.pool.query(
      `SELECT c.tid, (SELECT count(*)::int FROM estimates e WHERE e.tenant_id=c.tid AND e.created_at >= (c.start::timestamp AT TIME ZONE 'America/Sao_Paulo')) AS n
       FROM unnest($1::text[], $2::date[]) AS c(tid, start)`, [r.rows.map((row) => row.id), cycles.map((c) => c.start)]);
    const estimates = new Map(counts.rows.map((row) => [row.tid as string, row.n as number]));
    return r.rows.map((row, i) => {
      const plan = plans.get(row.plan) ?? null;
      const overrides = { maxUnits: row.max_units, maxMembers: row.max_members, maxEstimates: row.max_estimates };
      return {
        id: row.id, name: row.name, createdAt: new Date(row.created_at).toISOString(), owners: row.owners,
        members: row.members, units: row.units, estimates30d: row.estimates30d, quotes30d: row.quotes30d, billing: toBilling(row),
        vision: { provider: row.vision_provider ?? null, model: row.vision_model ?? null },
        plan: {
          plan, overrides,
          limits: { units: effective(overrides.maxUnits, plan, "maxUnits"), members: effective(overrides.maxMembers, plan, "maxMembers"), estimates: effective(overrides.maxEstimates, plan, "maxEstimates"), blockEstimates: plan?.blockEstimates ?? false },
          usage: { units: row.units, members: row.members, estimates: estimates.get(row.id) ?? 0 },
          cycle: cycles[i]!,
        },
      };
    });
  }

  // Plans (Planos menu) and the limits of each company.
  async listPlans(): Promise<Plan[]> {
    const r = await this.pool.query("SELECT * FROM plans ORDER BY sort, created_at, id");
    return r.rows.map(toPlan);
  }
  async getPlan(id: string): Promise<Plan | undefined> {
    const r = await this.pool.query("SELECT * FROM plans WHERE id=$1", [id]);
    return r.rows[0] ? toPlan(r.rows[0]) : undefined;
  }
  /** Companies on each plan. */
  async planCompanies(): Promise<Map<string, number>> {
    const r = await this.pool.query("SELECT plan, count(*)::int AS n FROM tenants WHERE plan IS NOT NULL GROUP BY plan");
    return new Map(r.rows.map((row) => [row.plan as string, row.n as number]));
  }
  /** Creates a plan at the end of the list; false when the id is taken. */
  async createPlan(id: string, input: PlanInput): Promise<boolean> {
    const r = await this.pool.query(
      `INSERT INTO plans(id, name, price, max_units, max_members, max_estimates, block_estimates, active, sort)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,(SELECT COALESCE(max(sort),0)+1 FROM plans)) ON CONFLICT (id) DO NOTHING`,
      [id, input.name, input.price, input.maxUnits, input.maxMembers, input.maxEstimates, input.blockEstimates, input.active]);
    return (r.rowCount ?? 0) > 0;
  }
  async updatePlan(id: string, input: PlanInput): Promise<boolean> {
    const r = await this.pool.query(
      "UPDATE plans SET name=$2, price=$3, max_units=$4, max_members=$5, max_estimates=$6, block_estimates=$7, active=$8 WHERE id=$1",
      [id, input.name, input.price, input.maxUnits, input.maxMembers, input.maxEstimates, input.blockEstimates, input.active]);
    return (r.rowCount ?? 0) > 0;
  }
  async setLimitOverrides(tenantId: string, input: LimitOverrides): Promise<void> {
    await this.pool.query("UPDATE tenants SET max_units=$2, max_members=$3, max_estimates=$4 WHERE id=$1",
      [tenantId, input.maxUnits, input.maxMembers, input.maxEstimates]);
  }
  /** One company's plan, limits and use (for its owners and for the checks). */
  async planStatus(tenantId: string): Promise<PlanStatus | undefined> {
    const r = await this.pool.query(
      `SELECT t.plan, to_char(t.paid_until, 'YYYY-MM-DD') AS paid_until, t.max_units, t.max_members, t.max_estimates,
        (SELECT count(*)::int FROM tenant_units u WHERE u.tenant_id=t.id) AS units,
        (SELECT count(*)::int FROM tenant_members m WHERE m.tenant_id=t.id) AS members
       FROM tenants t WHERE t.id=$1`, [tenantId]);
    const row = r.rows[0];
    if (!row) return undefined;
    const plan = row.plan ? await this.getPlan(row.plan) ?? null : null;
    const cycle = usageCycle(row.paid_until ?? null, todaySaoPaulo());
    const counted = await this.pool.query(
      "SELECT count(*)::int AS n FROM estimates WHERE tenant_id=$1 AND created_at >= ($2::date::timestamp AT TIME ZONE 'America/Sao_Paulo')", [tenantId, cycle.start]);
    const overrides = { maxUnits: row.max_units, maxMembers: row.max_members, maxEstimates: row.max_estimates };
    return {
      plan, overrides,
      limits: { units: effective(overrides.maxUnits, plan, "maxUnits"), members: effective(overrides.maxMembers, plan, "maxMembers"), estimates: effective(overrides.maxEstimates, plan, "maxEstimates"), blockEstimates: plan?.blockEstimates ?? false },
      usage: { units: row.units, members: row.members, estimates: counted.rows[0].n },
      cycle,
    };
  }
  async getBilling(tenantId: string): Promise<Billing | undefined> {
    const r = await this.pool.query(`SELECT ${billingColumns("t")} FROM tenants t WHERE t.id=$1`, [tenantId]);
    return r.rows[0] ? toBilling(r.rows[0]) : undefined;
  }
  /** Platform admin: plan, price, payment link and due date (null stops billing). */
  async setBilling(tenantId: string, input: { plan: string | null; planPrice: number | null; paymentUrl: string | null; paidUntil: string | null }): Promise<void> {
    await this.pool.query("UPDATE tenants SET plan=$2, plan_price=$3, payment_url=$4, paid_until=$5::date WHERE id=$1",
      [tenantId, input.plan, input.planPrice, input.paymentUrl, input.paidUntil]);
  }
  /**
   * A payment received: the due date moves forward by the months paid. Paid on time, the cycle keeps its day;
   * paid late, the months count from today, so the company gets the whole period it paid for.
   */
  async recordPayment(tenantId: string, months: number): Promise<void> {
    await this.pool.query(
      `UPDATE tenants SET paid_until = GREATEST(COALESCE(paid_until, ${TODAY}) + make_interval(months => $2), ${TODAY} + make_interval(months => $2))::date WHERE id=$1`,
      [tenantId, months]);
  }

  // Units (matriz and filiais) of a company.
  /** Every company has a matriz, even one inserted straight into the database after startup. */
  private async ensureMainUnit(tenantId: string): Promise<void> {
    await this.pool.query("INSERT INTO tenant_units(tenant_id,id,name,kind) SELECT id,$2,'Matriz','matriz' FROM tenants WHERE id=$1 ON CONFLICT DO NOTHING", [tenantId, MAIN_UNIT]);
  }
  async listUnits(tenantId: string): Promise<UnitRecord[]> {
    await this.ensureMainUnit(tenantId);
    const r = await this.pool.query("SELECT id, name, kind, whatsapp, address FROM tenant_units WHERE tenant_id=$1 ORDER BY kind DESC, created_at, name", [tenantId]);
    return r.rows.map(toUnit);
  }
  async getUnit(tenantId: string, unitId: string): Promise<UnitRecord | undefined> {
    const query = () => this.pool.query("SELECT id, name, kind, whatsapp, address FROM tenant_units WHERE tenant_id=$1 AND id=$2", [tenantId, unitId]);
    let r = await query();
    if (!r.rows[0] && unitId === MAIN_UNIT) {
      await this.ensureMainUnit(tenantId);
      r = await query();
    }
    return r.rows[0] ? toUnit(r.rows[0]) : undefined;
  }
  /** False when the company already has a unit with this ID. */
  async createUnit(tenantId: string, unit: Omit<UnitRecord, "kind">): Promise<boolean> {
    const r = await this.pool.query("INSERT INTO tenant_units(tenant_id,id,name,kind,whatsapp,address) VALUES($1,$2,$3,'filial',$4,$5) ON CONFLICT DO NOTHING", [tenantId, unit.id, unit.name, unit.whatsapp, unit.address]);
    return (r.rowCount ?? 0) > 0;
  }
  async updateUnit(tenantId: string, unitId: string, changes: { name: string; whatsapp: string | null; address: string | null }): Promise<void> {
    await this.pool.query("UPDATE tenant_units SET name=$3, whatsapp=$4, address=$5 WHERE tenant_id=$1 AND id=$2", [tenantId, unitId, changes.name, changes.whatsapp, changes.address]);
  }
  /** What still uses a unit: it can only be deleted when nothing does. */
  async unitUsage(tenantId: string, unitId: string): Promise<{ estimates: number; members: number }> {
    const r = await this.pool.query(
      `SELECT (SELECT count(*)::int FROM estimates WHERE tenant_id=$1 AND unit_id=$2) AS estimates,
              (SELECT count(*)::int FROM tenant_members WHERE tenant_id=$1 AND unit_id=$2) AS members`, [tenantId, unitId]);
    return { estimates: r.rows[0].estimates, members: r.rows[0].members };
  }
  /** Deletes a filial and its catalog (never the matriz). */
  async deleteUnit(tenantId: string, unitId: string): Promise<void> {
    if (unitId === MAIN_UNIT) throw new Error("main_unit_cannot_be_deleted");
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM storage_boxes WHERE tenant_id=$1 AND unit_id=$2", [tenantId, unitId]);
      await client.query("DELETE FROM customer_sessions WHERE tenant_id=$1 AND unit_id=$2 AND NOT EXISTS (SELECT 1 FROM image_assets a WHERE a.customer_session_id=customer_sessions.id)", [tenantId, unitId]);
      await client.query("DELETE FROM tenant_units WHERE tenant_id=$1 AND id=$2 AND kind='filial'", [tenantId, unitId]);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
  }
  async getTenant(tenantId: string): Promise<TenantRecord | undefined> {
    const r = await this.pool.query(
      "SELECT id, COALESCE(name, id) AS name, whatsapp, legal_name, cnpj, privacy_email, notify_emails, brand_color, welcome_text, logo_updated_at FROM tenants WHERE id=$1",
      [tenantId]);
    const row = r.rows[0];
    return row ? {
      id: row.id, name: row.name, whatsapp: row.whatsapp ?? null,
      legalName: row.legal_name ?? null, cnpj: row.cnpj ?? null, privacyEmail: row.privacy_email ?? null,
      notifyEmails: row.notify_emails ?? [],
      brand: {
        color: row.brand_color ?? null, welcome: row.welcome_text ?? null,
        logoVersion: row.logo_updated_at ? String(new Date(row.logo_updated_at).getTime()) : null,
      },
    } : undefined;
  }
  /** Aparência: main color and welcome text (null clears them). */
  async setBrand(tenantId: string, color: string | null, welcome: string | null): Promise<void> {
    await this.pool.query("UPDATE tenants SET brand_color=$2, welcome_text=$3 WHERE id=$1", [tenantId, color, welcome]);
  }
  /** Stores (or with null removes) the logo. */
  async setLogo(tenantId: string, logo: { bytes: Buffer; mime: string } | null): Promise<void> {
    await this.pool.query("UPDATE tenants SET logo=$2, logo_mime=$3, logo_updated_at=$4 WHERE id=$1",
      [tenantId, logo?.bytes ?? null, logo?.mime ?? null, logo ? new Date() : null]);
  }
  async getLogo(tenantId: string): Promise<{ bytes: Buffer; mime: string; updatedAt: Date } | undefined> {
    const r = await this.pool.query("SELECT logo, logo_mime, logo_updated_at FROM tenants WHERE id=$1 AND logo IS NOT NULL", [tenantId]);
    const row = r.rows[0];
    return row ? { bytes: row.logo, mime: row.logo_mime, updatedAt: new Date(row.logo_updated_at) } : undefined;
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
      `SELECT m.tenant_id, COALESCE(t.name, t.id) AS name, m.role, m.unit_id, ${billingColumns("t")}
       FROM tenant_members m JOIN tenants t ON t.id=m.tenant_id WHERE m.email=$1 ORDER BY m.created_at, m.tenant_id`,
      [email],
    );
    return r.rows.map((row) => ({
      tenantId: row.tenant_id, tenantName: row.name, role: row.role, unitId: row.role === "owner" ? null : row.unit_id ?? null, billing: toBilling(row),
    }));
  }

  // Team of an operation (Equipe menu).
  async listMembers(tenantId: string): Promise<TeamMember[]> {
    const r = await this.pool.query("SELECT email, role, unit_id, user_id, created_at FROM tenant_members WHERE tenant_id=$1 ORDER BY role DESC, created_at, email", [tenantId]);
    return r.rows.map(toMember);
  }
  async getMember(tenantId: string, email: string): Promise<TeamMember | undefined> {
    const r = await this.pool.query("SELECT email, role, unit_id, user_id, created_at FROM tenant_members WHERE tenant_id=$1 AND email=$2", [tenantId, email]);
    return r.rows[0] ? toMember(r.rows[0]) : undefined;
  }
  /** False when the e-mail is already in the team. */
  async addMember(tenantId: string, email: string, role: Membership["role"], userId: string | undefined, unitId: string | null = null): Promise<boolean> {
    const r = await this.pool.query("INSERT INTO tenant_members(tenant_id,email,role,user_id,unit_id) VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING",
      [tenantId, email, role, userId ?? null, role === "owner" ? null : unitId]);
    return (r.rowCount ?? 0) > 0;
  }
  /** Owners always see the whole company, so they never keep a unit. */
  async setMemberAccess(tenantId: string, email: string, role: Membership["role"], unitId: string | null): Promise<void> {
    await this.pool.query("UPDATE tenant_members SET role=$3, unit_id=$4 WHERE tenant_id=$1 AND email=$2", [tenantId, email, role, role === "owner" ? null : unitId]);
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
  async createCustomerSession(input: { id: string; tenantId: string; unitId: string; tokenHash: string; expiresAt: Date }): Promise<void> {
    await this.pool.query("INSERT INTO customer_sessions(id,tenant_id,unit_id,token_hash,expires_at) VALUES($1,$2,$3,$4,$5)", [input.id, input.tenantId, input.unitId, input.tokenHash, input.expiresAt]);
  }
  /** The customer picked another unit on the page: estimates made from now on belong to it. */
  async setCustomerSessionUnit(sessionId: string, unitId: string): Promise<void> {
    await this.pool.query("UPDATE customer_sessions SET unit_id=$2 WHERE id=$1", [sessionId, unitId]);
  }
  async getCustomerSession(tokenHash: string): Promise<{ sessionId: string; tenantId: string; unitId: string; expiresAt: string; blocked: boolean } | undefined> {
    const r = await this.pool.query(
      `SELECT s.id, s.tenant_id, s.unit_id, s.expires_at, ${billingColumns("t")} FROM customer_sessions s JOIN tenants t ON t.id=s.tenant_id
       WHERE s.token_hash=$1 AND s.expires_at > now()`, [tokenHash]);
    const row = r.rows[0];
    return row ? { sessionId: row.id, tenantId: row.tenant_id, unitId: row.unit_id, expiresAt: new Date(row.expires_at).toISOString(), blocked: toBilling(row).blocked } : undefined;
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

  /** Boxes used by the recommendation: a size with no box free counts as unavailable. */
  async getBoxes(tenantId: string, unitId: string): Promise<StorageBox[]> {
    const result = await this.pool.query("SELECT box, free_count FROM storage_boxes WHERE tenant_id=$1 AND unit_id=$2 ORDER BY box_id", [tenantId, unitId]);
    return result.rows.map((row) => {
      const box = row.box as StorageBox;
      return row.free_count === 0 ? { ...box, available: false } : box;
    });
  }
  async getPricedBoxes(tenantId: string, unitId: string): Promise<PricedBox[]> {
    const result = await this.pool.query("SELECT box, monthly_price, free_count, total_count FROM storage_boxes WHERE tenant_id=$1 AND unit_id=$2 ORDER BY box_id", [tenantId, unitId]);
    return result.rows.map((row) => ({
      ...(row.box as StorageBox), monthlyPrice: row.monthly_price === null ? null : Number(row.monthly_price),
      freeCount: row.free_count === null ? null : Number(row.free_count),
      totalCount: row.total_count === null ? null : Number(row.total_count),
    }));
  }
  /** Replaces a unit's catalog. Price and free count have their own columns, so they never reach an estimate. */
  async saveBoxes(tenantId: string, unitId: string, boxes: BoxInput[]): Promise<void> {
    const client = await this.pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("DELETE FROM storage_boxes WHERE tenant_id=$1 AND unit_id=$2", [tenantId, unitId]);
      for (const { monthlyPrice, freeCount, totalCount, ...box } of boxes) await client.query(
        "INSERT INTO storage_boxes(tenant_id,unit_id,box_id,box,monthly_price,free_count,total_count) VALUES($1,$2,$3,$4::jsonb,$5,$6,$7)",
        [tenantId, unitId, box.id, JSON.stringify(box), monthlyPrice ?? null, freeCount ?? null, totalCount ?? null],
      );
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally { client.release(); }
  }
  /** Adds or takes boxes from the free count (never below zero nor above the total); undefined when the box does not exist. */
  async adjustFreeCount(tenantId: string, unitId: string, boxId: string, delta: number): Promise<number | null | undefined> {
    const r = await this.pool.query(
      `UPDATE storage_boxes SET free_count = CASE WHEN free_count IS NULL THEN NULL ELSE LEAST(COALESCE(total_count, 2147483647), GREATEST(0, free_count + $4)) END
       WHERE tenant_id=$1 AND unit_id=$2 AND box_id=$3 RETURNING free_count`, [tenantId, unitId, boxId, delta]);
    if (!r.rows[0]) return undefined;
    return r.rows[0].free_count === null ? null : Number(r.rows[0].free_count);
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
  async createEstimate(input: { estimateId: string; tenantId: string; unitId: string; customerSessionId: string | null; analysis: VisionAnalysis; result: EstimateResult; photoAssetIds: string[] }): Promise<void> {
    await this.pool.query(
      "INSERT INTO estimates(id,tenant_id,unit_id,customer_session_id,status,analysis,result,photo_asset_ids) VALUES($1,$2,$8,$3,$4,$5::jsonb,$6::jsonb,$7)",
      [input.estimateId, input.tenantId, input.customerSessionId, input.result.status, JSON.stringify(input.analysis), JSON.stringify(input.result), input.photoAssetIds, input.unitId],
    );
  }
  async updateEstimate(estimateId: string, analysis: VisionAnalysis, result: EstimateResult): Promise<void> {
    await this.pool.query(
      "UPDATE estimates SET status=$2,analysis=$3::jsonb,result=$4::jsonb WHERE id=$1",
      [estimateId, result.status, JSON.stringify(analysis), JSON.stringify(result)],
    );
  }
  /** The estimate (and its quote) goes to another unit, recalculated with that unit's catalog. */
  async moveEstimate(estimateId: string, unitId: string, result: EstimateResult): Promise<void> {
    await this.pool.query("UPDATE estimates SET unit_id=$2, status=$3, result=$4::jsonb WHERE id=$1", [estimateId, unitId, result.status, JSON.stringify(result)]);
  }
  async hasQuote(estimateId: string): Promise<boolean> {
    return ((await this.pool.query("SELECT 1 FROM quote_requests WHERE estimate_id=$1", [estimateId])).rowCount ?? 0) > 0;
  }
  async setQuoteOrigin(quoteId: string, unitId: string | null): Promise<void> {
    await this.pool.query("UPDATE quote_requests SET origin_unit_id=COALESCE(origin_unit_id, $2), updated_at=now() WHERE id=$1", [quoteId, unitId]);
  }
  /** Only returns the estimate when it belongs to the tenant. */
  async getEstimate(tenantId: string, estimateId: string): Promise<EstimateRecord | undefined> {
    const r = await this.pool.query("SELECT tenant_id,unit_id,customer_session_id,analysis,result,photo_asset_ids FROM estimates WHERE id=$1 AND tenant_id=$2", [estimateId, tenantId]);
    const row = r.rows[0];
    return row ? {
      tenantId: row.tenant_id, unitId: row.unit_id, customerSessionId: row.customer_session_id ?? null, analysis: row.analysis as VisionAnalysis,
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
  async createQuote(input: { id: string; tenantId: string; estimateId: string; name: string; whatsapp: string; email: string | null; originUnitId?: string | null }, newCode: () => string): Promise<{ quote: QuoteRecord; created: boolean }> {
    for (let attempt = 0; attempt < 8; attempt++) {
      try {
        const r = await this.pool.query(
          `INSERT INTO quote_requests AS q (id,tenant_id,estimate_id,code,name,whatsapp,email,origin_unit_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8)
           ON CONFLICT (estimate_id) DO NOTHING RETURNING ${QUOTE_COLUMNS}`,
          [input.id, input.tenantId, input.estimateId, newCode(), input.name, input.whatsapp, input.email, input.originUnitId ?? null],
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
  /** filter.unitId limits the list to one unit (a filial operator, or the unit filter of the panel). */
  async listQuotes(tenantId: string, filter: { status?: QuoteStatus; search?: string; unitId?: string | null }): Promise<QuoteSummary[]> {
    const r = await this.pool.query(
      `SELECT ${QUOTE_COLUMNS}, e.result FROM quote_requests q JOIN estimates e ON e.id=q.estimate_id
       WHERE q.tenant_id=$1 AND ($2::text IS NULL OR q.status=$2)
         AND ($3::text IS NULL OR q.code ILIKE '%' || $3 || '%' OR q.name ILIKE '%' || $3 || '%' OR q.whatsapp LIKE '%' || $3 || '%')
         AND ($4::text IS NULL OR e.unit_id=$4)
       ORDER BY q.created_at DESC LIMIT 200`,
      [tenantId, filter.status ?? null, filter.search ?? null, filter.unitId ?? null],
    );
    return r.rows.map((row) => {
      const result = row.result as EstimateResult;
      return {
        ...toQuote(row), boxLabel: result.recommendation?.box.label ?? null, totalVolumeM3: result.totalVolumeM3,
        estimatedFloorAreaM2: result.estimatedFloorAreaM2, estimateStatus: result.status,
      };
    });
  }
  async countNewQuotes(tenantId: string, unitId: string | null = null): Promise<number> {
    const r = await this.pool.query(
      "SELECT count(*)::int AS n FROM quote_requests q JOIN estimates e ON e.id=q.estimate_id WHERE q.tenant_id=$1 AND q.status='nova' AND ($2::text IS NULL OR e.unit_id=$2)",
      [tenantId, unitId]);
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
  async listEstimates(tenantId: string, unitId: string | null = null): Promise<EstimateListItem[]> {
    const r = await this.pool.query(
      `SELECT e.result, e.unit_id, e.customer_session_id IS NOT NULL AS from_customer, q.id AS quote_id, q.code AS quote_code, q.status AS quote_status
       FROM estimates e LEFT JOIN quote_requests q ON q.estimate_id=e.id AND q.tenant_id=e.tenant_id
       WHERE e.tenant_id=$1 AND ($2::text IS NULL OR e.unit_id=$2) ORDER BY e.created_at DESC LIMIT 200`, [tenantId, unitId]);
    return r.rows.map((row) => ({
      ...row.result as EstimateResult,
      unitId: row.unit_id,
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

const toUnit = (row: Record<string, any>): UnitRecord => ({ id: row.id, name: row.name, kind: row.kind, whatsapp: row.whatsapp ?? null, address: row.address ?? null });
function toMember(row: { email: string; role: Membership["role"]; unit_id: string | null; user_id: string | null; created_at: Date }): TeamMember {
  return { email: row.email, role: row.role, unitId: row.role === "owner" ? null : row.unit_id ?? null, userId: row.user_id ?? undefined, createdAt: new Date(row.created_at).toISOString() };
}
