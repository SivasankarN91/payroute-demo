import type { Db } from './db.js';
import type { Logger } from '../shared/logger.js';
import { ApiError } from '../shared/http.js';
import { toCents, fromCents, type PaymentType } from '../shared/pspProfiles.js';
import { config } from './config.js';
import { brandAccounts, getAccount, type Brand, type PspAccount } from './configRepo.js';
import { eligibleAccounts, ineligibleReason, isHealthy, recordFailure, recordSuccess } from './routing.js';
import { callPsp, PspCallError } from './pspClient.js';
import { addEvent, getPayment, insertPayment, newId, transition, type PaymentRow, type RoutingAttempt } from './repo.js';
import type { PaymentStatus } from './stateMachine.js';
import { notifyBrand } from './notifier.js';
import { assertCustomerMayPay } from './identity.js';

export interface CreatePaymentInput {
  type: PaymentType;
  amount: number;
  currency: string;
  customerId?: string;
  description?: string;
  pspAccountId?: string; // explicit PSP choice; omitted = AUTO routing with failover
}

const ZERO_DECIMAL = new Set(['KRW', 'JPY']);

export function validatePaymentInput(body: any, type: PaymentType): CreatePaymentInput {
  const errors: string[] = [];
  if (!body || typeof body !== 'object') throw new ApiError(400, 'VALIDATION_ERROR', 'Body must be a JSON object');
  const { amount, currency, customerId, description, pspAccountId } = body;
  if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) errors.push('amount must be a positive number');
  if (typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) errors.push('currency must be a 3-letter ISO code, e.g. USD');
  if (typeof amount === 'number' && typeof currency === 'string') {
    const decimals = ZERO_DECIMAL.has(currency) ? 0 : 2;
    if (Math.abs(amount * 10 ** decimals - Math.round(amount * 10 ** decimals)) > 1e-9) {
      errors.push(`amount supports at most ${decimals} decimal places for ${currency}`);
    }
  }
  if (customerId !== undefined && (typeof customerId !== 'string' || customerId.length > 64)) errors.push('customerId must be a string (max 64)');
  if (description !== undefined && (typeof description !== 'string' || description.length > 140)) errors.push('description must be a string (max 140)');
  if (pspAccountId !== undefined && pspAccountId !== null && (typeof pspAccountId !== 'string' || !pspAccountId)) errors.push('pspAccountId must be a string');
  if (errors.length) throw new ApiError(400, 'VALIDATION_ERROR', 'Invalid payment request', errors);
  return { type, amount, currency, customerId, description, pspAccountId: pspAccountId || undefined };
}

/** Candidate PSP accounts for a payment of this brand, honouring an explicit PSP choice. */
async function candidatesFor(db: Db, brandId: string, input: { type: PaymentType; currency: string; amount: number; pspAccountId?: string | null }) {
  const accounts = await brandAccounts(db, brandId);
  if (input.pspAccountId) {
    const chosen = accounts.find((a) => a.id === input.pspAccountId);
    if (!chosen) throw new ApiError(422, 'PSP_NOT_AVAILABLE', `PSP account ${input.pspAccountId} is not enabled for this brand`);
    const why = ineligibleReason(chosen, input.type, input.currency, input.amount);
    if (why) throw new ApiError(422, 'PSP_NOT_ELIGIBLE', `${chosen.name} cannot take this payment (${why})`, { reason: why });
    return { list: [chosen], explicit: true };
  }
  return { list: eligibleAccounts(accounts, input.type, input.currency, input.amount), explicit: false };
}

/**
 * Create a payment.
 *  - deposits are routed immediately
 *  - withdrawals are stored as AWAITING_APPROVAL and only routed after a back-office approval
 * The route is validated up front so a customer never gets a payment that can't go anywhere.
 */
export async function createPayment(db: Db, log: Logger, brand: Brand, input: CreatePaymentInput, requestId?: string): Promise<PaymentRow> {
  await assertCustomerMayPay(db, brand.id, input.customerId, input.type);
  const { list, explicit } = await candidatesFor(db, brand.id, input);
  if (list.length === 0) {
    throw new ApiError(422, 'NO_ROUTE', `No PSP enabled for ${brand.name} supports ${input.type} ${input.amount} ${input.currency}`);
  }
  const id = newId('pay');
  const status: PaymentStatus = input.type === 'WITHDRAWAL' ? 'AWAITING_APPROVAL' : 'CREATED';
  await insertPayment(db, {
    id,
    brandId: brand.id,
    type: input.type,
    status,
    amount: input.amount,
    currency: input.currency,
    customerId: input.customerId,
    description: input.description,
    requestedPspAccountId: input.pspAccountId,
  });
  log.info('payment_created', { requestId, paymentId: id, brandId: brand.id, type: input.type, amount: input.amount, currency: input.currency, routing: explicit ? input.pspAccountId : 'AUTO' });
  if (status === 'AWAITING_APPROVAL') {
    notifyBrand(db, log, id, 'payment.created', null, status);
    return (await getPayment(db, id))!;
  }
  await routePayment(db, log, id, 'CREATED', list, explicit, requestId);
  return (await getPayment(db, id))!;
}

