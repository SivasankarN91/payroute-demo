import { Router } from 'express';
import type { Db } from '../db.js';
import type { Logger } from '../../shared/logger.js';
import { ApiError, asyncHandler } from '../../shared/http.js';
import { idempotent } from '../idempotency.js';
import { merchantAuth } from '../auth.js';
import { createPayment, refundPayment, validatePaymentInput } from '../paymentService.js';
import { getEvents, getPayment, listPayments, toApi } from '../repo.js';
import { brandAccounts, type Brand } from '../configRepo.js';
import { healthSnapshot, ineligibleReason } from '../routing.js';
import { PROVIDERS } from '../config.js';
import type { PaymentType } from '../../shared/pspProfiles.js';

/**
 * Merchant (brand) API. Every route needs the brand's X-Api-Key; data is always scoped to that brand.
 *   GET  /brand                       who am I (brand name, id)
 *   GET  /payment-methods             the brand's enabled PSP accounts (+ eligibility for a given payment)
 *   POST /payments/deposit            Idempotency-Key required
 *   POST /payments/withdrawal         Idempotency-Key required; waits for back-office approval
 *   POST /payments/:id/refund         Idempotency-Key required
 *   GET  /payments/:id, GET /payments?customerId=&status=
 */
export function paymentsRouter(db: Db, log: Logger) {
  const r = Router();
  const auth = merchantAuth(db);
  const brandOf = (res: any) => res.locals.brand as Brand;

  r.get('/brand', auth, (_req, res) => {
    const b = brandOf(res);
    res.json({ id: b.id, name: b.name, status: b.status });
  });

  r.get(
    '/payment-methods',
    auth,
    asyncHandler(async (req, res) => {
      const type = String(req.query.type ?? 'DEPOSIT').toUpperCase() as PaymentType;
      const currency = req.query.currency ? String(req.query.currency).toUpperCase() : undefined;
      const amount = req.query.amount !== undefined && req.query.amount !== '' ? Number(req.query.amount) : undefined;
      const accounts = await brandAccounts(db, brandOf(res).id);
      res.json({
        type,
        currency: currency ?? null,
        amount: amount ?? null,
        currencies: [...new Set(accounts.flatMap((a) => (a.supportedTypes.includes(type) ? Object.keys(a.limits) : [])))].sort(),
        data: accounts.map((a) => {
          const reason = currency ? ineligibleReason(a, type, currency, Number.isFinite(amount) ? amount : undefined) : a.supportedTypes.includes(type) ? null : `${type}_NOT_SUPPORTED`;
          return {
            id: a.id,
            name: a.name,
            provider: a.provider,
            providerName: PROVIDERS[a.provider]?.displayName ?? a.provider,
            supportedTypes: a.supportedTypes,
            limits: a.limits,
            settlementCurrency: PROVIDERS[a.provider]?.settlementCurrency ?? null,
            eligible: reason === null,
            reason,
            health: healthSnapshot(a.id).status,
          };
        }),
      });
    }),
  );

  r.post(
    '/payments/deposit',
    auth,
    idempotent(db, async (req, res) => {
      const input = validatePaymentInput(req.body, 'DEPOSIT');
      const p = await createPayment(db, log, brandOf(res), input, res.locals.requestId);
      return { status: 201, body: toApi(p) };
    }),
  );

  r.post(
    '/payments/withdrawal',
    auth,
    idempotent(db, async (req, res) => {
      const input = validatePaymentInput(req.body, 'WITHDRAWAL');
      const p = await createPayment(db, log, brandOf(res), input, res.locals.requestId);
      return { status: 201, body: toApi(p) };
    }),
  );

  r.post(
    '/payments/:id/refund',
    auth,
    idempotent(db, async (req, res) => {
      const out = await refundPayment(db, log, req.params.id, req.body, {
        brandId: brandOf(res).id,
        initiatedBy: `api:${brandOf(res).id}`,
        requestId: res.locals.requestId,
      });
      return { status: 201, body: { refund: out.refund, payment: toApi(out.payment) } };
    }),
  );

  r.get(
    '/payments/:id',
    auth,
    asyncHandler(async (req, res) => {
      const p = await getPayment(db, req.params.id);
      if (!p || p.brand_id !== brandOf(res).id) throw new ApiError(404, 'PAYMENT_NOT_FOUND', `Payment ${req.params.id} not found`);
      res.json({ ...toApi(p), events: await getEvents(db, p.id) });
    }),
  );

  r.get(
    '/payments',
    auth,
    asyncHandler(async (req, res) => {
      const q = req.query as Record<string, string | undefined>;
      const rows = await listPayments(db, {
        brandId: brandOf(res).id,
        customerId: q.customerId,
        status: q.status,
        type: q.type,
        limit: q.limit ? Number(q.limit) : undefined,
      });
      res.json({ data: rows.map(toApi), count: rows.length });
    }),
  );

  return r;
}
