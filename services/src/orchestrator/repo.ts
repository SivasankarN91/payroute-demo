import crypto from 'node:crypto';
import type { Db } from './db.js';
import { canTransition, type PaymentStatus } from './stateMachine.js';

export interface PaymentRow {
  id: string;
  brand_id: string;
  brand_name?: string | null;
  type: 'DEPOSIT' | 'WITHDRAWAL';
  status: PaymentStatus;
  amount: string | number;
  currency: string;
  customer_id: string | null;
  description: string | null;
  requested_psp_account_id: string | null;
  psp_account_id: string | null;
  psp_account_name?: string | null;
  customer_name?: string | null;
  customer_email?: string | null;
  psp: string | null;
  psp_reference: string | null;
  decided_by: string | null;
  decided_at: Date | string | null;
  decision_reason: string | null;
  settled_amount: string | number | null;
  settled_currency: string | null;
  fx_rate: string | number | null;
  refunded_amount: string | number;
  failure_reason: string | null;
  routing_attempts: RoutingAttempt[];
  created_at: Date | string;
  updated_at: Date | string;
}

export interface RoutingAttempt {
  pspAccountId: string;
  psp: string; // provider
  outcome: 'ACCEPTED' | 'SKIPPED_UNHEALTHY' | 'TIMEOUT' | 'NETWORK_ERROR' | 'HTTP_5XX' | 'DECLINED' | 'HTTP_4XX';
  httpStatus?: number | null;
  latencyMs?: number;
  message?: string;
  at: string;
}

export const newId = (prefix: string) => `${prefix}_${crypto.randomBytes(12).toString('hex')}`;

const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const iso = (v: Date | string) => (v instanceof Date ? v.toISOString() : new Date(v).toISOString());

/** Public JSON shape of a payment. */
export function toApi(row: PaymentRow) {
  return {
    id: row.id,
    brandId: row.brand_id,
    brandName: row.brand_name ?? null,
    type: row.type,
    status: row.status,
    amount: Number(row.amount),
    currency: row.currency.trim(),
    customerId: row.customer_id,
    customerName: row.customer_name ?? null,
    customerEmail: row.customer_email ?? null,
    description: row.description,
    requestedPspAccountId: row.requested_psp_account_id,
    routingMode: row.requested_psp_account_id ? 'SELECTED' : 'AUTO',
    pspAccountId: row.psp_account_id,
    pspAccountName: row.psp_account_name ?? null,
    psp: row.psp,
    pspReference: row.psp_reference,
    approval:
      row.type === 'WITHDRAWAL'
        ? {
            required: true,
            decidedBy: row.decided_by,
            decidedAt: row.decided_at ? iso(row.decided_at) : null,
            reason: row.decision_reason,
          }
        : null,
    settlement:
      row.settled_amount === null
        ? null
        : { amount: n(row.settled_amount), currency: row.settled_currency?.trim() ?? null, fxRate: n(row.fx_rate) },
    refundedAmount: Number(row.refunded_amount),
    failureReason: row.failure_reason,
    routingAttempts: row.routing_attempts ?? [],
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  };
}

const SELECT = `SELECT p.*, a.name AS psp_account_name, b.name AS brand_name, c.name AS customer_name, c.email AS customer_email
  FROM payments p LEFT JOIN psp_accounts a ON a.id = p.psp_account_id LEFT JOIN brands b ON b.id = p.brand_id
  LEFT JOIN customers c ON c.id = p.customer_id AND c.brand_id = p.brand_id`;

export async function getPayment(db: Db, id: string): Promise<PaymentRow | null> {
  const { rows } = await db.query<PaymentRow>(`${SELECT} WHERE p.id = $1`, [id]);
  return rows[0] ?? null;
}

export async function getEvents(db: Db, id: string) {
  const { rows } = await db.query(
    'SELECT from_status, to_status, source, detail, created_at FROM payment_events WHERE payment_id = $1 ORDER BY id',
    [id],
  );
  return rows.map((r: any) => ({ from: r.from_status, to: r.to_status, source: r.source, detail: r.detail, at: iso(r.created_at) }));
}

export async function addEvent(db: Db, paymentId: string, from: string | null, to: string, source: string, detail?: unknown) {
  await db.query(
    'INSERT INTO payment_events (payment_id, from_status, to_status, source, detail) VALUES ($1, $2, $3, $4, $5::text::jsonb)',
    [paymentId, from, to, source, detail === undefined ? null : JSON.stringify(detail)],
  );
}

