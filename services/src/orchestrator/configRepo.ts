import crypto from 'node:crypto';
import type { Db } from './db.js';
import { ApiError } from '../shared/http.js';
import type { AmountLimit, PaymentType } from '../shared/pspProfiles.js';
import { config, PROVIDERS } from './config.js';
import { createBrandUser, slugify, validateEmail, type BrandUser } from './identity.js';

/* ------------------------------------------------------------------ PSP accounts */

export interface PspAccount {
  id: string;
  provider: string;
  name: string;
  baseUrl: string;
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
  supportedTypes: PaymentType[];
  limits: Record<string, AmountLimit>;
  priority: number;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

const iso = (v: unknown) => new Date(v as string).toISOString();

const toAccount = (r: any): PspAccount => ({
  id: r.id,
  provider: r.provider,
  name: r.name,
  baseUrl: r.base_url,
  clientId: r.client_id,
  clientSecret: r.client_secret,
  webhookSecret: r.webhook_secret,
  supportedTypes: r.supported_types,
  limits: r.limits,
  priority: Number(r.priority),
  enabled: r.enabled,
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
});

export const mask = (s: string) => (s.length <= 4 ? '••••' : `••••${s.slice(-4)}`);

/** Secrets never leave the API in clear text after they are saved. */
export const publicAccount = (a: PspAccount) => ({
  id: a.id,
  provider: a.provider,
  providerName: PROVIDERS[a.provider]?.displayName ?? a.provider,
  name: a.name,
  baseUrl: a.baseUrl,
  clientId: a.clientId,
  clientSecret: mask(a.clientSecret),
  webhookSecret: mask(a.webhookSecret),
  webhookUrl: `${config.publicUrl}/webhooks/${a.id}`,
  supportedTypes: a.supportedTypes,
  limits: a.limits,
  currencies: Object.keys(a.limits),
  priority: a.priority,
  enabled: a.enabled,
  settlementCurrency: PROVIDERS[a.provider]?.settlementCurrency ?? null,
  createdAt: a.createdAt,
  updatedAt: a.updatedAt,
});

export async function listAccounts(db: Db): Promise<PspAccount[]> {
  const { rows } = await db.query('SELECT * FROM psp_accounts ORDER BY priority, name');
  return rows.map(toAccount);
}

export async function getAccount(db: Db, id: string): Promise<PspAccount | null> {
  const { rows } = await db.query('SELECT * FROM psp_accounts WHERE id = $1', [id]);
  return rows[0] ? toAccount(rows[0]) : null;
}

const isHttpUrl = (s: unknown) => {
  if (typeof s !== 'string') return false;
  try {
    const u = new URL(s);
    return u.protocol === 'http:' || u.protocol === 'https:';
  } catch {
    return false;
  }
};

/** In the public demo, outbound URLs must stay on the demo server itself (no SSRF). */
export function outboundUrlProblem(url: string | null | undefined, field: string): string | null {
  if (!config.publicDemo || !url) return null;
  try {
    const host = new URL(url).hostname;
    return config.outboundHostAllowlist.includes(host)
      ? null
      : `${field}: this public demo only calls its own built-in services (${config.outboundHostAllowlist.join(', ')}); run it locally to use other hosts`;
  } catch {
    return null; // format errors are reported by the normal validation
  }
}

async function enforceDemoLimit(db: Db, table: 'brands' | 'psp_accounts', max: number) {
  if (!config.publicDemo) return;
  const { rows } = await db.query(`SELECT count(*)::int AS n FROM ${table}`);
  if (rows[0].n >= max) {
    throw new ApiError(429, 'DEMO_LIMIT_REACHED', `This public demo allows at most ${max} ${table === 'brands' ? 'brands' : 'PSP accounts'}; it resets when the server restarts`);
  }
}

export function validateAccountInput(body: any, existing?: PspAccount) {
  const errors: string[] = [];
  const b = body ?? {};
  const provider = existing?.provider ?? b.provider;
  if (!PROVIDERS[provider]) errors.push(`provider must be one of ${Object.keys(PROVIDERS).join(', ')}`);
  const pick = <T>(k: string, cur: T | undefined): T | undefined => (b[k] === undefined ? cur : b[k]);

  const name = pick<string>('name', existing?.name);
  if (typeof name !== 'string' || name.trim().length < 2 || name.length > 60) errors.push('name is required (2-60 characters)');
  const baseUrl = pick<string>('baseUrl', existing?.baseUrl);
  if (!isHttpUrl(baseUrl)) errors.push('baseUrl must be an http(s) URL');
  const baseProblem = outboundUrlProblem(baseUrl, 'baseUrl');
  if (baseProblem) errors.push(baseProblem);
  const clientId = pick<string>('clientId', existing?.clientId);
  if (typeof clientId !== 'string' || !clientId.trim()) errors.push('clientId is required');
  // Secrets: required on create; on update an empty value means "keep the current one".
  const secret = (k: 'clientSecret' | 'webhookSecret') => (b[k] ? String(b[k]) : existing?.[k]);
  const clientSecret = secret('clientSecret');
  const webhookSecret = secret('webhookSecret');
  if (!clientSecret) errors.push('clientSecret is required');
  if (!webhookSecret || webhookSecret.length < 8) errors.push('webhookSecret is required (min 8 characters)');

  const supportedTypes = pick<PaymentType[]>('supportedTypes', existing?.supportedTypes);
  if (!Array.isArray(supportedTypes) || !supportedTypes.length || supportedTypes.some((t) => t !== 'DEPOSIT' && t !== 'WITHDRAWAL')) {
    errors.push('supportedTypes must contain DEPOSIT and/or WITHDRAWAL');
  }
  const limits = pick<Record<string, AmountLimit>>('limits', existing?.limits);
  if (!limits || typeof limits !== 'object' || !Object.keys(limits).length) errors.push('limits must list at least one currency');
  else {
    for (const [ccy, l] of Object.entries(limits)) {
      if (!/^[A-Z]{3}$/.test(ccy)) errors.push(`limits: ${ccy} is not a 3-letter currency code`);
      if (!l || typeof l.min !== 'number' || typeof l.max !== 'number' || l.min <= 0 || l.max < l.min) {
        errors.push(`limits.${ccy}: min must be > 0 and max >= min`);
      }
    }
  }
  const priority = pick<number>('priority', existing?.priority ?? 100);
  if (!Number.isInteger(priority) || priority! < 1 || priority! > 1000) errors.push('priority must be an integer 1-1000');
  const enabled = pick<boolean>('enabled', existing?.enabled ?? true);
  if (typeof enabled !== 'boolean') errors.push('enabled must be true or false');
  if (errors.length) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid PSP account', errors);
  return {
    provider,
    name: name!.trim(),
    baseUrl: baseUrl!.replace(/\/+$/, ''),
    clientId: clientId!.trim(),
    clientSecret: clientSecret!,
    webhookSecret: webhookSecret!,
    supportedTypes: supportedTypes!,
    limits: limits!,
    priority: priority!,
    enabled: enabled!,
  };
}

export async function createAccount(db: Db, body: any, id = `psa_${crypto.randomBytes(8).toString('hex')}`): Promise<PspAccount> {
  await enforceDemoLimit(db, 'psp_accounts', config.publicDemoMaxPspAccounts);
  const v = validateAccountInput(body);
  await db.query(
    `INSERT INTO psp_accounts (id, provider, name, base_url, client_id, client_secret, webhook_secret, supported_types, limits, priority, enabled)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8::text::jsonb,$9::text::jsonb,$10,$11)`,
    [id, v.provider, v.name, v.baseUrl, v.clientId, v.clientSecret, v.webhookSecret, JSON.stringify(v.supportedTypes), JSON.stringify(v.limits), v.priority, v.enabled],
  );
  return (await getAccount(db, id))!;
}

export async function updateAccount(db: Db, id: string, body: any): Promise<PspAccount> {
  const existing = await getAccount(db, id);
  if (!existing) throw new ApiError(404, 'PSP_ACCOUNT_NOT_FOUND', `PSP account ${id} not found`);
  if (body?.provider && body.provider !== existing.provider) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'provider cannot be changed; create a new PSP account instead');
  }
  const v = validateAccountInput(body, existing);
  await db.query(
    `UPDATE psp_accounts SET name=$2, base_url=$3, client_id=$4, client_secret=$5, webhook_secret=$6,
       supported_types=$7::text::jsonb, limits=$8::text::jsonb, priority=$9, enabled=$10, updated_at=now() WHERE id=$1`,
    [id, v.name, v.baseUrl, v.clientId, v.clientSecret, v.webhookSecret, JSON.stringify(v.supportedTypes), JSON.stringify(v.limits), v.priority, v.enabled],
  );
  return (await getAccount(db, id))!;
}

