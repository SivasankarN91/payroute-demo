import type { Db } from '../db.js';
import type { Logger } from '../../shared/logger.js';
import { ApiError } from '../../shared/http.js';
import { toCents } from '../../shared/pspProfiles.js';
import { callPsp } from '../pspClient.js';
import { listAccounts } from '../configRepo.js';
import type { PaymentRow } from '../repo.js';

/**
 * Daily reconciliation (UTC day): pulls each PSP account's transaction report and compares it
 * with our records.
 *   MATCHED                  same reference, status, amount, refunded amount
 *   MISSING_AT_PSP           we routed it to the PSP but the PSP has no record
 *   MISSING_IN_ORCHESTRATOR  PSP has a transaction we never created (or lost)
 *   STATUS_MISMATCH          e.g. PSP says SUCCESS but we are still PENDING (lost webhook)
 *   AMOUNT_MISMATCH          amount, currency or refunded amount differ
 * PENDING here vs PROCESSING at the PSP counts as IN_FLIGHT, not a break.
 */
const PSP_TO_ORCH: Record<string, string> = { PROCESSING: 'PENDING', SUCCESS: 'SUCCESS', FAILED: 'FAILED', REFUNDED: 'REFUNDED' };

export async function runReconciliation(db: Db, log: Logger, dateParam?: string) {
  const date = dateParam ?? new Date().toISOString().slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new ApiError(400, 'VALIDATION_ERROR', 'date must be YYYY-MM-DD');

  const { rows: ours } = await db.query<PaymentRow>(
    `SELECT * FROM payments WHERE psp_account_id IS NOT NULL AND psp_reference IS NOT NULL
     AND (created_at AT TIME ZONE 'UTC')::date = $1::date`,
    [date],
  );

  const summary = { matched: 0, inFlight: 0, mismatched: 0 };
  const mismatches: any[] = [];
  const psps: any[] = [];

  for (const acc of await listAccounts(db)) {
    const mine = ours.filter((p) => p.psp_account_id === acc.id);
    let theirs: any[];
    try {
      const report = await callPsp(acc, log, 'GET', `/v1/transactions?date=${date}`);
      theirs = report.data ?? [];
    } catch (e) {
      psps.push({ pspAccountId: acc.id, name: acc.name, psp: acc.provider, reachable: false, error: String((e as Error).message) });
      continue;
    }
    const byRef = new Map(theirs.map((t) => [t.pspReference, t]));
    let matched = 0;
    let inFlight = 0;
    let broken = 0;
    const add = (m: object) => {
      mismatches.push({ pspAccountId: acc.id, psp: acc.provider, ...m });
      broken++;
    };

    for (const p of mine) {
      const t = byRef.get(p.psp_reference!);
      const orch = { status: p.status, amount: Number(p.amount), currency: p.currency.trim(), refundedAmount: Number(p.refunded_amount) };
      if (!t) {
        add({ type: 'MISSING_AT_PSP', paymentId: p.id, pspReference: p.psp_reference, orchestrator: orch, pspRecord: null });
        continue;
      }
      byRef.delete(p.psp_reference!);
      const pspRec = { status: t.status, amount: t.amount, currency: t.currency, refundedAmount: t.refundedAmount ?? 0 };
      if (toCents(t.amount) !== toCents(orch.amount) || t.currency !== orch.currency || toCents(pspRec.refundedAmount) !== toCents(orch.refundedAmount)) {
        add({ type: 'AMOUNT_MISMATCH', paymentId: p.id, pspReference: p.psp_reference, orchestrator: orch, pspRecord: pspRec });
      } else if (PSP_TO_ORCH[t.status] !== p.status) {
        add({ type: 'STATUS_MISMATCH', paymentId: p.id, pspReference: p.psp_reference, orchestrator: orch, pspRecord: pspRec });
      } else if (p.status === 'PENDING') {
        inFlight++;
      } else {
        matched++;
      }
    }
    for (const t of byRef.values()) {
      add({
        type: 'MISSING_IN_ORCHESTRATOR',
        paymentId: t.merchantReference ?? null,
        pspReference: t.pspReference,
        orchestrator: null,
        pspRecord: { status: t.status, amount: t.amount, currency: t.currency, refundedAmount: t.refundedAmount ?? 0 },
      });
    }
    summary.matched += matched;
    summary.inFlight += inFlight;
    summary.mismatched += broken;
    psps.push({
      pspAccountId: acc.id,
      name: acc.name,
      psp: acc.provider,
      reachable: true,
      orchestratorCount: mine.length,
      pspCount: theirs.length,
      matched,
      inFlight,
      mismatched: broken,
    });
  }

  log.info('reconciliation_run', { date, ...summary });
  return { date, generatedAt: new Date().toISOString(), summary, psps, mismatches };
}
