import { Router } from 'express';
import type { Db } from '../db.js';
import type { Logger } from '../../shared/logger.js';
import { ApiError, asyncHandler } from '../../shared/http.js';
import { adminAuth } from '../auth.js';
import { config, PROVIDERS, providerDefaultBaseUrl } from '../config.js';
import {
  createAccount,
  createBrand,
  getAccount,
  getBrand,
  listAccounts,
  listBrands,
  outboundUrlProblem,
  publicAccount,
  publicBrand,
  rotateBrandKey,
  updateAccount,
  updateBrand,
} from '../configRepo.js';
import { getEvents, getPayment, getRefunds, listPayments, toApi } from '../repo.js';
import { approvePayment, refundPayment, rejectPayment } from '../paymentService.js';
import { idempotent } from '../idempotency.js';
import { healthSnapshot, resetHealth } from '../routing.js';
import { forgetToken, PspCallError, rawFetch } from '../pspClient.js';
import { getNotifications } from '../notifier.js';
import { runReconciliation } from './reconciliation.js';
import { ALL_STATUSES } from '../stateMachine.js';

/**
 * Management API (/manage/*): used by the Orchestration Console and the Back Office.
 * Requires X-Admin-Token; X-Operator names the person acting (recorded on approvals/refunds).
 */
