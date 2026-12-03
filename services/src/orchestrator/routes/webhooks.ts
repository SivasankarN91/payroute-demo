import express, { Router } from 'express';
import type { Db } from '../db.js';
import type { Logger } from '../../shared/logger.js';
import { asyncHandler } from '../../shared/http.js';
import { SIGNATURE_HEADER, verifySignature } from '../../shared/hmac.js';
import { toCents } from '../../shared/pspProfiles.js';
import { config } from '../config.js';
import { getAccount } from '../configRepo.js';
import { getPayment, transition } from '../repo.js';

/**
 * POST /webhooks/:pspAccountId   (each PSP account has its own URL and its own signing secret)
 * 1. Verify the HMAC over the RAW body (never over re-serialised JSON) -> 401 if bad.
 * 2. Match the payment (merchantReference + PSP account + pspReference) -> 404 / 422.
 * 3. Check amount + currency against our record -> 422 AMOUNT_MISMATCH (state untouched).
 * 4. Apply PENDING -> SUCCESS/FAILED with a guarded UPDATE; repeats are acknowledged (200)
 *    but ignored, so PSP retries are harmless.
 * Every delivery, valid or not, is stored in webhook_events for debugging.
 */
export function webhooksRouter(db: Db, log: Logger) {
  const r = Router();

  const record = (accountId: string, valid: boolean, payload: string, extra: { reason?: string; paymentId?: string; pspReference?: string; result?: string }) =>
    db.query(
      `INSERT INTO webhook_events (psp, signature_valid, rejection_reason, payment_id, psp_reference, result, payload)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [accountId, valid, extra.reason ?? null, extra.paymentId ?? null, extra.pspReference ?? null, extra.result ?? null, payload],
    );

  r.post(
    '/webhooks/:accountId',
    express.raw({ type: '*/*', limit: '100kb' }),
    asyncHandler(async (req, res) => {
      const acc = await getAccount(db, req.params.accountId);
      if (!acc) {
        res.status(404).json({ error: { code: 'UNKNOWN_PSP_ACCOUNT', message: `Unknown PSP account ${req.params.accountId}` } });
        return;
      }
      const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : '';
      const sig = verifySignature(acc.webhookSecret, raw, req.header(SIGNATURE_HEADER), config.webhookToleranceSeconds);
      if (!sig.ok) {
        await record(acc.id, false, raw, { reason: sig.reason, result: 'REJECTED' });
        log.warn('webhook_signature_rejected', { requestId: res.locals.requestId, pspAccountId: acc.id, reason: sig.reason });
        res.status(401).json({ error: { code: 'INVALID_SIGNATURE', message: sig.reason } });
        return;
      }

      let evt: any;
      try {
        evt = JSON.parse(raw);
      } catch {
        await record(acc.id, true, raw, { result: 'INVALID_JSON' });
        res.status(400).json({ error: { code: 'INVALID_JSON', message: 'Body is not valid JSON' } });
        return;
      }
      const ctx = { paymentId: evt.merchantReference, pspReference: evt.pspReference };
      const reply = async (status: number, result: string, body: object) => {
        await record(acc.id, true, raw, { ...ctx, result });
        log.info('webhook_processed', { requestId: res.locals.requestId, pspAccountId: acc.id, ...ctx, result, status: evt.status });
        res.status(status).json(body);
      };

      const p = evt.merchantReference ? await getPayment(db, String(evt.merchantReference)) : null;
      if (!p || p.psp_account_id !== acc.id) {
        return reply(404, 'UNKNOWN_PAYMENT', { error: { code: 'UNKNOWN_PAYMENT', message: 'No payment for this merchantReference at this PSP account' } });
      }
      if (p.psp_reference && p.psp_reference !== evt.pspReference) {
        return reply(422, 'PSP_REFERENCE_MISMATCH', { error: { code: 'PSP_REFERENCE_MISMATCH', message: 'pspReference does not match' } });
      }
      if (toCents(Number(evt.amount)) !== toCents(Number(p.amount)) || evt.currency !== p.currency.trim()) {
        log.error('webhook_amount_mismatch', { ...ctx, expected: `${p.amount} ${p.currency}`, got: `${evt.amount} ${evt.currency}` });
        return reply(422, 'AMOUNT_MISMATCH', { error: { code: 'AMOUNT_MISMATCH', message: 'Amount/currency differs from the payment; flagged for review' } });
      }
      if (evt.status !== 'SUCCESS' && evt.status !== 'FAILED') {
        return reply(400, 'UNSUPPORTED_STATUS', { error: { code: 'UNSUPPORTED_STATUS', message: 'status must be SUCCESS or FAILED' } });
      }
      if (p.status === 'CREATED' || p.status === 'AWAITING_APPROVAL') {
        // Webhook raced ahead of our own -> PENDING write; ask the PSP to retry.
        return reply(409, 'NOT_READY', { error: { code: 'NOT_READY', message: 'Payment not yet pending, retry later' } });
      }
      if (p.status !== 'PENDING') {
        return reply(200, 'DUPLICATE_IGNORED', { received: true, result: 'DUPLICATE_IGNORED', paymentStatus: p.status });
      }
      const target = evt.status === 'SUCCESS' ? 'SUCCESS' : 'FAILED';
      const patch: Record<string, unknown> =
        target === 'SUCCESS'
          ? { settled_amount: evt.settledAmount ?? evt.amount, settled_currency: evt.settledCurrency ?? evt.currency, fx_rate: evt.fxRate ?? 1 }
          : { failure_reason: evt.reason ?? 'FAILED_AT_PSP' };
      const updated = await transition(db, p.id, 'PENDING', target, `webhook:${acc.id}`, patch, { pspReference: evt.pspReference, reason: evt.reason });
      if (!updated) {
        const now = await getPayment(db, p.id);
        return reply(200, 'DUPLICATE_IGNORED', { received: true, result: 'DUPLICATE_IGNORED', paymentStatus: now?.status });
      }
      return reply(200, 'APPLIED', { received: true, result: 'APPLIED', paymentStatus: target });
    }),
  );

  return r;
}
