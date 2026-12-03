import { Router, type Response } from 'express';
import type { Db } from '../db.js';
import type { Logger } from '../../shared/logger.js';
import { ApiError, asyncHandler } from '../../shared/http.js';
import { checkOrigin, crmAuth, requireCrmAdmin } from '../auth.js';
import { config } from '../config.js';
import { brandAccounts, getBrandBySlug, type Brand } from '../configRepo.js';
import {
  createBrandUser,
  createCustomer,
  deleteSession,
  getCustomer,
  listBrandUsers,
  listCustomers,
  loginBrandUser,
  resetBrandUserPassword,
  resetCustomerPassword,
  updateBrandUser,
  updateCustomer,
  type BrandUser,
} from '../identity.js';
import { getPayment, listPayments, toApi } from '../repo.js';
import { approvePayment, refundPayment, rejectPayment } from '../paymentService.js';
import { idempotent } from '../idempotency.js';
import { paymentDetail } from './detail.js';
import { ALL_STATUSES } from '../stateMachine.js';

/**
 * CRM API (/crm/*): each brand's own back office. A CRM user belongs to exactly one brand and
 * every query below is filtered by that brand, so one brand can never see another's customers
 * or transactions. Roles: ADMIN (everything, incl. CRM users) and AGENT (customers, approvals,
 * transactions, refunds).
 */