/* ------------------------------------------------------------------ Brands */

export interface Brand {
  id: string;
  name: string;
  slug: string;
  status: 'ACTIVE' | 'DISABLED';
  apiKeyPrefix: string;
  allowedOrigins: string[];
  callbackUrl: string | null;
  callbackSecret: string;
  pspAccountIds: string[];
  createdAt: string;
  updatedAt: string;
}

export const hashKey = (key: string) => crypto.createHash('sha256').update(key).digest('hex');
export const newApiKey = () => `pk_test_${crypto.randomBytes(20).toString('hex')}`;
const newCallbackSecret = () => `whsec_brand_${crypto.randomBytes(16).toString('hex')}`;

async function assignments(db: Db, brandIds: string[]): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>(brandIds.map((id) => [id, []]));
  if (!brandIds.length) return map;
  const { rows } = await db.query(
    `SELECT ba.brand_id, ba.psp_account_id FROM brand_psp_accounts ba JOIN psp_accounts a ON a.id = ba.psp_account_id
     WHERE ba.brand_id = ANY($1) ORDER BY a.priority, a.name`,
    [brandIds],
  );
  for (const r of rows) map.get(r.brand_id)?.push(r.psp_account_id);
  return map;
}

const toBrand = (r: any, accountIds: string[]): Brand => ({
  id: r.id,
  name: r.name,
  slug: r.slug,
  status: r.status,
  apiKeyPrefix: r.api_key_prefix,
  allowedOrigins: r.allowed_origins ?? [],
  callbackUrl: r.callback_url,
  callbackSecret: r.callback_secret,
  pspAccountIds: accountIds,
  createdAt: iso(r.created_at),
  updatedAt: iso(r.updated_at),
});

