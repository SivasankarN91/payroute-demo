import { config } from './config.js';
import type { PaymentType } from '../shared/pspProfiles.js';
import type { PspAccount } from './configRepo.js';

/**
 * Health tracking = a small circuit breaker per PSP account.
 * After N consecutive technical failures (5xx / timeout / network) the account is marked DOWN
 * for a cool-down period and the router skips it. After the cool-down one request is let
 * through again ("half-open"); a success closes the breaker.
 */
interface Health {
  consecutiveFailures: number;
  downUntil: number; // epoch ms, 0 = healthy
  lastFailure?: string;
}

const health = new Map<string, Health>();
const h = (id: string) => {
  if (!health.has(id)) health.set(id, { consecutiveFailures: 0, downUntil: 0 });
  return health.get(id)!;
};

export const isHealthy = (id: string, now = Date.now()) => h(id).downUntil <= now;

export function recordSuccess(id: string) {
  const s = h(id);
  s.consecutiveFailures = 0;
  s.downUntil = 0;
}

export function recordFailure(id: string, reason: string, now = Date.now()) {
  const s = h(id);
  s.consecutiveFailures += 1;
  s.lastFailure = reason;
  if (s.consecutiveFailures >= config.breakerFailureThreshold) s.downUntil = now + config.breakerCooldownMs;
}

export function healthSnapshot(id: string) {
  const s = h(id);
  return {
    status: isHealthy(id) ? 'UP' : 'DOWN',
    consecutiveFailures: s.consecutiveFailures,
    downUntil: s.downUntil > Date.now() ? new Date(s.downUntil).toISOString() : null,
    lastFailure: s.lastFailure ?? null,
  };
}

export const resetHealth = () => health.clear();

/** Why an account can't take this payment, or null if it can. */
export function ineligibleReason(a: PspAccount, type: PaymentType, currency: string, amount?: number): string | null {
  if (!a.enabled) return 'DISABLED';
  if (!a.supportedTypes.includes(type)) return `${type}_NOT_SUPPORTED`;
  const lim = a.limits[currency];
  if (!lim) return 'CURRENCY_NOT_SUPPORTED';
  if (amount !== undefined && amount < lim.min) return `BELOW_MIN_${lim.min}`;
  if (amount !== undefined && amount > lim.max) return `ABOVE_MAX_${lim.max}`;
  return null;
}

/**
 * Routing rules, applied to the brand's assigned + enabled PSP accounts:
 *  1. account supports the payment type and the currency
 *  2. amount is inside the account's min/max for that currency
 *  3. sorted by priority (lower first)
 * Health is applied by the caller so skipped accounts are recorded in the routing attempts.
 */
export function eligibleAccounts(accounts: PspAccount[], type: PaymentType, currency: string, amount: number): PspAccount[] {
  return accounts.filter((a) => ineligibleReason(a, type, currency, amount) === null).sort((a, b) => a.priority - b.priority);
}
