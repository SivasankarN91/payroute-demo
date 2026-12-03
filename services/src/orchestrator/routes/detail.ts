import type { Db } from '../db.js';
import { getEvents, getRefunds, toApi, type PaymentRow } from '../repo.js';
import { getNotifications } from '../notifier.js';

/** Full payment detail shared by the Console (monitoring) and a brand's CRM. */
export async function paymentDetail(db: Db, p: PaymentRow) {
  const { rows: webhooks } = await db.query(
    `SELECT psp, signature_valid, rejection_reason, result, received_at FROM webhook_events WHERE payment_id = $1 ORDER BY id`,
    [p.id],
  );
  return {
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
  };
}