export const publicBrand = (b: Brand, withSecret = false) => ({
  id: b.id,
  name: b.name,
  slug: b.slug,
  status: b.status,
  apiKeyPrefix: b.apiKeyPrefix,
  allowedOrigins: b.allowedOrigins,
  callbackUrl: b.callbackUrl,
  callbackSecret: withSecret ? b.callbackSecret : mask(b.callbackSecret),
  pspAccountIds: b.pspAccountIds,
  createdAt: b.createdAt,
  updatedAt: b.updatedAt,
});

export async function listBrands(db: Db): Promise<Brand[]> {
  const { rows } = await db.query('SELECT * FROM brands ORDER BY name');
  const a = await assignments(db, rows.map((r: any) => r.id));
  return rows.map((r: any) => toBrand(r, a.get(r.id) ?? []));
}

export async function getBrand(db: Db, id: string): Promise<Brand | null> {
  const { rows } = await db.query('SELECT * FROM brands WHERE id = $1', [id]);
  if (!rows[0]) return null;
  return toBrand(rows[0], (await assignments(db, [id])).get(id) ?? []);
}

export async function getBrandByApiKey(db: Db, apiKey: string): Promise<Brand | null> {
  const { rows } = await db.query('SELECT * FROM brands WHERE api_key_hash = $1', [hashKey(apiKey)]);
  if (!rows[0]) return null;
  return toBrand(rows[0], (await assignments(db, [rows[0].id])).get(rows[0].id) ?? []);
}

export async function getBrandBySlug(db: Db, slug: string): Promise<Brand | null> {
  const { rows } = await db.query('SELECT * FROM brands WHERE slug = $1', [String(slug ?? '').toLowerCase()]);
  if (!rows[0]) return null;
  return toBrand(rows[0], (await assignments(db, [rows[0].id])).get(rows[0].id) ?? []);
}