export function manageRouter(db: Db, log: Logger) {
  const r = Router();
  r.use('/manage', adminAuth());

  /* ---------------- platform */

  r.get('/manage/settings', (_req, res) => {
    res.json({
      publicApiUrl: config.browserApiUrl,
      webhookBaseUrl: `${config.publicUrl}/webhooks/{pspAccountId}`,
      pspTimeoutMs: config.pspTimeoutMs,
      breakerFailureThreshold: config.breakerFailureThreshold,
      breakerCooldownMs: config.breakerCooldownMs,
      webhookToleranceSeconds: config.webhookToleranceSeconds,
      adminOrigins: config.adminOrigins,
      demoMode: config.demoMode,
      signatureHeader: 'X-PayRoute-Signature: t=<unix>,v1=hex(HMAC-SHA256(secret, "<t>.<raw body>"))',
    });
  });

  r.get('/manage/providers', (_req, res) => {
    res.json(
      Object.values(PROVIDERS).map((p) => ({
        key: p.key,
        name: p.displayName,
        defaultBaseUrl: providerDefaultBaseUrl(p.key),
        supportedTypes: p.supportedTypes,
        defaultLimits: p.limits,
        settlementCurrency: p.settlementCurrency ?? null,
      })),
    );
  });

  r.get(
    '/manage/overview',
    asyncHandler(async (_req, res) => {
      const { rows: byStatus } = await db.query(`SELECT status, count(*)::int AS n FROM payments GROUP BY status`);
      const { rows: volume } = await db.query(
        `SELECT currency, type, sum(amount)::float AS total, count(*)::int AS n FROM payments
         WHERE status IN ('SUCCESS','REFUNDED') GROUP BY currency, type ORDER BY currency, type`,
      );
      const accounts = await listAccounts(db);
      const brands = await listBrands(db);
      res.json({
        counts: Object.fromEntries(ALL_STATUSES.map((s) => [s, byStatus.find((b: any) => b.status === s)?.n ?? 0])),
        settledVolume: volume.map((v: any) => ({ currency: v.currency.trim(), type: v.type, total: v.total, count: v.n })),
        brands: brands.length,
        pspAccounts: accounts.map((a) => ({ id: a.id, name: a.name, provider: a.provider, enabled: a.enabled, health: healthSnapshot(a.id) })),
      });
    }),
  );

  /* ---------------- PSP accounts */

  r.get(
    '/manage/psp-accounts',
    asyncHandler(async (_req, res) => {
      res.json((await listAccounts(db)).map((a) => ({ ...publicAccount(a), health: healthSnapshot(a.id) })));
    }),
  );

  r.get(
    '/manage/psp-accounts/:id',
    asyncHandler(async (req, res) => {
      const a = await getAccount(db, req.params.id);
      if (!a) throw new ApiError(404, 'PSP_ACCOUNT_NOT_FOUND', `PSP account ${req.params.id} not found`);
      res.json({ ...publicAccount(a), health: healthSnapshot(a.id) });
    }),
  );

  r.post(
    '/manage/psp-accounts',
    asyncHandler(async (req, res) => {
      const a = await createAccount(db, req.body);
      log.info('psp_account_created', { pspAccountId: a.id, provider: a.provider, operator: res.locals.operator });
      res.status(201).json(publicAccount(a));
    }),
  );

  r.patch(
    '/manage/psp-accounts/:id',
    asyncHandler(async (req, res) => {
      const a = await updateAccount(db, req.params.id, req.body);
      forgetToken(a.id);
      log.info('psp_account_updated', { pspAccountId: a.id, operator: res.locals.operator });
      res.json(publicAccount(a));
    }),
  );

  /** Onboarding helper: ask the provider's sandbox for a fresh merchant (client id/secret + webhook secret). */
  r.post(
    '/manage/psp-accounts/sandbox-credentials',
    asyncHandler(async (req, res) => {
      const provider = String(req.body?.provider ?? '');
      if (!PROVIDERS[provider]) throw new ApiError(400, 'VALIDATION_ERROR', 'Unknown provider');
      const baseUrl = String(req.body?.baseUrl || providerDefaultBaseUrl(provider)).replace(/\/+$/, '');
      const problem = outboundUrlProblem(baseUrl, 'baseUrl');
      if (problem) throw new ApiError(400, 'VALIDATION_ERROR', problem);
      try {
        const r2 = await rawFetch(`${baseUrl}/sandbox/merchants`, { method: 'POST' }, 3000);
        const body: any = await r2.json().catch(() => null);
        if (!r2.ok || !body?.clientId) throw new ApiError(502, 'SANDBOX_UNAVAILABLE', `Provider sandbox answered ${r2.status}`);
        res.status(201).json({ provider, baseUrl, clientId: body.clientId, clientSecret: body.clientSecret, webhookSecret: body.webhookSecret });
      } catch (e) {
        if (e instanceof PspCallError) throw new ApiError(502, 'SANDBOX_UNAVAILABLE', `Could not reach ${baseUrl}: ${e.message}`);
        throw e;
      }
    }),
  );

  /* ---------------- brands */

  r.get(
    '/manage/brands',
    asyncHandler(async (_req, res) => {
      res.json((await listBrands(db)).map((b) => publicBrand(b)));
    }),
  );

  r.get(
    '/manage/brands/:id',
    asyncHandler(async (req, res) => {
      const b = await getBrand(db, req.params.id);
      if (!b) throw new ApiError(404, 'BRAND_NOT_FOUND', `Brand ${req.params.id} not found`);
      res.json(publicBrand(b, true));
    }),
  );

  r.post(
    '/manage/brands',
    asyncHandler(async (req, res) => {
      const { brand, apiKey } = await createBrand(db, req.body);
      log.info('brand_created', { brandId: brand.id, operator: res.locals.operator });
      // The API key is returned ONCE; only its hash is stored.
      res.status(201).json({ ...publicBrand(brand, true), apiKey });
    }),
  );

  r.patch(
    '/manage/brands/:id',
    asyncHandler(async (req, res) => {
      const b = await updateBrand(db, req.params.id, req.body);
      log.info('brand_updated', { brandId: b.id, operator: res.locals.operator });
      res.json(publicBrand(b, true));
    }),
  );

  r.post(
    '/manage/brands/:id/rotate-key',
    asyncHandler(async (req, res) => {
      const { brand, apiKey } = await rotateBrandKey(db, req.params.id);
      log.warn('brand_api_key_rotated', { brandId: brand.id, operator: res.locals.operator });
      res.json({ ...publicBrand(brand, true), apiKey });
    }),
  );

  /* ---------------- transactions (back office) */

  r.get(
    '/manage/payments',
    asyncHandler(async (req, res) => {
      const q = req.query as Record<string, string | undefined>;
      const rows = await listPayments(db, {
        brandId: q.brandId,
        status: q.status,
        type: q.type,
        currency: q.currency,
        pspAccountId: q.pspAccountId,
        customerId: q.customerId,
        q: q.q,
        limit: q.limit ? Number(q.limit) : 100,
      });
      res.json({ data: rows.map(toApi), count: rows.length });
    }),
  );

  r.get(
    '/manage/payments/:id',
    asyncHandler(async (req, res) => {
      const p = await getPayment(db, req.params.id);
      if (!p) throw new ApiError(404, 'PAYMENT_NOT_FOUND', `Payment ${req.params.id} not found`);
      const { rows: webhooks } = await db.query(
        `SELECT psp, signature_valid, rejection_reason, result, received_at FROM webhook_events WHERE payment_id = $1 ORDER BY id`,
        [p.id],
      );
      res.json({
        ...toApi(p),
        events: await getEvents(db, p.id),
        refunds: await getRefunds(db, p.id),
        notifications: await getNotifications(db, p.id),
        webhooks: webhooks.map((w: any) => ({
          pspAccountId: w.psp,
          signatureValid: w.signature_valid,
          rejectionReason: w.rejection_reason,
          result: w.result,
          receivedAt: new Date(w.received_at).toISOString(),
        })),
      });
    }),
  );

  r.post(
    '/manage/payments/:id/approve',
    asyncHandler(async (req, res) => {
      const p = await approvePayment(db, log, req.params.id, res.locals.operator, res.locals.requestId);
      res.json(toApi(p));
    }),
  );

  r.post(
    '/manage/payments/:id/reject',
    asyncHandler(async (req, res) => {
      const p = await rejectPayment(db, log, req.params.id, res.locals.operator, req.body?.reason, res.locals.requestId);
      res.json(toApi(p));
    }),
  );

  r.post(
    '/manage/payments/:id/refund',
    idempotent(db, async (req, res) => {
      const out = await refundPayment(db, log, req.params.id, req.body, {
        initiatedBy: `backoffice:${res.locals.operator}`,
        requestId: res.locals.requestId,
      });
      return { status: 201, body: { refund: out.refund, payment: toApi(out.payment) } };
    }),
  );

  /* ---------------- operations */

  r.get(
    '/manage/reconciliation/daily',
    asyncHandler(async (req, res) => {
      res.json(await runReconciliation(db, log, req.query.date as string | undefined));
    }),
  );

  r.get(
    '/manage/webhooks/events',
    asyncHandler(async (req, res) => {
      const params: unknown[] = [];
      let where = '';
      if (req.query.paymentId) {
        params.push(String(req.query.paymentId));
        where = 'WHERE payment_id = $1';
      }
      const { rows } = await db.query(
        `SELECT id, psp, signature_valid, rejection_reason, payment_id, psp_reference, result, received_at
         FROM webhook_events ${where} ORDER BY id DESC LIMIT 100`,
        params,
      );
      res.json({
        data: rows.map((w: any) => ({
          id: Number(w.id),
          pspAccountId: w.psp,
          signatureValid: w.signature_valid,
          rejectionReason: w.rejection_reason,
          paymentId: w.payment_id,
          pspReference: w.psp_reference,
          result: w.result,
          receivedAt: new Date(w.received_at).toISOString(),
        })),
      });
    }),
  );

  r.get(
    '/manage/psps/health',
    asyncHandler(async (_req, res) => {
      res.json((await listAccounts(db)).map((a) => ({ id: a.id, name: a.name, provider: a.provider, health: healthSnapshot(a.id) })));
    }),
  );

  r.post('/manage/psps/health/reset', (_req, res) => {
    if (!config.demoMode) throw new ApiError(404, 'NOT_FOUND', 'Not found');
    resetHealth();
    res.json({ reset: true });
  });

  return r;
}
