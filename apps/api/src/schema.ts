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
CREATE TABLE IF NOT EXISTS tenant_members (
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE, email text NOT NULL,
  role text NOT NULL CHECK (role IN ('owner', 'operator')), created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, email)
);
CREATE INDEX IF NOT EXISTS tenant_members_email_idx ON tenant_members(email);
CREATE TABLE IF NOT EXISTS customer_sessions (
  id uuid PRIMARY KEY, tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  token_hash char(64) NOT NULL UNIQUE, created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket text NOT NULL, window_start timestamptz NOT NULL, hits integer NOT NULL,
  PRIMARY KEY (bucket, window_start)
);
-- Quote requests from the public page. Contact data lives only here, so it can be deleted on schedule.
CREATE TABLE IF NOT EXISTS quote_requests (
  id uuid PRIMARY KEY, tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  estimate_id uuid NOT NULL UNIQUE REFERENCES estimates(id) ON DELETE CASCADE,
  code text NOT NULL, name text NOT NULL, whatsapp text NOT NULL, email text,
  status text NOT NULL DEFAULT 'nova' CHECK (status IN ('nova', 'em_atendimento', 'cotacao_enviada', 'fechada', 'perdida')),
  notes text NOT NULL DEFAULT '', created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);
CREATE INDEX IF NOT EXISTS quote_requests_tenant_created_idx ON quote_requests(tenant_id, created_at DESC);
-- Units of a company: the main one (matriz) and its branches (filiais). Boxes, estimates and team members belong to one.
CREATE TABLE IF NOT EXISTS tenant_units (
  tenant_id text NOT NULL REFERENCES tenants(id) ON DELETE CASCADE, id text NOT NULL, name text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('matriz', 'filial')), whatsapp text, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, id)
);
-- Password reset links sent by e-mail: only the token's hash is kept; each link works once, for 1 hour.
CREATE TABLE IF NOT EXISTS password_resets (
  token_hash char(64) PRIMARY KEY, email text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL, used_at timestamptz
);
-- Plans sold to companies (Planos menu, platform admin). A null limit is unlimited; tenants may override each limit.
CREATE TABLE IF NOT EXISTS plans (
  id text PRIMARY KEY, name text NOT NULL, price numeric(10,2), max_units integer, max_members integer, max_estimates integer,
  block_estimates boolean NOT NULL DEFAULT false, active boolean NOT NULL DEFAULT true, sort integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
INSERT INTO plans(id, name, price, max_units, max_members, max_estimates, sort) VALUES
  ('essencial', 'Essencial', 297, 1, 3, 150, 1), ('profissional', 'Profissional', 497, 3, 10, 400, 2),
  ('rede', 'Rede', 897, NULL, NULL, 1000, 3), ('cortesia', 'Cortesia', NULL, NULL, NULL, NULL, 4)
ON CONFLICT (id) DO NOTHING;
DO $$
DECLARE t text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('tenants') AND attname = 'name' AND NOT attisdropped) THEN
    ALTER TABLE tenants ADD COLUMN name text;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('image_assets') AND attname = 'customer_session_id' AND NOT attisdropped) THEN
    ALTER TABLE image_assets ADD COLUMN customer_session_id uuid;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('estimates') AND attname = 'customer_session_id' AND NOT attisdropped) THEN
    ALTER TABLE estimates ADD COLUMN customer_session_id uuid;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('tenant_members') AND attname = 'user_id' AND NOT attisdropped) THEN
    ALTER TABLE tenant_members ADD COLUMN user_id text;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('tenants') AND attname = 'whatsapp' AND NOT attisdropped) THEN
    ALTER TABLE tenants ADD COLUMN whatsapp text;
  END IF;
  -- Company data for the privacy policy, filled by an owner in the Operação menu.
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('tenants') AND attname = 'legal_name' AND NOT attisdropped) THEN
    ALTER TABLE tenants ADD COLUMN legal_name text;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('tenants') AND attname = 'cnpj' AND NOT attisdropped) THEN
    ALTER TABLE tenants ADD COLUMN cnpj text;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('tenants') AND attname = 'privacy_email' AND NOT attisdropped) THEN
    ALTER TABLE tenants ADD COLUMN privacy_email text;
  END IF;
  -- Photos sent for the estimate: the team sees them in the quote, and a quote keeps them for 30 days.
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('estimates') AND attname = 'photo_asset_ids' AND NOT attisdropped) THEN
    ALTER TABLE estimates ADD COLUMN photo_asset_ids text[];
  END IF;
  -- Monthly price of a box, seen only by the team (never in estimates or public pages).
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('storage_boxes') AND attname = 'monthly_price' AND NOT attisdropped) THEN
    ALTER TABLE storage_boxes ADD COLUMN monthly_price numeric(12,2);
  END IF;
  -- E-mails that get a notice of each new quote request (empty: the operation's owners).
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('tenants') AND attname = 'notify_emails' AND NOT attisdropped) THEN
    ALTER TABLE tenants ADD COLUMN notify_emails text[];
  END IF;
  -- Units: everything that existed before belongs to the matriz. A member with no unit sees the whole company.
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('tenant_members') AND attname = 'unit_id' AND NOT attisdropped) THEN
    ALTER TABLE tenant_members ADD COLUMN unit_id text;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('estimates') AND attname = 'unit_id' AND NOT attisdropped) THEN
    ALTER TABLE estimates ADD COLUMN unit_id text NOT NULL DEFAULT 'matriz';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('customer_sessions') AND attname = 'unit_id' AND NOT attisdropped) THEN
    ALTER TABLE customer_sessions ADD COLUMN unit_id text NOT NULL DEFAULT 'matriz';
  END IF;
  -- Each unit has its own catalog: the same box ID can exist in two units.
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('storage_boxes') AND attname = 'unit_id' AND NOT attisdropped) THEN
    ALTER TABLE storage_boxes ADD COLUMN unit_id text NOT NULL DEFAULT 'matriz';
    ALTER TABLE storage_boxes DROP CONSTRAINT IF EXISTS storage_boxes_pkey;
    ALTER TABLE storage_boxes ADD PRIMARY KEY (tenant_id, unit_id, box_id);
  END IF;
  -- Boxes of this size free right now; null when the company does not track it (only Pausar/Ativar counts).
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('storage_boxes') AND attname = 'free_count' AND NOT attisdropped) THEN
    ALTER TABLE storage_boxes ADD COLUMN free_count integer CHECK (free_count >= 0);
  END IF;
  -- Neighbourhood or address of a unit, shown to customers choosing where to store (optional).
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('tenant_units') AND attname = 'address' AND NOT attisdropped) THEN
    ALTER TABLE tenant_units ADD COLUMN address text;
  END IF;
  -- A quote the customer sent to another unit than the one of their link keeps where it came from.
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('quote_requests') AND attname = 'origin_unit_id' AND NOT attisdropped) THEN
    ALTER TABLE quote_requests ADD COLUMN origin_unit_id text;
  END IF;
  -- How many boxes of this size the unit has in all (null when not filled in).
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('storage_boxes') AND attname = 'total_count' AND NOT attisdropped) THEN
    ALTER TABLE storage_boxes ADD COLUMN total_count integer CHECK (total_count >= 0);
  END IF;
  -- Subscription of a client company: plan, monthly price, payment link (Mercado Pago) and the date it is paid until.
  -- With paid_until empty the company is not billed (the platform's own operation, courtesy accounts).
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('tenants') AND attname = 'paid_until' AND NOT attisdropped) THEN
    ALTER TABLE tenants ADD COLUMN plan text, ADD COLUMN plan_price numeric(10,2), ADD COLUMN payment_url text, ADD COLUMN paid_until date;
  END IF;
  -- Appearance of the customer page and the panel: main color, a short welcome and a small logo (kept in the database).
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('tenants') AND attname = 'brand_color' AND NOT attisdropped) THEN
    ALTER TABLE tenants ADD COLUMN brand_color text, ADD COLUMN welcome_text text, ADD COLUMN logo bytea, ADD COLUMN logo_mime text, ADD COLUMN logo_updated_at timestamptz;
  END IF;
  -- Limits of one company above or below its plan (null: the plan's).
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('tenants') AND attname = 'max_units' AND NOT attisdropped) THEN
    ALTER TABLE tenants ADD COLUMN max_units integer, ADD COLUMN max_members integer, ADD COLUMN max_estimates integer;
  END IF;
  -- AI that analyses this company's photos (null: the site's VISION_PROVIDER and model).
  IF NOT EXISTS (SELECT 1 FROM pg_attribute WHERE attrelid = to_regclass('tenants') AND attname = 'vision_provider' AND NOT attisdropped) THEN
    ALTER TABLE tenants ADD COLUMN vision_provider text, ADD COLUMN vision_model text;
  END IF;
  -- Supabase publishes the public schema through its Data API. With RLS on and no policies, the
  -- publishable/anon key reads nothing; the API connects as the tables' owner and is not affected.
  FOREACH t IN ARRAY ARRAY['tenants', 'tenant_members', 'customer_sessions', 'rate_limits', 'image_assets', 'storage_boxes', 'estimates', 'audit_events', 'quote_requests', 'password_resets', 'tenant_units', 'plans'] LOOP
    IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = to_regclass(t)) THEN
      EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    END IF;
  END LOOP;
END $$;
INSERT INTO tenant_units(tenant_id, id, name, kind) SELECT id, 'matriz', 'Matriz', 'matriz' FROM tenants ON CONFLICT DO NOTHING;
`;
