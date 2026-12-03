import { Router, type Request, type Response } from 'express';
import type { Db } from '../db.js';
import type { Logger } from '../../shared/logger.js';
import { ApiError, asyncHandler } from '../../shared/http.js';
import { checkOrigin, customerAuth } from '../auth.js';
import { brandAccounts, getBrandBySlug, type Brand } from '../configRepo.js';
import { createCustomer, deleteSession, loginCustomer, type Customer } from '../identity.js';
import { getEvents, getPayment, listPayments, toApi } from '../repo.js';
import { createPayment, validatePaymentInput } from '../paymentService.js';
import { idempotent } from '../idempotency.js';
import { healthSnapshot, ineligibleReason } from '../routing.js';
import { PROVIDERS } from '../config.js';
import type { PaymentType } from '../../shared/pspProfiles.js';

/**
 * Customer API (/customer/*): what a brand's client portal (cashier) calls for a signed-in end user.
 * The brand comes from the session and the customer id from the login, so a customer can only
 * ever move their own money with their own brand. KYC / blocked rules are enforced in createPayment.
 */
export function customerRouter(db: Db, log: Logger) {
  const r = Router();
  const auth = customerAuth(db);
  const brandOf = (res: Response) => res.locals.brand as Brand;
  const me = (res: Response) => res.locals.customer as Customer;

  /** Public: resolve the brand of a portal URL, and check the page is on one of its origins. */
  async function publicBrand(req: Request, res: Response, slug: unknown) {
    const b = await getBrandBySlug(db, String(slug ?? ''));
    if (!b || b.status !== 'ACTIVE') throw new ApiError(404, 'BRAND_NOT_FOUND', 'This cashier is not available');
    checkOrigin(req, res, b.allowedOrigins, b.name);
    return b;
  }

  r.get(
    '/customer/brands/:slug',
    asyncHandler(async (req, res) => {
      const b = await publicBrand(req, res, req.params.slug);
      res.json({ id: b.id, name: b.name, slug: b.slug });
    }),
  );

  r.post(
    '/customer/signup',
    asyncHandler(async (req, res) => {
      const b = await publicBrand(req, res, req.body?.brand);
      const { customer } = await createCustomer(db, b.id, { ...req.body, password: req.body?.password ?? '' }, 'self-signup');
      log.info('customer_signed_up', { brandId: b.id, customerId: customer.id });
      const session = await loginCustomer(db, b.id, customer.email, req.body?.password);
      res.status(201).json({ token: session.token, expiresAt: session.expiresAt, customer });
    }),
  );

  r.post(
    '/customer/login',
    asyncHandler(async (req, res) => {
      const b = await publicBrand(req, res, req.body?.brand);
      const out = await loginCustomer(db, b.id, req.body?.email, req.body?.password);
      res.json({ token: out.token, expiresAt: out.expiresAt, customer: out.customer });
    }),
  );

  r.post(
    '/customer/logout',
    auth,
    asyncHandler(async (_req, res) => {
      await deleteSession(db, res.locals.sessionToken);
      res.json({ signedOut: true });
    }),
  );

  r.get('/customer/me', auth, (_req, res) => {
    const b = brandOf(res);
    const c = me(res);
    res.json({
      customer: c,
      brand: { id: b.id, name: b.name, slug: b.slug },
      canWithdraw: c.kycStatus === 'VERIFIED',
    });
  });

  r.get(
    '/customer/payment-methods',
    auth,
    asyncHandler(async (req, res) => {
      const type = String(req.query.type ?? 'DEPOSIT').toUpperCase() as PaymentType;
      const currency = req.query.currency ? String(req.query.currency).toUpperCase() : undefined;
      const amount = req.query.amount !== undefined && req.query.amount !== '' ? Number(req.query.amount) : undefined;
      const accounts = await brandAccounts(db, brandOf(res).id);
      res.json({
        type,
        currency: currency ?? null,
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

  for (const [path, type] of [
    ['/customer/deposit', 'DEPOSIT'],
    ['/customer/withdrawal', 'WITHDRAWAL'],
  ] as const) {
    r.post(
      path,
      auth,
      idempotent(db, async (req, res) => {
        // customerId always comes from the session, never from the request body.
        const input = validatePaymentInput({ ...req.body, customerId: me(res).id }, type);
        const p = await createPayment(db, log, brandOf(res), input, res.locals.requestId);
        return { status: 201, body: toApi(p) };
      }),
    );
  }

  r.get(
    '/customer/payments',
    auth,
    asyncHandler(async (req, res) => {
      const rows = await listPayments(db, { brandId: brandOf(res).id, customerId: me(res).id, limit: req.query.limit ? Number(req.query.limit) : 25 });
      res.json({ data: rows.map(toApi), count: rows.length });
    }),
  );

  r.get(
    '/customer/payments/:id',
    auth,
    asyncHandler(async (req, res) => {
      const p = await getPayment(db, req.params.id);
      if (!p || p.brand_id !== brandOf(res).id || p.customer_id !== me(res).id) {
        throw new ApiError(404, 'PAYMENT_NOT_FOUND', `Payment ${req.params.id} not found`);
      }
      res.json({ ...toApi(p), events: await getEvents(db, p.id) });
    }),
  );

  return r;
}