/** True if any ACTIVE brand allows this browser origin (used for CORS preflight, which carries no API key). */
export async function originAllowedByAnyBrand(db: Db, origin: string): Promise<boolean> {
  const { rows } = await db.query(`SELECT 1 FROM brands WHERE status = 'ACTIVE' AND allowed_origins ? $1 LIMIT 1`, [origin]);
  return rows.length > 0;
}

async function validateBrandInput(db: Db, body: any, existing?: Brand) {
  const b = body ?? {};
  const errors: string[] = [];
  const name = b.name === undefined ? existing?.name : b.name;
  if (typeof name !== 'string' || name.trim().length < 2 || name.length > 60) errors.push('name is required (2-60 characters)');
  const status = b.status === undefined ? existing?.status ?? 'ACTIVE' : b.status;
  if (status !== 'ACTIVE' && status !== 'DISABLED') errors.push('status must be ACTIVE or DISABLED');

  let origins: string[] = b.allowedOrigins === undefined ? existing?.allowedOrigins ?? [] : b.allowedOrigins;
  if (!Array.isArray(origins)) {
    errors.push('allowedOrigins must be a list of URLs');
    origins = [];
  }
  const normalised: string[] = [];
  for (const o of origins) {
    const raw = String(o).trim().replace(/\/+$/, '');
    if (!raw) continue;
    let ok = false;
    try {
      const u = new URL(raw);
      ok = (u.protocol === 'https:' || u.protocol === 'http:') && u.origin === raw;
    } catch {
      ok = false;
    }
    if (!ok) errors.push(`allowedOrigins: "${o}" must be an origin like https://shop.example.com (scheme + host + optional port, no path)`);
    else if (!normalised.includes(raw)) normalised.push(raw);
  }

  const callbackUrl = b.callbackUrl === undefined ? existing?.callbackUrl ?? null : b.callbackUrl || null;
  if (callbackUrl !== null && !isHttpUrl(callbackUrl)) errors.push('callbackUrl must be an http(s) URL');
  const cbProblem = outboundUrlProblem(callbackUrl, 'callbackUrl');
  if (cbProblem) errors.push(cbProblem);

  const accountIds: string[] = b.pspAccountIds === undefined ? existing?.pspAccountIds ?? [] : b.pspAccountIds;
  if (!Array.isArray(accountIds)) errors.push('pspAccountIds must be a list');
  else if (accountIds.length) {
    const { rows } = await db.query('SELECT id FROM psp_accounts WHERE id = ANY($1)', [accountIds]);
    const known = new Set(rows.map((r: any) => r.id));
    const unknown = accountIds.filter((id) => !known.has(id));
    if (unknown.length) errors.push(`unknown pspAccountIds: ${unknown.join(', ')}`);
  }
  if (errors.length) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid brand', errors);
  return { name: name!.trim(), status, allowedOrigins: normalised, callbackUrl, pspAccountIds: [...new Set(accountIds)] };
}

async function setAssignments(db: Db, brandId: string, accountIds: string[]) {
  await db.query('DELETE FROM brand_psp_accounts WHERE brand_id = $1', [brandId]);
  for (const a of accountIds) {
    await db.query('INSERT INTO brand_psp_accounts (brand_id, psp_account_id) VALUES ($1, $2)', [brandId, a]);
  }
}

/**
 * Creating a brand = onboarding a client: it gets an API key, a URL slug for its CRM and client
 * portal, and its first CRM admin (body.crmAdmin = {name, email}; a one-time password is generated
 * unless fixed.crmAdminPassword is given, as for the seeded demo brands).
 */
