import crypto from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { createLogger } from '../shared/logger.js';
import { ApiError, asyncHandler, errorHandler, requestContext, sleep } from '../shared/http.js';
import { signPayload, SIGNATURE_HEADER } from '../shared/hmac.js';
import { PSP_PROFILES, round2, toCents, withEnvOverrides } from '../shared/pspProfiles.js';

/**
 * Mock PSP as an Express app factory: createPspApp('alphapay' | 'betapay' | 'cryptopay').
 * server.ts runs one per process (local/docker); hosted.ts mounts all three in one process.
 *
 * Public API (what a real PSP would expose):
 *   POST /oauth/token              OAuth 2.0 client-credentials grant
 *   POST /v1/payments              create deposit/withdrawal -> 202, then async signed webhook
 *   GET  /v1/payments/:ref         status lookup
 *   POST /v1/refunds               synchronous refund
 *   GET  /v1/transactions?date=    daily transaction report (used for reconciliation)
 *
 * Simulator controls (demo only, no auth):
 *   GET/POST /_sim/mode            failure mode, see MODES
 *   POST /_sim/reset               back to NORMAL, balances reset
 *   GET  /_sim/webhooks            webhook delivery log
 */
export function createPspApp(pspKey: string): express.Express {
  const key = pspKey.toLowerCase();
  const base = PSP_PROFILES[key];
  if (!base) throw new Error(`Unknown PSP_NAME ${key}; expected one of ${Object.keys(PSP_PROFILES).join(', ')}`);
  const profile = withEnvOverrides(base);
  const processingDelayMs = Number(process.env.PROCESSING_DELAY_MS ?? 300);
  const timeoutDelayMs = Number(process.env.TIMEOUT_DELAY_MS ?? 5000);
  const log = createLogger(key);

  const MODES = [
    'NORMAL', //             everything works
    'HTTP_500', //           /v1/payments and /v1/refunds answer 503 -> orchestrator fails over
    'TIMEOUT', //            /v1/payments hangs for TIMEOUT_DELAY_MS -> orchestrator times out and fails over
    'DECLINE', //            /v1/payments answers 422 DO_NOT_HONOR -> hard decline, no failover
    'INSUFFICIENT_FUNDS', // withdrawals accepted, then FAILED webhook with INSUFFICIENT_FUNDS
    'WRONG_SIGNING_KEY', //  webhooks signed with the wrong secret -> orchestrator must reject (401)
    'WEBHOOK_LOST', //       payment completes at the PSP but no webhook is sent -> reconciliation finds it
  ] as const;
  type Mode = (typeof MODES)[number];
  let mode: Mode = 'NORMAL';

  const DEFAULT_BALANCE = 10000;
  let payoutBalance: Record<string, number> = {};
  const balanceOf = (ccy: string) => payoutBalance[ccy] ?? DEFAULT_BALANCE;

  interface Txn {
    merchantId: string; // OAuth client id of the merchant account that created it
    pspReference: string;
    merchantReference: string;
    type: 'DEPOSIT' | 'WITHDRAWAL';
    amount: number;
    currency: string;
    status: 'PROCESSING' | 'SUCCESS' | 'FAILED' | 'REFUNDED';
    refundedAmount: number;
    settledAmount: number | null;
    settledCurrency: string | null;
    fxRate: number | null;
    reason: string | null;
    callbackUrl: string;
    createdAt: string;
    updatedAt: string;
  }
  const txns = new Map<string, Txn>();
  const tokens = new Map<string, { expiresAt: number; merchantId: string }>();
  const deliveries: object[] = [];

  /** Merchant accounts at this PSP: the built-in sandbox merchant + any created via /sandbox/merchants. */
  interface Merchant {
    clientSecret: string;
    webhookSecret: string;
    createdAt: string;
  }
  const merchants = new Map<string, Merchant>([
    [profile.clientId, { clientSecret: profile.clientSecret, webhookSecret: profile.webhookSecret, createdAt: new Date().toISOString() }],
  ]);

  const app = express();
  app.disable('x-powered-by');
  app.use(requestContext(log));
  app.use(express.json({ limit: '100kb' }));
  app.use(express.urlencoded({ extended: false }));

  // ---------- OAuth 2.0 client credentials ----------
  app.post('/oauth/token', (req, res) => {
    let { client_id: id, client_secret: secret } = req.body ?? {};
    const basic = req.header('authorization');
    if (basic?.startsWith('Basic ')) {
      [id, secret] = Buffer.from(basic.slice(6), 'base64').toString('utf8').split(':');
    }
    if (req.body?.grant_type !== 'client_credentials') {
      res.status(400).json({ error: 'unsupported_grant_type' });
      return;
    }
    const m = merchants.get(String(id ?? ''));
    if (!m || m.clientSecret !== secret) {
      log.warn('oauth_invalid_client', { clientId: id });
      res.status(401).json({ error: 'invalid_client' });
      return;
    }
    const token = crypto.randomBytes(24).toString('hex');
    tokens.set(token, { expiresAt: Date.now() + 3600_000, merchantId: String(id) });
    res.json({ access_token: token, token_type: 'Bearer', expires_in: 3600, scope: 'payments' });
  });

  /**
   * Sandbox onboarding: issue a new merchant account (like a PSP's sandbox dashboard would).
   * The orchestration console calls this through the orchestrator when you add a PSP account.
   */
  app.post('/sandbox/merchants', (_req, res) => {
    const clientId = `${key}_mid_${crypto.randomBytes(4).toString('hex')}`;
    const m: Merchant = {
      clientSecret: `sk_sandbox_${crypto.randomBytes(16).toString('hex')}`,
      webhookSecret: `whsec_sandbox_${crypto.randomBytes(16).toString('hex')}`,
      createdAt: new Date().toISOString(),
    };
    merchants.set(clientId, m);
    log.info('sandbox_merchant_created', { clientId });
    res.status(201).json({ clientId, clientSecret: m.clientSecret, webhookSecret: m.webhookSecret, provider: key });
  });

  function requireToken(req: Request, res: Response, next: NextFunction) {
    const auth = req.header('authorization') ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : '';
    const t = tokens.get(token);
    if (!t || t.expiresAt < Date.now()) {
      res.status(401).json({ error: 'invalid_token' });
      return;
    }
    res.locals.merchantId = t.merchantId;
    next();
  }

  /** A merchant only ever sees its own transactions. */
  const ownTxn = (res: Response, ref: unknown) => {
    const t = txns.get(String(ref ?? ''));
    return t && t.merchantId === res.locals.merchantId ? t : undefined;
  };

  // ---------- Payments ----------
  app.post(
    '/v1/payments',
    requireToken,
    asyncHandler(async (req, res) => {
      const reqMode = mode; // capture now, so a test changing mode later does not affect this payment
      if (reqMode === 'HTTP_500') {
        res.status(503).json({ error: 'SERVICE_UNAVAILABLE', message: `${profile.displayName} is temporarily unavailable` });
        return;
      }
      if (reqMode === 'TIMEOUT') {
        await sleep(timeoutDelayMs);
        res.status(504).json({ error: 'UPSTREAM_TIMEOUT' });
        return;
      }
      const { merchantReference, type, amount, currency, callbackUrl } = req.body ?? {};
      if (!merchantReference || !['DEPOSIT', 'WITHDRAWAL'].includes(type) || typeof amount !== 'number' || !callbackUrl) {
        throw new ApiError(400, 'INVALID_REQUEST', 'merchantReference, type, amount, currency, callbackUrl are required');
      }
      const limit = profile.limits[currency];
      if (!limit) {
        res.status(422).json({ error: 'DECLINED', reason: 'CURRENCY_NOT_SUPPORTED' });
        return;
      }
      if (amount < limit.min || amount > limit.max) {
        res.status(422).json({ error: 'DECLINED', reason: 'AMOUNT_OUT_OF_RANGE' });
        return;
      }
      if (reqMode === 'DECLINE') {
        res.status(422).json({ error: 'DECLINED', reason: 'DO_NOT_HONOR' });
        return;
      }
      const merchantId = res.locals.merchantId as string;
      const existing = [...txns.values()].find((t) => t.merchantId === merchantId && t.merchantReference === merchantReference);
      if (existing) {
        // PSP-side idempotency on merchantReference.
        res.status(202).json({ pspReference: existing.pspReference, status: existing.status });
        return;
      }
      const now = new Date().toISOString();
      const txn: Txn = {
        merchantId,
        pspReference: `${key.slice(0, 2).toUpperCase()}-${crypto.randomBytes(8).toString('hex').toUpperCase()}`,
        merchantReference,
        type,
        amount,
        currency,
        status: 'PROCESSING',
        refundedAmount: 0,
        settledAmount: null,
        settledCurrency: null,
        fxRate: null,
        reason: null,
        callbackUrl,
        createdAt: now,
        updatedAt: now,
      };
      txns.set(txn.pspReference, txn);
      log.info('payment_accepted', { pspReference: txn.pspReference, merchantReference, type, amount, currency, mode: reqMode });
      res.status(202).json({ pspReference: txn.pspReference, status: 'PROCESSING' });

      setTimeout(() => {
        completeAsync(txn, reqMode).catch((e) => log.error('async_processing_failed', { error: String(e) }));
      }, processingDelayMs);
    }),
  );

  async function completeAsync(txn: Txn, reqMode: Mode) {
    if (txn.type === 'WITHDRAWAL' && (reqMode === 'INSUFFICIENT_FUNDS' || txn.amount > balanceOf(txn.currency))) {
      txn.status = 'FAILED';
      txn.reason = 'INSUFFICIENT_FUNDS';
    } else {
      txn.status = 'SUCCESS';
      const delta = txn.type === 'DEPOSIT' ? txn.amount : -txn.amount;
      payoutBalance[txn.currency] = round2(balanceOf(txn.currency) + delta);
      // CryptoPay-style settlement: convert to the settlement currency at a (fake) fixed rate.
      if (profile.settlementCurrency && profile.fxRates?.[txn.currency] !== undefined) {
        txn.fxRate = profile.fxRates[txn.currency];
        txn.settledCurrency = profile.settlementCurrency;
        txn.settledAmount = round2(txn.amount * txn.fxRate);
      } else {
        txn.fxRate = 1;
        txn.settledCurrency = txn.currency;
        txn.settledAmount = txn.amount;
      }
    }
    txn.updatedAt = new Date().toISOString();
    log.info('payment_completed', { pspReference: txn.pspReference, status: txn.status, reason: txn.reason });

    if (reqMode === 'WEBHOOK_LOST') {
      log.warn('webhook_dropped_by_simulation', { pspReference: txn.pspReference });
      deliveries.unshift({ pspReference: txn.pspReference, dropped: true, at: new Date().toISOString() });
      return;
    }
    await deliverWebhook(txn, reqMode === 'WRONG_SIGNING_KEY');
  }

  async function deliverWebhook(txn: Txn, useWrongKey: boolean) {
    const body = JSON.stringify({
      event: 'payment.updated',
      psp: key,
      pspReference: txn.pspReference,
      merchantReference: txn.merchantReference,
      type: txn.type,
      status: txn.status,
      amount: txn.amount,
      currency: txn.currency,
      settledAmount: txn.settledAmount,
      settledCurrency: txn.settledCurrency,
      fxRate: txn.fxRate,
      reason: txn.reason,
      occurredAt: txn.updatedAt,
    });
    const merchantSecret = merchants.get(txn.merchantId)?.webhookSecret ?? profile.webhookSecret;
    const secret = useWrongKey ? `${merchantSecret}_ROTATED_WRONG` : merchantSecret;
    // Retry with back-off on non-2xx (except 4xx that will never succeed), like real PSPs do.
    for (let attempt = 1; attempt <= 4; attempt++) {
      let status = 0;
      let respBody = '';
      try {
        const r = await fetch(txn.callbackUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', [SIGNATURE_HEADER]: signPayload(secret, body) },
          body,
          signal: AbortSignal.timeout(3000),
        });
        status = r.status;
        respBody = (await r.text()).slice(0, 300);
      } catch (e) {
        respBody = String((e as Error).message);
      }
      deliveries.unshift({ pspReference: txn.pspReference, attempt, status, response: respBody, wrongKey: useWrongKey, at: new Date().toISOString() });
      if (deliveries.length > 200) deliveries.length = 200;
      log.info('webhook_delivery', { pspReference: txn.pspReference, attempt, status });
      if (status >= 200 && status < 300) return;
      if (status >= 400 && status < 500 && status !== 409 && status !== 429) return; // permanent rejection
      await sleep(300 * attempt);
    }
  }

  app.get('/v1/payments/:ref', requireToken, (req, res) => {
    const t = ownTxn(res, req.params.ref);
    if (!t) {
      res.status(404).json({ error: 'NOT_FOUND' });
      return;
    }
    res.json(publicTxn(t));
  });

  app.post('/v1/refunds', requireToken, (req, res) => {
    if (mode === 'HTTP_500') {
      res.status(503).json({ error: 'SERVICE_UNAVAILABLE' });
      return;
    }
    const { pspReference, amount } = req.body ?? {};
    const t = ownTxn(res, pspReference);
    if (!t) {
      res.status(404).json({ error: 'NOT_FOUND' });
      return;
    }
    if (t.type !== 'DEPOSIT' || t.status !== 'SUCCESS') {
      res.status(422).json({ error: 'DECLINED', reason: 'NOT_REFUNDABLE' });
      return;
    }
    if (typeof amount !== 'number' || amount <= 0 || toCents(t.refundedAmount) + toCents(amount) > toCents(t.amount)) {
      res.status(422).json({ error: 'DECLINED', reason: 'REFUND_AMOUNT_INVALID' });
      return;
    }
    t.refundedAmount = round2(t.refundedAmount + amount);
    if (toCents(t.refundedAmount) === toCents(t.amount)) t.status = 'REFUNDED';
    t.updatedAt = new Date().toISOString();
    const refundReference = `RF-${crypto.randomBytes(6).toString('hex').toUpperCase()}`;
    log.info('refund_processed', { pspReference, amount, refundReference });
    res.json({ refundReference, status: 'SUCCESS', pspReference, amount });
  });

  app.get('/v1/transactions', requireToken, (req, res) => {
    const date = String(req.query.date ?? new Date().toISOString().slice(0, 10));
    const data = [...txns.values()]
      .filter((t) => t.merchantId === res.locals.merchantId && t.createdAt.slice(0, 10) === date)
      .map(publicTxn);
    res.json({ psp: key, date, count: data.length, data });
  });

  const publicTxn = ({ callbackUrl: _c, merchantId: _m, ...rest }: Txn) => rest;

  // ---------- Simulator controls ----------
  app.get('/_sim/mode', (_req, res) => {
    res.json({ psp: key, mode, modes: MODES });
  });
  app.post('/_sim/mode', (req, res) => {
    const m = String(req.body?.mode ?? '').toUpperCase();
    if (!(MODES as readonly string[]).includes(m)) {
      res.status(400).json({ error: 'UNKNOWN_MODE', modes: MODES });
      return;
    }
    mode = m as Mode;
    log.warn('sim_mode_changed', { mode });
    res.json({ psp: key, mode });
  });
  app.post('/_sim/reset', (_req, res) => {
    mode = 'NORMAL';
    payoutBalance = {};
    res.json({ psp: key, mode, note: 'mode and balances reset; transactions kept for reconciliation' });
  });
  app.get('/_sim/webhooks', (_req, res) => {
    res.json({ psp: key, deliveries: deliveries.slice(0, 50) });
  });

  app.get('/health', (_req, res) => {
    res.json({ status: 'UP', psp: key, name: profile.displayName, mode });
  });

  app.use(errorHandler(log));
  return app;
}