export async function insertPayment(
  db: Db,
  p: {
    id: string;
    brandId: string;
    type: string;
    status: PaymentStatus;
    amount: number;
    currency: string;
    customerId?: string;
    description?: string;
    requestedPspAccountId?: string;
  },
): Promise<void> {
  await db.query(
    `INSERT INTO payments (id, brand_id, type, status, amount, currency, customer_id, description, requested_psp_account_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
    [p.id, p.brandId, p.type, p.status, p.amount, p.currency, p.customerId ?? null, p.description ?? null, p.requestedPspAccountId ?? null],
  );
  await addEvent(db, p.id, null, p.status, 'api');
}

/** Called after every successful state change (used for brand callbacks). */
type TransitionHook = (paymentId: string, from: PaymentStatus, to: PaymentStatus) => void;
let onTransition: TransitionHook | null = null;
export const setTransitionHook = (h: TransitionHook) => {
  onTransition = h;
};

const JSONB_COLUMNS = new Set(['routing_attempts']);

/**
 * Atomic, guarded state change: the UPDATE only matches when the row is still in `from`
 * (plus an optional extra guard), so two racing webhooks / operators cannot both apply.
 * Returns null when the guard did not match.
 */
export async function transition(
  db: Db,
  id: string,
  from: PaymentStatus,
  to: PaymentStatus,
  source: string,
  patch: Record<string, unknown> = {},
  detail?: unknown,
  extraGuard?: string,
): Promise<PaymentRow | null> {
  if (!canTransition(from, to)) throw new Error(`Illegal transition ${from} -> ${to}`);
  const sets = ['status = $1', 'updated_at = now()'];
  const params: unknown[] = [to];
  for (const [col, val] of Object.entries(patch)) {
    if (!/^[a-z_]+$/.test(col)) throw new Error(`bad column ${col}`);
    if (val === 'NOW()') {
      sets.push(`${col} = now()`);
      continue;
    }
    params.push(JSONB_COLUMNS.has(col) ? JSON.stringify(val) : val);
    sets.push(JSONB_COLUMNS.has(col) ? `${col} = $${params.length}::text::jsonb` : `${col} = $${params.length}`);
  }
  params.push(id, from);
  const { rows } = await db.query<PaymentRow>(
    `UPDATE payments SET ${sets.join(', ')} WHERE id = $${params.length - 1} AND status = $${params.length}
     ${extraGuard ? `AND ${extraGuard}` : ''} RETURNING *`,
    params,
  );
  if (!rows[0]) return null;
  await addEvent(db, id, from, to, source, detail);
  onTransition?.(id, from, to);
  return rows[0];
}

export interface PaymentFilter {
  brandId?: string;
  status?: string;
  type?: string;
  currency?: string;
  pspAccountId?: string;
  customerId?: string;
  q?: string; // id, customer id or PSP reference
  limit?: number;
}

export async function listPayments(db: Db, f: PaymentFilter): Promise<PaymentRow[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  const eq = (col: string, val?: string) => {
    if (val) {
      params.push(val);
      where.push(`${col} = $${params.length}`);
    }
  };
  eq('p.brand_id', f.brandId);
  eq('p.status', f.status);
  eq('p.type', f.type);
  eq('p.currency', f.currency);
  eq('p.psp_account_id', f.pspAccountId);
  eq('p.customer_id', f.customerId);
  if (f.q) {
    params.push(`%${f.q.toLowerCase()}%`);
    where.push(
      `(lower(p.id) LIKE $${params.length} OR lower(coalesce(p.customer_id,'')) LIKE $${params.length} OR lower(coalesce(p.psp_reference,'')) LIKE $${params.length} OR lower(coalesce(c.email,'')) LIKE $${params.length})`,
    );
  }
  params.push(Math.min(Math.max(f.limit ?? 50, 1), 500));
  const { rows } = await db.query<PaymentRow>(
    `${SELECT} ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY p.created_at DESC, p.id LIMIT $${params.length}`,
    params,
  );
  return rows;
}

export async function getRefunds(db: Db, paymentId: string) {
  const { rows } = await db.query('SELECT * FROM refunds WHERE payment_id = $1 ORDER BY created_at', [paymentId]);
  return rows.map((r: any) => ({
    id: r.id,
    amount: Number(r.amount),
    status: r.status,
    pspRefundReference: r.psp_refund_reference,
    initiatedBy: r.initiated_by,
    createdAt: iso(r.created_at),
  }));
}