/**
 * Send the payment to PSP accounts in order:
 *  - skip accounts whose circuit breaker is open (unless every candidate is down, or the PSP was chosen explicitly)
 *  - timeout / network error / 5xx: record the attempt and fail over to the next account (AUTO only)
 *  - business decline (422): stop, payment FAILED (never retry a decline elsewhere)
 */
async function routePayment(
  db: Db,
  log: Logger,
  id: string,
  from: 'CREATED' | 'AWAITING_APPROVAL',
  candidates: PspAccount[],
  explicit: boolean,
  requestId?: string,
) {
  const p = (await getPayment(db, id))!;
  const allDown = candidates.every((a) => !isHealthy(a.id));
  const attempts: RoutingAttempt[] = [];
  const at = () => new Date().toISOString();

  for (const acc of candidates) {
    if (!explicit && !allDown && !isHealthy(acc.id)) {
      attempts.push({ pspAccountId: acc.id, psp: acc.provider, outcome: 'SKIPPED_UNHEALTHY', at: at() });
      log.info('psp_skipped_unhealthy', { requestId, paymentId: id, pspAccountId: acc.id });
      continue;
    }
    const started = Date.now();
    try {
      const res = await callPsp(acc, log, 'POST', '/v1/payments', {
        merchantReference: id,
        type: p.type,
        amount: Number(p.amount),
        currency: p.currency.trim(),
        customerId: p.customer_id ?? undefined,
        callbackUrl: `${config.publicUrl}/webhooks/${acc.id}`,
      });
      recordSuccess(acc.id);
      attempts.push({ pspAccountId: acc.id, psp: acc.provider, outcome: 'ACCEPTED', httpStatus: 202, latencyMs: Date.now() - started, at: at() });
      log.info('psp_accepted', { requestId, paymentId: id, pspAccountId: acc.id, pspReference: res.pspReference });
      await transition(db, id, from, 'PENDING', 'router', {
        psp_account_id: acc.id,
        psp: acc.provider,
        psp_reference: res.pspReference,
        routing_attempts: attempts,
      }, { pspAccountId: acc.id, pspReference: res.pspReference });
      return;
    } catch (e) {
      if (!(e instanceof PspCallError)) throw e;
      attempts.push({
        pspAccountId: acc.id,
        psp: acc.provider,
        outcome: e.kind,
        httpStatus: e.httpStatus,
        latencyMs: Date.now() - started,
        message: e.message,
        at: at(),
      });
      if (e.retryableOnOtherPsp) {
        recordFailure(acc.id, e.kind);
        log.warn('psp_failover', { requestId, paymentId: id, pspAccountId: acc.id, reason: e.kind, httpStatus: e.httpStatus, explicit });
        continue;
      }
      const reason = `DECLINED_BY_PSP: ${e.body?.reason ?? e.message}`;
      log.warn('psp_declined', { requestId, paymentId: id, pspAccountId: acc.id, reason });
      await transition(db, id, from, 'FAILED', 'router', {
        psp_account_id: acc.id,
        psp: acc.provider,
        failure_reason: reason,
        routing_attempts: attempts,
      }, { reason });
      return;
    }
  }

  const reason = explicit ? 'SELECTED_PSP_UNAVAILABLE' : 'ALL_PSPS_UNAVAILABLE';
  log.error('routing_failed', { requestId, paymentId: id, reason, attempts: attempts.map((a) => `${a.pspAccountId}:${a.outcome}`) });
  await transition(db, id, from, 'FAILED', 'router', { failure_reason: reason, routing_attempts: attempts }, { reason });
}

/* ------------------------------------------------------------------ Back-office decisions */

const cleanOperator = (op: string) => op.replace(/[^\w .@+-]/g, '').slice(0, 80) || 'operator';

