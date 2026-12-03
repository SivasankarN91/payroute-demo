import crypto from 'node:crypto';
import { promisify } from 'node:util';
import type { Db } from './db.js';
import { ApiError } from '../shared/http.js';

/**
 * People on the platform besides platform admins:
 *   - brand users: staff of a brand who sign in to that brand's CRM (role ADMIN or AGENT)
 *   - customers:   end users of a brand who sign in to the brand's client portal
 * Passwords are hashed with scrypt + a random salt. Logins create a session whose bearer token
 * is returned once; only its SHA-256 is stored.
 */
const scrypt = promisify(crypto.scrypt) as (pwd: string, salt: Buffer, keylen: number) => Promise<Buffer>;
const SESSION_HOURS = 12;

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  const hash = await scrypt(password, salt, 32);
  return `scrypt$${salt.toString('hex')}$${hash.toString('hex')}`;
}

export async function verifyPassword(password: string, stored: string | null): Promise<boolean> {
  if (!stored) return false;
  const [scheme, saltHex, hashHex] = stored.split('$');
  if (scheme !== 'scrypt' || !saltHex || !hashHex) return false;
  const expected = Buffer.from(hashHex, 'hex');
  const actual = await scrypt(password, Buffer.from(saltHex, 'hex'), expected.length);
  return crypto.timingSafeEqual(expected, actual);
}

/** Readable one-time password for accounts created by someone else, e.g. "Kite-4821-Moss". */
export function temporaryPassword(): string {
  const words = ['Kite', 'Moss', 'Pine', 'Reef', 'Dune', 'Fern', 'Lark', 'Opal', 'Sage', 'Tide', 'Wren', 'Cove'];
  const pick = () => words[crypto.randomInt(words.length)];
  return `${pick()}-${crypto.randomInt(1000, 9999)}-${pick()}`;
}

export function validatePassword(password: unknown): string {
  if (typeof password !== 'string' || password.length < 8 || password.length > 100) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'password must be 8-100 characters');
  }
  return password;
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export function validateEmail(email: unknown): string {
  if (typeof email !== 'string' || !EMAIL_RE.test(email.trim()) || email.length > 120) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'a valid email is required');
  }
  return email.trim().toLowerCase();
}

