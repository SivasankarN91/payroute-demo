/**
 * Payment state machine.
 *
 *  Deposit:     CREATED ──► PENDING ──► SUCCESS ──► REFUNDED
 *                  │           │
 *                  └──► FAILED ◄┘
 *
 *  Withdrawal:  AWAITING_APPROVAL ──(approve)──► PENDING ──► SUCCESS / FAILED
 *                     │    └──────(approve, no PSP)──► FAILED
 *                     └──(reject)──► REJECTED
 *
 * CREATED           : deposit stored, no PSP has accepted it yet
 * AWAITING_APPROVAL : withdrawal waiting for a back-office decision (nothing sent to a PSP)
 * PENDING           : a PSP accepted it (HTTP 202) and will confirm by signed webhook
 * SUCCESS           : PSP confirmed by webhook
 * FAILED            : no route / every PSP failed / hard decline / PSP reported failure
 * REJECTED          : withdrawal rejected by an operator
 * REFUNDED          : SUCCESS deposit refunded in full (partial refunds keep SUCCESS)
 */
export type PaymentStatus = 'CREATED' | 'AWAITING_APPROVAL' | 'PENDING' | 'SUCCESS' | 'FAILED' | 'REJECTED' | 'REFUNDED';

export const ALL_STATUSES: PaymentStatus[] = ['CREATED', 'AWAITING_APPROVAL', 'PENDING', 'SUCCESS', 'FAILED', 'REJECTED', 'REFUNDED'];

export const TRANSITIONS: Record<PaymentStatus, PaymentStatus[]> = {
  CREATED: ['PENDING', 'FAILED'],
  AWAITING_APPROVAL: ['PENDING', 'FAILED', 'REJECTED'],
  PENDING: ['SUCCESS', 'FAILED'],
  SUCCESS: ['REFUNDED'],
  FAILED: [],
  REJECTED: [],
  REFUNDED: [],
};

export const canTransition = (from: PaymentStatus, to: PaymentStatus) => TRANSITIONS[from].includes(to);

export const isTerminal = (s: PaymentStatus) => TRANSITIONS[s].length === 0;