/**
 * Approve a withdrawal (done by the brand's own CRM staff): claim the decision atomically (two
 * operators clicking at once can't both send it to a PSP), re-check the customer, then route it
 * with the brand's CURRENT PSP configuration.
 */
export async function approvePayment(db: Db, log: Logger, id: string, operatorRaw: string, brandId: string, requestId?: string) {
  const operator = cleanOperator(operatorRaw);
  const p = await getPayment(db, id);
  if (!p || p.brand_id !== brandId) throw new ApiError(404, 'PAYMENT_NOT_FOUND', `Payment ${id} not found`);
  if (p.type !== 'WITHDRAWAL') throw new ApiError(422, 'APPROVAL_NOT_REQUIRED', 'Only withdrawals go through approval');
  if (p.status !== 'AWAITING_APPROVAL') throw new ApiError(409, 'INVALID_PAYMENT_STATE', `Payment is ${p.status}; only AWAITING_APPROVAL can be approved`);
  try {
    // The customer may have been blocked, or KYC revoked, since the request.
    await assertCustomerMayPay(db, brandId, p.customer_id, 'WITHDRAWAL');
  } catch (e) {
    if (e instanceof ApiError) throw new ApiError(409, 'CUSTOMER_NOT_ELIGIBLE', `Can't approve: ${e.message}. Reject it instead.`, { reason: e.code });
    throw e;
  }
  const claim = await db.query(
    `UPDATE payments SET decided_by = $2, decided_at = now(), updated_at = now()
     WHERE id = $1 AND status = 'AWAITING_APPROVAL' AND decided_by IS NULL RETURNING id`,
    [id, operator],
  );
  if (!claim.rows[0]) throw new ApiError(409, 'ALREADY_DECIDED', 'Another operator already decided this payment');
  await addEvent(db, id, 'AWAITING_APPROVAL', 'APPROVED', `crm:${operator}`, { decision: 'APPROVED' });
  log.info('withdrawal_approved', { requestId, paymentId: id, operator });

  let candidates: PspAccount[] = [];
  let explicit = false;
  try {
    const c = await candidatesFor(db, p.brand_id, {
      type: p.type,
      currency: p.currency.trim(),
      amount: Number(p.amount),
      pspAccountId: p.requested_psp_account_id,
    });
    candidates = c.list;
    explicit = c.explicit;
  } catch (e) {
    if (!(e instanceof ApiError)) throw e;
  }
  if (!candidates.length) {
    await transition(db, id, 'AWAITING_APPROVAL', 'FAILED', 'router', { failure_reason: 'NO_ROUTE_AT_APPROVAL' }, { reason: 'NO_ROUTE_AT_APPROVAL' });
  } else {
    await routePayment(db, log, id, 'AWAITING_APPROVAL', candidates, explicit, requestId);
  }
  return (await getPayment(db, id))!;
}

export async function rejectPayment(db: Db, log: Logger, id: string, operatorRaw: string, reason: unknown, brandId: string, requestId?: string) {
  const operator = cleanOperator(operatorRaw);
  if (typeof reason !== 'string' || reason.trim().length < 3 || reason.length > 200) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'reason is required (3-200 characters)');
  }
  const p = await getPayment(db, id);
  if (!p || p.brand_id !== brandId) throw new ApiError(404, 'PAYMENT_NOT_FOUND', `Payment ${id} not found`);
  if (p.type !== 'WITHDRAWAL') throw new ApiError(422, 'APPROVAL_NOT_REQUIRED', 'Only withdrawals go through approval');
  if (p.status !== 'AWAITING_APPROVAL') throw new ApiError(409, 'INVALID_PAYMENT_STATE', `Payment is ${p.status}; only AWAITING_APPROVAL can be rejected`);
  const done = await transition(
    db,
    id,
    'AWAITING_APPROVAL',
    'REJECTED',
    `crm:${operator}`,
    { decided_by: operator, decided_at: 'NOW()', decision_reason: reason.trim(), failure_reason: 'REJECTED_BY_OPERATOR' },
    { decision: 'REJECTED', reason: reason.trim() },
    'decided_by IS NULL',
  );
  if (!done) throw new ApiError(409, 'ALREADY_DECIDED', 'Another operator already decided this payment');
  log.info('withdrawal_rejected', { requestId, paymentId: id, operator, reason });
  return (await getPayment(db, id))!;
}

/* ------------------------------------------------------------------ Refunds */

