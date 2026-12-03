import pg from 'pg';
import type { Logger } from '../shared/logger.js';

/**
 * Database access. With DATABASE_URL set (docker compose / CI) we use a real PostgreSQL
 * server through `pg`. Without it we start PGlite, an in-process PostgreSQL build, so the
 * whole demo also runs on a laptop without Docker. Both expose the same query() shape.
 */
export interface Db {
  query<T = any>(sql: string, params?: unknown[]): Promise<{ rows: T[] }>;
  exec(sql: string): Promise<void>;
  kind: 'postgres' | 'pglite';
}

const SCHEMA = `
-- Configuration -------------------------------------------------------------
-- A PSP account (merchant account / MID) on one of the built-in provider integrations.
CREATE TABLE IF NOT EXISTS psp_accounts (
  id               TEXT PRIMARY KEY,
  provider         TEXT NOT NULL,
  name             TEXT NOT NULL,
  base_url         TEXT NOT NULL,
  client_id        TEXT NOT NULL,
  client_secret    TEXT NOT NULL,   -- demo only: a real system keeps secrets in a vault/KMS
  webhook_secret   TEXT NOT NULL,
  supported_types  JSONB NOT NULL,
  limits           JSONB NOT NULL,  -- {"USD": {"min": 1, "max": 1000}, ...}
  priority         INT NOT NULL DEFAULT 100,
  enabled          BOOLEAN NOT NULL DEFAULT true,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- A brand = a client/merchant using the platform.
CREATE TABLE IF NOT EXISTS brands (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL UNIQUE,
  slug             TEXT NOT NULL UNIQUE,  -- used in the brand's CRM and client portal URLs
  status           TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
  api_key_hash     TEXT NOT NULL UNIQUE, -- only the SHA-256 of the key is stored
  api_key_prefix   TEXT NOT NULL,
  allowed_origins  JSONB NOT NULL DEFAULT '[]'::jsonb,
  callback_url     TEXT,
  callback_secret  TEXT NOT NULL,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS brand_psp_accounts (
  brand_id        TEXT NOT NULL REFERENCES brands(id),
  psp_account_id  TEXT NOT NULL REFERENCES psp_accounts(id),
  PRIMARY KEY (brand_id, psp_account_id)
);

-- People ------------------------------------------------------------------------
-- Staff of a brand who use the brand's CRM (back office).
CREATE TABLE IF NOT EXISTS brand_users (
  id             TEXT PRIMARY KEY,
  brand_id       TEXT NOT NULL REFERENCES brands(id),
  email          TEXT NOT NULL,
  name           TEXT NOT NULL,
  role           TEXT NOT NULL CHECK (role IN ('ADMIN','AGENT')),
  password_hash  TEXT NOT NULL,            -- scrypt, salted
  status         TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','DISABLED')),
  last_login_at  TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (brand_id, email)
);

-- End users of a brand (they deposit / withdraw on the brand's client portal).
CREATE TABLE IF NOT EXISTS customers (
  id             TEXT PRIMARY KEY,
  brand_id       TEXT NOT NULL REFERENCES brands(id),
  email          TEXT NOT NULL,
  name           TEXT NOT NULL,
  country        CHAR(2),
  password_hash  TEXT,
  status         TEXT NOT NULL DEFAULT 'ACTIVE' CHECK (status IN ('ACTIVE','BLOCKED')),
  kyc_status     TEXT NOT NULL DEFAULT 'PENDING' CHECK (kyc_status IN ('PENDING','VERIFIED','REJECTED')),
  source         TEXT NOT NULL,            -- 'self-signup' or 'crm:<user email>'
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (brand_id, email)
);

-- Login sessions for CRM users and customers (only a hash of the bearer token is stored).
CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT PRIMARY KEY,
  kind        TEXT NOT NULL CHECK (kind IN ('CRM','CUSTOMER')),
  subject_id  TEXT NOT NULL,
  brand_id    TEXT NOT NULL,
  expires_at  TIMESTAMPTZ NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Transactions ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS payments (
  id                 TEXT PRIMARY KEY,
  brand_id           TEXT NOT NULL REFERENCES brands(id),
  type               TEXT NOT NULL CHECK (type IN ('DEPOSIT','WITHDRAWAL')),
  status             TEXT NOT NULL CHECK (status IN ('CREATED','AWAITING_APPROVAL','PENDING','SUCCESS','FAILED','REJECTED','REFUNDED')),
  amount             NUMERIC(18,2) NOT NULL CHECK (amount > 0),
  currency           CHAR(3) NOT NULL,
  customer_id        TEXT,
  description        TEXT,
  requested_psp_account_id TEXT,
  psp_account_id     TEXT,
  psp                TEXT,
  psp_reference      TEXT,
  decided_by         TEXT,
  decided_at         TIMESTAMPTZ,
  decision_reason    TEXT,
  settled_amount     NUMERIC(18,2),
  settled_currency   CHAR(3),
  fx_rate            NUMERIC(20,10),
  refunded_amount    NUMERIC(18,2) NOT NULL DEFAULT 0,
  failure_reason     TEXT,
  routing_attempts   JSONB NOT NULL DEFAULT '[]'::jsonb,
  created_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at         TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (refunded_amount <= amount)
);
CREATE INDEX IF NOT EXISTS idx_payments_account_created ON payments (psp_account_id, created_at);
CREATE INDEX IF NOT EXISTS idx_payments_status ON payments (status);
CREATE INDEX IF NOT EXISTS idx_payments_brand_customer ON payments (brand_id, customer_id);

-- Signed status callbacks we send to the brand's callback URL.
CREATE TABLE IF NOT EXISTS brand_notifications (
  id           BIGSERIAL PRIMARY KEY,
  brand_id     TEXT NOT NULL,
  payment_id   TEXT NOT NULL,
  event        TEXT NOT NULL,
  status       TEXT NOT NULL,
  url          TEXT NOT NULL,
  attempt      INT NOT NULL,
  http_status  INT,
  error        TEXT,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_brand_notifications_payment ON brand_notifications (payment_id);

CREATE TABLE IF NOT EXISTS payment_events (
  id          BIGSERIAL PRIMARY KEY,
  payment_id  TEXT NOT NULL REFERENCES payments(id),
  from_status TEXT,
  to_status   TEXT NOT NULL,
  source      TEXT NOT NULL,
  detail      JSONB,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payment_events_payment ON payment_events (payment_id);

CREATE TABLE IF NOT EXISTS refunds (
  id                    TEXT PRIMARY KEY,
  payment_id            TEXT NOT NULL REFERENCES payments(id),
  amount                NUMERIC(18,2) NOT NULL CHECK (amount > 0),
  status                TEXT NOT NULL,
  psp_refund_reference  TEXT,
  initiated_by          TEXT,
  created_at            TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS idempotency_keys (
  idem_key       TEXT NOT NULL,
  endpoint       TEXT NOT NULL,
  request_hash   TEXT NOT NULL,
  state          TEXT NOT NULL CHECK (state IN ('IN_PROGRESS','COMPLETED')),
  response_code  INT,
  response_body  JSONB,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (idem_key, endpoint)
);

CREATE TABLE IF NOT EXISTS webhook_events (
  id                BIGSERIAL PRIMARY KEY,
  psp               TEXT NOT NULL,              -- PSP account id the webhook was addressed to
  signature_valid   BOOLEAN NOT NULL,
  rejection_reason  TEXT,
  payment_id        TEXT,
  psp_reference     TEXT,
  result            TEXT,
  payload           TEXT NOT NULL,
  received_at       TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_webhook_events_payment ON webhook_events (payment_id);
`;

export async function createDb(log: Logger): Promise<Db> {
  const url = process.env.DATABASE_URL;
  let db: Db;
  if (url) {
    const pool = new pg.Pool({ connectionString: url, max: 10 });
    // Wait for Postgres (compose healthcheck should cover this, but be defensive).
    for (let attempt = 1; ; attempt++) {
      try {
        await pool.query('SELECT 1');
        break;
      } catch (e) {
        if (attempt >= 30) throw e;
        log.warn('db_not_ready_retrying', { attempt });
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
    db = {
      kind: 'postgres',
      query: async (sql, params) => ({ rows: (await pool.query(sql, params as any[])).rows }),
      exec: async (sql) => {
        await pool.query(sql);
      },
    };
  } else {
    const { PGlite } = await import('@electric-sql/pglite');
    const lite = new PGlite();
    db = {
      kind: 'pglite',
      query: async (sql, params) => ({ rows: (await lite.query<any>(sql, params as any[])).rows }),
      exec: async (sql) => {
        await lite.exec(sql);
      },
    };
    log.warn('using_embedded_pglite', { note: 'DATABASE_URL not set; data is in-memory and lost on restart' });
  }
  await db.exec(SCHEMA);
  log.info('db_ready', { kind: db.kind });
  return db;
}
