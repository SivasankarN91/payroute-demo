import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import type { Db } from './db.js';
import { ApiError, asyncHandler } from '../shared/http.js';

type Handler = (req: Request, res: Response) => Promise<{ status: number; body: unknown }>;

/**
 * Idempotency-Key support for POST endpoints.
 *  - header is required (400 if missing)
 *  - first request claims the key (INSERT ... ON CONFLICT DO NOTHING) and runs the handler
 *  - the response is saved BEFORE it is sent, so a retry always finds it
 *  - same key + same body  -> stored response replayed, header Idempotent-Replayed: true
 *  - same key + other body -> 422 IDEMPOTENCY_KEY_REUSED
 *  - same key still running -> 409 IDEMPOTENCY_REQUEST_IN_PROGRESS
 *  - 4xx results are stored (they are deterministic); 5xx / crashes release the key so the client can retry
 * Keys are scoped per brand and per endpoint, so two brands (or a deposit and a refund) never collide.
 */
export function idempotent(db: Db, handler: Handler) {
  return asyncHandler(async (req, res) => {
    const key = req.header('idempotency-key');
    if (!key) throw new ApiError(400, 'IDEMPOTENCY_KEY_REQUIRED', 'Idempotency-Key header is required');
    if (key.length > 255) throw new ApiError(400, 'IDEMPOTENCY_KEY_INVALID', 'Idempotency-Key is too long');
    // Scoped per caller (brand, plus the signed-in customer or CRM user if any) and per endpoint.
    const caller = [res.locals.brand?.id ?? 'platform', res.locals.customer?.id, res.locals.user?.id].filter(Boolean).join(':');
    const endpoint = `${caller} ${req.method} ${req.baseUrl}${req.path}`;
    const hash = crypto.createHash('sha256').update(JSON.stringify(req.body ?? {})).digest('hex');

    const claimed = await db.query(
      `INSERT INTO idempotency_keys (idem_key, endpoint, request_hash, state) VALUES ($1, $2, $3, 'IN_PROGRESS')
       ON CONFLICT DO NOTHING RETURNING idem_key`,
      [key, endpoint, hash],
    );
    if (!claimed.rows[0]) {
      const { rows } = await db.query(
        'SELECT request_hash, state, response_code, response_body FROM idempotency_keys WHERE idem_key = $1 AND endpoint = $2',
        [key, endpoint],
      );
      const existing = rows[0];
      if (existing.request_hash !== hash) {
        throw new ApiError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was already used with a different request body');
      }
      if (existing.state === 'IN_PROGRESS') {
        throw new ApiError(409, 'IDEMPOTENCY_REQUEST_IN_PROGRESS', 'A request with this Idempotency-Key is still being processed');
      }
      res.setHeader('Idempotent-Replayed', 'true');
      res.status(existing.response_code).json(existing.response_body);
      return;
    }

    let result: { status: number; body: unknown };
    try {
      result = await handler(req, res);
    } catch (e) {
      if (e instanceof ApiError && e.status < 500) {
        result = { status: e.status, body: { error: { code: e.code, message: e.message, details: e.details } } };
      } else {
        await db.query('DELETE FROM idempotency_keys WHERE idem_key = $1 AND endpoint = $2', [key, endpoint]);
        throw e;
      }
    }
    await db.query(
      `UPDATE idempotency_keys SET state = 'COMPLETED', response_code = $3, response_body = $4::text::jsonb
       WHERE idem_key = $1 AND endpoint = $2`,
      [key, endpoint, result.status, JSON.stringify(result.body)],
    );
    res.status(result.status).json(result.body);
  });
}