export async function createBrand(
  db: Db,
  body: any,
  fixed?: { id?: string; apiKey?: string; callbackSecret?: string; slug?: string; crmAdminId?: string; crmAdminPassword?: string },
): Promise<{ brand: Brand; apiKey: string; crmAdmin: { user: BrandUser; temporaryPassword: string | null } }> {
  await enforceDemoLimit(db, 'brands', config.publicDemoMaxBrands);
  const v = await validateBrandInput(db, body);
  const admin = body?.crmAdmin;
  if (!admin || typeof admin !== 'object') {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid brand', ['crmAdmin {name, email} is required: every brand gets its own CRM with a first admin']);
  }
  const adminEmail = validateEmail(admin.email);
  if (typeof admin.name !== 'string' || admin.name.trim().length < 2) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid brand', ['crmAdmin.name is required (min 2 characters)']);
  }
  const dup = await db.query('SELECT 1 FROM brands WHERE lower(name) = lower($1)', [v.name]);
  if (dup.rows.length) throw new ApiError(409, 'BRAND_EXISTS', `A brand named "${v.name}" already exists`);

  // URL slug from the name, made unique: "Acme Trading" -> acme-trading, acme-trading-2, ...
  const base = fixed?.slug ?? (slugify(v.name) || 'brand');
  let slug = base;
  for (let i = 2; (await db.query('SELECT 1 FROM brands WHERE slug = $1', [slug])).rows.length; i++) slug = `${base}-${i}`;

  const id = fixed?.id ?? `brd_${crypto.randomBytes(8).toString('hex')}`;
  const apiKey = fixed?.apiKey ?? newApiKey();
  await db.query(
    `INSERT INTO brands (id, name, slug, status, api_key_hash, api_key_prefix, allowed_origins, callback_url, callback_secret)
     VALUES ($1,$2,$3,$4,$5,$6,$7::text::jsonb,$8,$9)`,
    [id, v.name, slug, v.status, hashKey(apiKey), apiKey.slice(0, 12), JSON.stringify(v.allowedOrigins), v.callbackUrl, fixed?.callbackSecret ?? newCallbackSecret()],
  );
  await setAssignments(db, id, v.pspAccountIds);
  const crmAdmin = await createBrandUser(
    db,
    id,
    { email: adminEmail, name: admin.name, role: 'ADMIN', password: fixed?.crmAdminPassword },
    { id: fixed?.crmAdminId },
  );
  return { brand: (await getBrand(db, id))!, apiKey, crmAdmin };
}

export async function updateBrand(db: Db, id: string, body: any): Promise<Brand> {
  const existing = await getBrand(db, id);
  if (!existing) throw new ApiError(404, 'BRAND_NOT_FOUND', `Brand ${id} not found`);
  const v = await validateBrandInput(db, body, existing);
  const dup = await db.query('SELECT 1 FROM brands WHERE lower(name) = lower($1) AND id <> $2', [v.name, id]);
  if (dup.rows.length) throw new ApiError(409, 'BRAND_EXISTS', `A brand named "${v.name}" already exists`);
  await db.query(
    `UPDATE brands SET name=$2, status=$3, allowed_origins=$4::text::jsonb, callback_url=$5, updated_at=now() WHERE id=$1`,
    [id, v.name, v.status, JSON.stringify(v.allowedOrigins), v.callbackUrl],
  );
  await setAssignments(db, id, v.pspAccountIds);
  return (await getBrand(db, id))!;
}

export async function rotateBrandKey(db: Db, id: string): Promise<{ brand: Brand; apiKey: string }> {
  const apiKey = newApiKey();
  const { rows } = await db.query(
    'UPDATE brands SET api_key_hash=$2, api_key_prefix=$3, updated_at=now() WHERE id=$1 RETURNING id',
    [id, hashKey(apiKey), apiKey.slice(0, 12)],
  );
  if (!rows[0]) throw new ApiError(404, 'BRAND_NOT_FOUND', `Brand ${id} not found`);
  return { brand: (await getBrand(db, id))!, apiKey };
}

/** PSP accounts a brand may use right now (assigned + enabled), in priority order. */
export async function brandAccounts(db: Db, brandId: string): Promise<PspAccount[]> {
  const { rows } = await db.query(
    `SELECT a.* FROM psp_accounts a JOIN brand_psp_accounts ba ON ba.psp_account_id = a.id
     WHERE ba.brand_id = $1 AND a.enabled ORDER BY a.priority, a.name`,
    [brandId],
  );
  return rows.map(toAccount);
}
