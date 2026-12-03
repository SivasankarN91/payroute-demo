import type { Db } from './db.js';
import type { Logger } from '../shared/logger.js';
import { signPayload, SIGNATURE_HEADER } from '../shared/hmac.js';
import { getBrand } from './configRepo.js';
import { getPayment, toApi } from './repo.js';
import { sleep } from '../shared/http.js';

/**
 * Brand callbacks: every status change is POSTed to the brand's callback URL, signed with the
 * brand's callback secret using the same scheme the PSPs use towards us:
 *   X-PayRoute-Signature: t=<unix>,v1=hex(HMAC-SHA256(callbackSecret, "<t>.<raw body>"))
 * Delivery is asynchronous (never blocks the API), retried 3 times, and every attempt is logged
 * in brand_notifications so the back office can show what the brand was told and when.
 */
export function notifyBrand(db: Db, log: Logger, paymentId: string, event: string, from: string | null, to: string) {
  deliver(db, log, paymentId, event, from, to).catch((e) => log.error('brand_notify_failed', { paymentId, error: String(e) }));
}

async function deliver(db: Db, log: Logger, paymentId: string, event: string, from: string | null, to: string) {
  const row = await getPayment(db, paymentId);
  if (!row) return;
  const brand = await getBrand(db, row.brand_id);
  if (!brand?.callbackUrl) return;
  const p = toApi(row);
  const body = JSON.stringify({
    event,
    brandId: brand.id,
    paymentId: p.id,
    type: p.type,
    previousStatus: from,
    status: to,
    amount: p.amount,
    currency: p.currency,
    customerId: p.customerId,
    pspAccountId: p.pspAccountId,
    refundedAmount: p.refundedAmount,
    failureReason: p.failureReason,
    occurredAt: new Date().toISOString(),
  });
  for (let attempt = 1; attempt <= 3; attempt++) {
    let httpStatus: number | null = null;
    let error: string | null = null;
    try {
      const r = await fetch(brand.callbackUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', [SIGNATURE_HEADER]: signPayload(brand.callbackSecret, body) },
        body,
        signal: AbortSignal.timeout(3000),
      });
      httpStatus = r.status;
    } catch (e: any) {
      error = String(e?.cause?.code ?? e?.message ?? e);
    }
    await db.query(
      `INSERT INTO brand_notifications (brand_id, payment_id, event, status, url, attempt, http_status, error) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [brand.id, paymentId, event, to, brand.callbackUrl, attempt, httpStatus, error],
    );
    if (httpStatus !== null && httpStatus >= 200 && httpStatus < 300) return;
    log.warn('brand_callback_retry', { paymentId, brandId: brand.id, attempt, httpStatus, error });
    await sleep(400 * attempt);
  }
}

export async function getNotifications(db: Db, paymentId: string) {
  const { rows } = await db.query('SELECT * FROM brand_notifications WHERE payment_id = $1 ORDER BY id', [paymentId]);
  return rows.map((r: any) => ({
    event: r.event,
    status: r.status,
    url: r.url,
    attempt: r.attempt,
    httpStatus: r.http_status,
    error: r.error,
    at: new Date(r.created_at).toISOString(),
  }));
}