export function slugify(name: string): string {
  return name
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

const iso = (v: unknown) => (v ? new Date(v as string).toISOString() : null);

/* ------------------------------------------------------------------ sessions */

export type SessionKind = 'CRM' | 'CUSTOMER';
const tokenHash = (t: string) => crypto.createHash('sha256').update(t).digest('hex');

export async function createSession(db: Db, kind: SessionKind, subjectId: string, brandId: string) {
  const token = `${kind === 'CRM' ? 'crm' : 'cus'}_sess_${crypto.randomBytes(24).toString('hex')}`;
  const expiresAt = new Date(Date.now() + SESSION_HOURS * 3600_000);
  await db.query('INSERT INTO sessions (token_hash, kind, subject_id, brand_id, expires_at) VALUES ($1, $2, $3, $4, $5)', [
    tokenHash(token),
    kind,
    subjectId,
    brandId,
    expiresAt.toISOString(),
  ]);
  return { token, expiresAt: expiresAt.toISOString() };
}

export async function getSession(db: Db, token: string, kind: SessionKind) {
  const { rows } = await db.query(
    'SELECT subject_id, brand_id FROM sessions WHERE token_hash = $1 AND kind = $2 AND expires_at > now()',
    [tokenHash(token), kind],
  );
  return rows[0] ? { subjectId: rows[0].subject_id as string, brandId: rows[0].brand_id as string } : null;
}

export async function deleteSession(db: Db, token: string) {
  await db.query('DELETE FROM sessions WHERE token_hash = $1', [tokenHash(token)]);
}

/** Ends every session of a person, e.g. after blocking them or resetting their password. */
export async function deleteSessionsFor(db: Db, kind: SessionKind, subjectId: string) {
  await db.query('DELETE FROM sessions WHERE kind = $1 AND subject_id = $2', [kind, subjectId]);
}

/* ------------------------------------------------------------------ brand (CRM) users */

export interface BrandUser {
  id: string;
  brandId: string;
  email: string;
  name: string;
  role: 'ADMIN' | 'AGENT';
  status: 'ACTIVE' | 'DISABLED';
  lastLoginAt: string | null;
  createdAt: string;
}

const toUser = (r: any): BrandUser => ({
  id: r.id,
  brandId: r.brand_id,
  email: r.email,
  name: r.name,
  role: r.role,
  status: r.status,
  lastLoginAt: iso(r.last_login_at),
  createdAt: iso(r.created_at)!,
});

export async function listBrandUsers(db: Db, brandId: string): Promise<BrandUser[]> {
  const { rows } = await db.query('SELECT * FROM brand_users WHERE brand_id = $1 ORDER BY created_at', [brandId]);
  return rows.map(toUser);
}

export async function getBrandUser(db: Db, brandId: string, id: string): Promise<BrandUser | null> {
  const { rows } = await db.query('SELECT * FROM brand_users WHERE brand_id = $1 AND id = $2', [brandId, id]);
  return rows[0] ? toUser(rows[0]) : null;
}

export async function createBrandUser(
  db: Db,
  brandId: string,
  body: { email?: unknown; name?: unknown; role?: unknown; password?: unknown },
  fixed?: { id?: string },
): Promise<{ user: BrandUser; temporaryPassword: string | null }> {
  const email = validateEmail(body.email);
  const name = typeof body.name === 'string' && body.name.trim().length >= 2 ? body.name.trim().slice(0, 60) : null;
  if (!name) throw new ApiError(400, 'VALIDATION_ERROR', 'name is required (min 2 characters)');
  const role = body.role === undefined ? 'AGENT' : body.role;
  if (role !== 'ADMIN' && role !== 'AGENT') throw new ApiError(400, 'VALIDATION_ERROR', 'role must be ADMIN or AGENT');
  const temp = body.password === undefined ? temporaryPassword() : null;
  const password = temp ?? validatePassword(body.password);
  const dup = await db.query('SELECT 1 FROM brand_users WHERE brand_id = $1 AND email = $2', [brandId, email]);
  if (dup.rows.length) throw new ApiError(409, 'USER_EXISTS', `${email} already has a CRM login for this brand`);
  const id = fixed?.id ?? `usr_${crypto.randomBytes(8).toString('hex')}`;
  await db.query('INSERT INTO brand_users (id, brand_id, email, name, role, password_hash) VALUES ($1, $2, $3, $4, $5, $6)', [
    id,
    brandId,
    email,
    name,
    role,
    await hashPassword(password),
  ]);
  return { user: (await getBrandUser(db, brandId, id))!, temporaryPassword: temp };
}

export async function updateBrandUser(db: Db, brandId: string, id: string, body: { role?: unknown; status?: unknown; name?: unknown }) {
  const u = await getBrandUser(db, brandId, id);
  if (!u) throw new ApiError(404, 'USER_NOT_FOUND', 'CRM user not found');
  const role = body.role ?? u.role;
  const status = body.status ?? u.status;
  const name = typeof body.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 60) : u.name;
  if (role !== 'ADMIN' && role !== 'AGENT') throw new ApiError(400, 'VALIDATION_ERROR', 'role must be ADMIN or AGENT');
  if (status !== 'ACTIVE' && status !== 'DISABLED') throw new ApiError(400, 'VALIDATION_ERROR', 'status must be ACTIVE or DISABLED');
  // Never leave a brand without an active admin.
  if (u.role === 'ADMIN' && (role !== 'ADMIN' || status !== 'ACTIVE')) {
    const { rows } = await db.query(
      `SELECT count(*)::int AS n FROM brand_users WHERE brand_id = $1 AND role = 'ADMIN' AND status = 'ACTIVE' AND id <> $2`,
      [brandId, id],
    );
    if (rows[0].n === 0) throw new ApiError(409, 'LAST_ADMIN', 'A brand must keep at least one active CRM admin');
  }
  await db.query('UPDATE brand_users SET role = $3, status = $4, name = $5 WHERE brand_id = $1 AND id = $2', [brandId, id, role, status, name]);
  if (status === 'DISABLED') await deleteSessionsFor(db, 'CRM', id);
  return (await getBrandUser(db, brandId, id))!;
}

export async function resetBrandUserPassword(db: Db, brandId: string, id: string): Promise<{ user: BrandUser; temporaryPassword: string }> {
  const u = await getBrandUser(db, brandId, id);
  if (!u) throw new ApiError(404, 'USER_NOT_FOUND', 'CRM user not found');
  const temp = temporaryPassword();
  await db.query('UPDATE brand_users SET password_hash = $3 WHERE brand_id = $1 AND id = $2', [brandId, id, await hashPassword(temp)]);
  await deleteSessionsFor(db, 'CRM', id);
  return { user: u, temporaryPassword: temp };
}

