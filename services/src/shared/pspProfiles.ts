/**
 * Demo PSP profiles. All credentials below are FAKE demo values for local use only.
 * Both sides (orchestrator and mock PSP) read them so the demo runs with zero setup;
 * secrets can be overridden with environment variables (see README).
 */
export type PaymentType = 'DEPOSIT' | 'WITHDRAWAL';

export interface AmountLimit {
  min: number;
  max: number;
}

export interface PspProfile {
  key: string; // lower-case id used in URLs, e.g. /webhooks/alphapay
  displayName: string;
  defaultPort: number;
  clientId: string;
  clientSecret: string;
  webhookSecret: string;
  priority: number; // lower = tried first
  supportedTypes: PaymentType[];
  limits: Record<string, AmountLimit>; // per currency
  /** If set, the PSP settles in this currency using fxRates[currency] (CryptoPay). */
  settlementCurrency?: string;
  fxRates?: Record<string, number>; // 1 unit of currency = rate units of settlementCurrency
}

export const PSP_PROFILES: Record<string, PspProfile> = {
  alphapay: {
    key: 'alphapay',
    displayName: 'AlphaPay',
    defaultPort: 8081,
    clientId: 'payroute-alphapay-client',
    clientSecret: 'demo-alphapay-client-secret',
    webhookSecret: 'whsec_demo_alphapay_not_a_real_key',
    priority: 1,
    supportedTypes: ['DEPOSIT', 'WITHDRAWAL'],
    limits: { USD: { min: 1, max: 1000 }, EUR: { min: 1, max: 1000 }, INR: { min: 100, max: 100000 } },
  },
  betapay: {
    key: 'betapay',
    displayName: 'BetaPay',
    defaultPort: 8082,
    clientId: 'payroute-betapay-client',
    clientSecret: 'demo-betapay-client-secret',
    webhookSecret: 'whsec_demo_betapay_not_a_real_key',
    priority: 2,
    supportedTypes: ['DEPOSIT', 'WITHDRAWAL'],
    limits: { USD: { min: 1, max: 50000 }, EUR: { min: 1, max: 50000 }, GBP: { min: 1, max: 50000 } },
  },
  cryptopay: {
    key: 'cryptopay',
    displayName: 'CryptoPay',
    defaultPort: 8083,
    clientId: 'payroute-cryptopay-client',
    clientSecret: 'demo-cryptopay-client-secret',
    webhookSecret: 'whsec_demo_cryptopay_not_a_real_key',
    priority: 3,
    supportedTypes: ['DEPOSIT', 'WITHDRAWAL'],
    limits: { USD: { min: 10, max: 100000 }, KRW: { min: 10000, max: 100000000 } },
    settlementCurrency: 'USD',
    // Fake, fixed rate so tests are deterministic: 1 USD = 1350 KRW.
    fxRates: { USD: 1, KRW: 1 / 1350 },
  },
};

export function withEnvOverrides(profile: PspProfile): PspProfile {
  const p = profile.key.toUpperCase();
  return {
    ...profile,
    clientId: process.env[`${p}_CLIENT_ID`] ?? profile.clientId,
    clientSecret: process.env[`${p}_CLIENT_SECRET`] ?? profile.clientSecret,
    webhookSecret: process.env[`${p}_WEBHOOK_SECRET`] ?? profile.webhookSecret,
  };
}

/** Money helpers: compare and add in integer cents to avoid floating-point drift. */
export const toCents = (n: number) => Math.round(n * 100);
export const fromCents = (c: number) => c / 100;
export const round2 = (n: number) => fromCents(toCents(n));