export function crmRouter(db: Db, log: Logger) {
  const r = Router();
  const auth = crmAuth(db);
  const brandOf = (res: Response) => res.locals.brand as Brand;
  const userOf = (res: Response) => res.locals.user as BrandUser;
  const brandInfo = (b: Brand) => ({ id: b.id, name: b.name, slug: b.slug, status: b.status });

  /* ---------------- sign-in */

  r.get(
    '/crm/brands/:slug',
    asyncHandler(async (req, res) => {
      checkOrigin(req, res, config.adminOrigins, 'the CRM API');
      const b = await getBrandBySlug(db, req.params.slug);
      if (!b) throw new ApiError(404, 'BRAND_NOT_FOUND', 'No CRM exists at this address');
      res.json(brandInfo(b));
    }),
  );

  r.post(
    '/crm/login',
    asyncHandler(async (req, res) => {
      checkOrigin(req, res, config.adminOrigins, 'the CRM API');
      const b = await getBrandBySlug(db, String(req.body?.brand ?? ''));
      if (!b) throw new ApiError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect');
      if (b.status !== 'ACTIVE') throw new ApiError(403, 'BRAND_DISABLED', `${b.name} is disabled`);
      const out = await loginBrandUser(db, b.id, req.body?.email, req.body?.password);
      log.info('crm_login', { brandId: b.id, userId: out.user.id });
      res.json({ token: out.token, expiresAt: out.expiresAt, user: out.user, brand: brandInfo(b) });
    }),
  );

  r.post(
    '/crm/logout',
    auth,
    asyncHandler(async (_req, res) => {
      await deleteSession(db, res.locals.sessionToken);
      res.json({ signedOut: true });
    }),
  );

  r.get('/crm/me', auth, (_req, res) => {
    res.json({ user: userOf(res), brand: brandInfo(brandOf(res)) });
  });

  /* ---------------- dashboard */

  r.get(
    '/crm/overview',
    auth,
    asyncHandler(async (_req, res) => {
      const b = brandOf(res);
      const { rows: byStatus } = await db.query('SELECT status, count(*)::int AS n FROM payments WHERE brand_id = $1 GROUP BY status', [b.id]);
      const { rows: kyc } = await db.query('SELECT kyc_status, status, count(*)::int AS n FROM customers WHERE brand_id = $1 GROUP BY kyc_status, status', [b.id]);
      const { rows: volume } = await db.query(
        `SELECT currency, type, sum(amount)::float AS total, count(*)::int AS n FROM payments
         WHERE brand_id = $1 AND status IN ('SUCCESS','REFUNDED') GROUP BY currency, type ORDER BY currency, type`,
        [b.id],
      );
      const sum = (pred: (k: any) => boolean) => kyc.filter(pred).reduce((a: number, k: any) => a + k.n, 0);
      res.json({
        counts: Object.fromEntries(ALL_STATUSES.map((s) => [s, byStatus.find((x: any) => x.status === s)?.n ?? 0])),
        customers: {
          total: sum(() => true),
          kycPending: sum((k) => k.kyc_status === 'PENDING'),
          kycVerified: sum((k) => k.kyc_status === 'VERIFIED'),
          blocked: sum((k) => k.status === 'BLOCKED'),
        },
        settledVolume: volume.map((v: any) => ({ currency: v.currency.trim(), type: v.type, total: v.total, count: v.n })),
      });
    }),
  );

  /* ---------------- customers */

  r.get(
    '/crm/customers',
    auth,
    asyncHandler(async (req, res) => {
      const q = req.query as Record<string, string | undefined>;
      const data = await listCustomers(db, brandOf(res).id, { q: q.q, kycStatus: q.kycStatus, status: q.status, limit: q.limit ? Number(q.limit) : undefined });
      res.json({ data, count: data.length });
    }),
  );

  r.post(
    '/crm/customers',
    auth,
    asyncHandler(async (req, res) => {
      const out = await createCustomer(db, brandOf(res).id, req.body ?? {}, `crm:${userOf(res).email}`);
      log.info('customer_created_by_crm', { brandId: brandOf(res).id, customerId: out.customer.id, by: userOf(res).email });
      res.status(201).json(out); // temporaryPassword is returned once (null if a password was given)
    }),
  );

  r.get(
    '/crm/customers/:id',
    auth,
    asyncHandler(async (req, res) => {
      const c = await getCustomer(db, brandOf(res).id, req.params.id);
      if (!c) throw new ApiError(404, 'CUSTOMER_NOT_FOUND', 'Customer not found');
      const payments = await listPayments(db, { brandId: brandOf(res).id, customerId: c.id, limit: 200 });
      res.json({ ...c, payments: payments.map(toApi) });
    }),
  );

  r.patch(
    '/crm/customers/:id',
    auth,
    asyncHandler(async (req, res) => {
      const c = await updateCustomer(db, brandOf(res).id, req.params.id, req.body ?? {});
      log.info('customer_updated', { brandId: brandOf(res).id, customerId: c.id, by: userOf(res).email, kycStatus: c.kycStatus, status: c.status });
      res.json(c);
    }),
  );

  r.post(
    '/crm/customers/:id/reset-password',
    auth,
    asyncHandler(async (req, res) => {
      const out = await resetCustomerPassword(db, brandOf(res).id, req.params.id);
      log.warn('customer_password_reset', { brandId: brandOf(res).id, customerId: out.customer.id, by: userOf(res).email });
      res.json(out);
    }),
  );

  /* ---------------- transactions */

  r.get(
    '/crm/payments',
    auth,
    asyncHandler(async (req, res) => {
      const q = req.query as Record<string, string | undefined>;
      const rows = await listPayments(db, {
        brandId: brandOf(res).id,
        status: q.status,
        type: q.type,
        currency: q.currency,
        customerId: q.customerId,
        q: q.q,
        limit: q.limit ? Number(q.limit) : 100,
      });
      res.json({ data: rows.map(toApi), count: rows.length });
    }),
  );

  r.get(
    '/crm/payments/:id',
    auth,
    asyncHandler(async (req, res) => {
      const p = await getPayment(db, req.params.id);
      if (!p || p.brand_id !== brandOf(res).id) throw new ApiError(404, 'PAYMENT_NOT_FOUND', `Payment ${req.params.id} not found`);
      res.json(await paymentDetail(db, p));
    }),
  );

  r.post(
    '/crm/payments/:id/approve',
    auth,
    asyncHandler(async (req, res) => {
      const p = await approvePayment(db, log, req.params.id, userOf(res).email, brandOf(res).id, res.locals.requestId);
      res.json(toApi(p));
    }),
  );

  r.post(
    '/crm/payments/:id/reject',
    auth,
    asyncHandler(async (req, res) => {
      const p = await rejectPayment(db, log, req.params.id, userOf(res).email, req.body?.reason, brandOf(res).id, res.locals.requestId);
      res.json(toApi(p));
    }),
  );

  r.post(
    '/crm/payments/:id/refund',
    auth,
    idempotent(db, async (req, res) => {
      const out = await refundPayment(db, log, req.params.id, req.body, {
        brandId: brandOf(res).id,
        initiatedBy: `crm:${userOf(res).email}`,
        requestId: res.locals.requestId,
      });
      return { status: 201, body: { refund: out.refund, payment: toApi(out.payment) } };
    }),
  );

  /* ---------------- CRM users (admins only) */

  r.get(
    '/crm/users',
    auth,
    requireCrmAdmin,
    asyncHandler(async (_req, res) => {
      res.json({ data: await listBrandUsers(db, brandOf(res).id) });
    }),
  );

  r.post(
    '/crm/users',
    auth,
    requireCrmAdmin,
    asyncHandler(async (req, res) => {
      const out = await createBrandUser(db, brandOf(res).id, { ...req.body, password: undefined });
      log.info('crm_user_created', { brandId: brandOf(res).id, userId: out.user.id, role: out.user.role, by: userOf(res).email });
      res.status(201).json(out);
    }),
  );

  r.patch(
    '/crm/users/:id',
    auth,
    requireCrmAdmin,
    asyncHandler(async (req, res) => {
      if (req.params.id === userOf(res).id && (req.body?.status === 'DISABLED' || req.body?.role === 'AGENT')) {
        throw new ApiError(409, 'CANNOT_CHANGE_SELF', "You can't disable or demote your own login");
      }
      res.json(await updateBrandUser(db, brandOf(res).id, req.params.id, req.body ?? {}));
    }),
  );

  r.post(
    '/crm/users/:id/reset-password',
    auth,
    requireCrmAdmin,
    asyncHandler(async (req, res) => {
      res.json(await resetBrandUserPassword(db, brandOf(res).id, req.params.id));
    }),
  );

  /* ---------------- integration (read-only) */

  r.get(
    '/crm/integration',
    auth,
    asyncHandler(async (_req, res) => {
      const b = brandOf(res);
      const accounts = await brandAccounts(db, b.id);
      res.json({
        brandId: b.id,
        slug: b.slug,
        apiBaseUrl: config.browserApiUrl,
        apiKeyPrefix: b.apiKeyPrefix,
        allowedOrigins: b.allowedOrigins,
        callbackUrl: b.callbackUrl,
        pspAccounts: accounts.map((a) => ({ id: a.id, name: a.name, provider: a.provider, currencies: Object.keys(a.limits), supportedTypes: a.supportedTypes })),
      });
    }),
  );

  return r;
}