export async function loginBrandUser(db: Db, brandId: string, emailRaw: unknown, password: unknown) {
  const email = typeof emailRaw === 'string' ? emailRaw.trim().toLowerCase() : '';
  const { rows } = await db.query('SELECT * FROM brand_users WHERE brand_id = $1 AND email = $2', [brandId, email]);
  const ok = rows[0] && (await verifyPassword(String(password ?? ''), rows[0].password_hash));
  // Same answer for "no such user" and "wrong password", so emails can't be probed.
  if (!ok) throw new ApiError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
  if (rows[0].status !== 'ACTIVE') throw new ApiError(403, 'USER_DISABLED', 'This CRM login is disabled');
  await db.query('UPDATE brand_users SET last_login_at = now() WHERE id = $1', [rows[0].id]);
  const session = await createSession(db, 'CRM', rows[0].id, brandId);
  return { ...session, user: toUser(rows[0]) };
}

/* ------------------------------------------------------------------ customers */

export type KycStatus = 'PENDING' | 'VERIFIED' | 'REJECTED';

export interface Customer {
  id: string;
  brandId: string;
  email: string;
  name: string;
  country: string | null;
  status: 'ACTIVE' | 'BLOCKED';
  kycStatus: KycStatus;
  source: string;
  createdAt: string;
  updatedAt: string;
}

const toCustomer = (r: any): Customer => ({
  id: r.id,
  brandId: r.brand_id,
  email: r.email,
  name: r.name,
  country: r.country ? String(r.country).trim() : null,
  status: r.status,
  kycStatus: r.kyc_status,
  source: r.source,
  createdAt: iso(r.created_at)!,
  updatedAt: iso(r.updated_at)!,
});

export async function getCustomer(db: Db, brandId: string, id: string): Promise<Customer | null> {
  const { rows } = await db.query('SELECT * FROM customers WHERE brand_id = $1 AND id = $2', [brandId, id]);
  return rows[0] ? toCustomer(rows[0]) : null;
}

export async function listCustomers(db: Db, brandId: string, f: { q?: string; kycStatus?: string; status?: string; limit?: number }) {
  const where = ['c.brand_id = $1'];
  const params: unknown[] = [brandId];
  if (f.kycStatus) {
    params.push(f.kycStatus);
    where.push(`c.kyc_status = $${params.length}`);
  }
  if (f.status) {
    params.push(f.status);
    where.push(`c.status = $${params.length}`);
  }
  if (f.q) {
    params.push(`%${f.q.toLowerCase()}%`);
    where.push(`(lower(c.email) LIKE $${params.length} OR lower(c.name) LIKE $${params.length} OR lower(c.id) LIKE $${params.length})`);
  }
  params.push(Math.min(Math.max(f.limit ?? 100, 1), 500));
  const { rows } = await db.query(
    `SELECT c.*,
       (SELECT count(*)::int FROM payments p WHERE p.brand_id = c.brand_id AND p.customer_id = c.id) AS payment_count
     FROM customers c WHERE ${where.join(' AND ')} ORDER BY c.created_at DESC LIMIT $${params.length}`,
    params,
  );
  return rows.map((r: any) => ({ ...toCustomer(r), paymentCount: r.payment_count }));
}

function validateCountry(country: unknown): string | null {
  if (country === undefined || country === null || country === '') return null;
  if (typeof country !== 'string' || !/^[A-Za-z]{2}$/.test(country)) throw new ApiError(400, 'VALIDATION_ERROR', 'country must be a 2-letter code, e.g. IN');
  return country.toUpperCase();
}

