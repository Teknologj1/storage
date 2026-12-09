// PostgreSQL schema applied on startup (idempotent).
// Keep migrations/001_init.sql identical: it is the copy used in the Supabase SQL Editor.
// `pnpm test` fails if the two drift apart.
export const SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS tenants (id text PRIMARY KEY, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS image_assets (
  id text PRIMARY KEY, tenant_id text NOT NULL REFERENCES tenants(id), sha256 char(64) NOT NULL,
  mime_type text NOT NULL, byte_size bigint NOT NULL, storage_path text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL DEFAULT (now() + interval '24 hours')
);
CREATE TABLE IF NOT EXISTS storage_boxes (
  tenant_id text NOT NULL REFERENCES tenants(id), box_id text NOT NULL, box jsonb NOT NULL,
  PRIMARY KEY (tenant_id, box_id)
);
CREATE TABLE IF NOT EXISTS estimates (
  id uuid PRIMARY KEY, tenant_id text NOT NULL REFERENCES tenants(id),
  created_at timestamptz NOT NULL DEFAULT now(), status text NOT NULL,
  analysis jsonb NOT NULL, result jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS estimates_tenant_created_idx ON estimates(tenant_id, created_at DESC);
CREATE TABLE IF NOT EXISTS audit_events (
  event_id uuid PRIMARY KEY, estimate_id uuid NOT NULL REFERENCES estimates(id),
  tenant_id text NOT NULL REFERENCES tenants(id), event_type text NOT NULL,
  occurred_at timestamptz NOT NULL, actor text NOT NULL, payload jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS audit_events_estimate_time_idx ON audit_events(estimate_id, occurred_at);
CREATE INDEX IF NOT EXISTS image_assets_expires_idx ON image_assets(expires_at);
`;