/**
 * Refund rules:
 *  - only DEPOSITs can be refunded (422 REFUND_NOT_ALLOWED)
 *  - only SUCCESS payments (409 INVALID_PAYMENT_STATE)
 *  - partial refunds allowed; total refunded can never exceed the original amount (422)
 *  - the amount is reserved atomically before calling the PSP and released if the PSP fails
 * `brandId` scopes the lookup for merchant API calls; the back office passes none.
 */
export async function refundPayment(
  db: Db,
  log: Logger,
  id: string,
  body: any,
  opts: { brandId?: string; initiatedBy: string; requestId?: string },
) {
  const p = await getPayment(db, id);
  if (!p || (opts.brandId && p.brand_id !== opts.brandId)) throw new ApiError(404, 'PAYMENT_NOT_FOUND', `Payment ${id} not found`);
  if (p.type !== 'DEPOSIT') throw new ApiError(422, 'REFUND_NOT_ALLOWED', 'Only deposits can be refunded');
  if (p.status !== 'SUCCESS') {
    throw new ApiError(409, 'INVALID_PAYMENT_STATE', `Payment is ${p.status}; only SUCCESS payments can be refunded`);
  }
  const remainingCents = toCents(Number(p.amount)) - toCents(Number(p.refunded_amount));
  let amount: number;
  if (body?.amount === undefined || body?.amount === null) amount = fromCents(remainingCents);
  else if (typeof body.amount !== 'number' || !(body.amount > 0) || Math.abs(body.amount * 100 - Math.round(body.amount * 100)) > 1e-9) {
    throw new ApiError(400, 'VALIDATION_ERROR', 'amount must be a positive number with at most 2 decimals');
  } else amount = body.amount;
  if (toCents(amount) > remainingCents) {
    throw new ApiError(422, 'REFUND_EXCEEDS_REMAINING', `Refund ${amount} exceeds refundable amount ${fromCents(remainingCents)}`, {
      refundable: fromCents(remainingCents),
    });
  }

  const reserved = await db.query(
    `UPDATE payments SET refunded_amount = refunded_amount + $1, updated_at = now()
     WHERE id = $2 AND status = 'SUCCESS' AND refunded_amount + $1 <= amount RETURNING id`,
    [amount, id],
  );
  if (!reserved.rows[0]) throw new ApiError(409, 'REFUND_CONFLICT', 'Payment changed concurrently, retry the refund');

  const refundId = newId('rfd');
  const acc = p.psp_account_id ? await getAccount(db, p.psp_account_id) : null;
  try {
    if (!acc) throw new PspCallError('HTTP_4XX', null, null, 'PSP account no longer exists');
    const res = await callPsp(acc, log, 'POST', '/v1/refunds', { pspReference: p.psp_reference, amount, refundReference: refundId });
    await db.query(
      `INSERT INTO refunds (id, payment_id, amount, status, psp_refund_reference, initiated_by) VALUES ($1, $2, $3, 'SUCCESS', $4, $5)`,
      [refundId, id, amount, res.refundReference ?? null, opts.initiatedBy],
    );
    const fullyRefunded = toCents(amount) === remainingCents;
    if (fullyRefunded) await transition(db, id, 'SUCCESS', 'REFUNDED', `refund:${opts.initiatedBy}`, {}, { refundId, amount });
    else {
      await addEvent(db, id, 'SUCCESS', 'PARTIALLY_REFUNDED', `refund:${opts.initiatedBy}`, { refundId, amount });
      notifyBrand(db, log, id, 'payment.partially_refunded', 'SUCCESS', 'SUCCESS');
    }
    log.info('refund_succeeded', { requestId: opts.requestId, paymentId: id, refundId, amount, fullyRefunded, initiatedBy: opts.initiatedBy });
    return {
      refund: { id: refundId, paymentId: id, amount, currency: p.currency.trim(), status: 'SUCCESS', pspRefundReference: res.refundReference ?? null },
      payment: (await getPayment(db, id))!,
    };
  } catch (e) {
    await db.query('UPDATE payments SET refunded_amount = refunded_amount - $1, updated_at = now() WHERE id = $2', [amount, id]);
    await db.query(`INSERT INTO refunds (id, payment_id, amount, status, initiated_by) VALUES ($1, $2, $3, 'FAILED', $4)`, [refundId, id, amount, opts.initiatedBy]);
    log.error('refund_failed', { requestId: opts.requestId, paymentId: id, refundId, error: String((e as Error).message) });
    if (e instanceof PspCallError) {
      throw new ApiError(502, 'PSP_REFUND_FAILED', `PSP refused or failed the refund: ${e.message}`, { kind: e.kind });
    }
    throw e;
  }
}