export async function createCustomer(
  db: Db,
  brandId: string,
  body: { email?: unknown; name?: unknown; country?: unknown; password?: unknown },
  source: string,
  fixed?: { id?: string; kycStatus?: KycStatus },
): Promise<{ customer: Customer; temporaryPassword: string | null }> {
  const email = validateEmail(body.email);
  const name = typeof body.name === 'string' && body.name.trim().length >= 2 ? body.name.trim().slice(0, 80) : null;
  if (!name) throw new ApiError(400, 'VALIDATION_ERROR', 'name is required (min 2 characters)');
  const country = validateCountry(body.country);
  const temp = body.password === undefined ? temporaryPassword() : null;
  const password = temp ?? validatePassword(body.password);
  const dup = await db.query('SELECT 1 FROM customers WHERE brand_id = $1 AND email = $2', [brandId, email]);
  if (dup.rows.length) throw new ApiError(409, 'CUSTOMER_EXISTS', 'An account with this email already exists for this brand');
  const id = fixed?.id ?? `cus_${crypto.randomBytes(8).toString('hex')}`;
  await db.query(
    `INSERT INTO customers (id, brand_id, email, name, country, password_hash, kyc_status, source) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [id, brandId, email, name, country, await hashPassword(password), fixed?.kycStatus ?? 'PENDING', source],
  );
  return { customer: (await getCustomer(db, brandId, id))!, temporaryPassword: temp };
}

export async function updateCustomer(db: Db, brandId: string, id: string, body: { name?: unknown; country?: unknown; status?: unknown; kycStatus?: unknown }) {
  const c = await getCustomer(db, brandId, id);
  if (!c) throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
  const name = typeof body.name === 'string' && body.name.trim().length >= 2 ? body.name.trim().slice(0, 80) : c.name;
  const country = body.country === undefined ? c.country : validateCountry(body.country);
  const status = body.status ?? c.status;
  const kyc = body.kycStatus ?? c.kycStatus;
  if (status !== 'ACTIVE' && status !== 'BLOCKED') throw new ApiError(400, 'VALIDATION_ERROR', 'status must be ACTIVE or BLOCKED');
  if (!['PENDING', 'VERIFIED', 'REJECTED'].includes(String(kyc))) throw new ApiError(400, 'VALIDATION_ERROR', 'kycStatus must be PENDING, VERIFIED or REJECTED');
  await db.query(
    'UPDATE customers SET name = $3, country = $4, status = $5, kyc_status = $6, updated_at = now() WHERE brand_id = $1 AND id = $2',
    [brandId, id, name, country, status, kyc],
  );
  if (status === 'BLOCKED') await deleteSessionsFor(db, 'CUSTOMER', id);
  return (await getCustomer(db, brandId, id))!;
}

export async function resetCustomerPassword(db: Db, brandId: string, id: string) {
  const c = await getCustomer(db, brandId, id);
  if (!c) throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
  const temp = temporaryPassword();
  await db.query('UPDATE customers SET password_hash = $3, updated_at = now() WHERE brand_id = $1 AND id = $2', [brandId, id, await hashPassword(temp)]);
  await deleteSessionsFor(db, 'CUSTOMER', id);
  return { customer: c, temporaryPassword: temp };
}

export async function loginCustomer(db: Db, brandId: string, emailRaw: unknown, password: unknown) {
  const email = typeof emailRaw === 'string' ? emailRaw.trim().toLowerCase() : '';
  const { rows } = await db.query('SELECT * FROM customers WHERE brand_id = $1 AND email = $2', [brandId, email]);
  const ok = rows[0] && (await verifyPassword(String(password ?? ''), rows[0].password_hash));
  if (!ok) throw new ApiError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
  if (rows[0].status !== 'ACTIVE') throw new ApiError(403, 'CUSTOMER_BLOCKED', 'This account is blocked. Please contact support.');
  const session = await createSession(db, 'CUSTOMER', rows[0].id, brandId);
  return { ...session, customer: toCustomer(rows[0]) };
}

/**
 * Money-movement rules for REGISTERED customers of the brand:
 *   blocked -> nothing; KYC not VERIFIED -> no withdrawals.
 * A customerId the brand never registered here (a server-to-server merchant integration that keeps
 * its own customer records) is not checked: the brand's own system owns KYC in that case.
 */
export async function assertCustomerMayPay(db: Db, brandId: string, customerId: string | null | undefined, type: 'DEPOSIT' | 'WITHDRAWAL') {
  if (!customerId) return;
  const c = await getCustomer(db, brandId, customerId);
  if (!c) return;
  if (c.status !== 'ACTIVE') throw new ApiError(403, 'CUSTOMER_BLOCKED', 'Customer is blocked');
  if (type === 'WITHDRAWAL' && c.kycStatus !== 'VERIFIED') {
    throw new ApiError(403, 'KYC_REQUIRED', `Withdrawals need verified KYC (current status: ${c.kycStatus})`, { kycStatus: c.kycStatus });
  }
}
