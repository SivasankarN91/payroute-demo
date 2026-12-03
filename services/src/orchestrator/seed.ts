import type { Db } from './db.js';
import type { Logger } from '../shared/logger.js';
import { PSP_PROFILES } from '../shared/pspProfiles.js';
import { config, providerDefaultBaseUrl } from './config.js';
import { createAccount, createBrand } from './configRepo.js';

/**
 * First-run demo data (only when there are no brands yet):
 *  - one PSP account per provider, using each simulator's built-in sandbox merchant
 *  - "Acme Trading": all three PSP accounts
 *  - "Nova Games": AlphaPay + CryptoPay only (shows per-brand PSP configuration)
 * The API keys are fixed, FAKE demo values so the client portal and tests work out of the box.
 */
export const DEMO_BRANDS = [
  { id: 'brd_acme', name: 'Acme Trading', apiKey: 'pk_test_demo_acme_trading_0001', accounts: ['psa_alphapay_main', 'psa_betapay_main', 'psa_cryptopay_main'] },
  { id: 'brd_nova', name: 'Nova Games', apiKey: 'pk_test_demo_nova_games_0002', accounts: ['psa_alphapay_main', 'psa_cryptopay_main'] },
];

export async function seedIfEmpty(db: Db, log: Logger) {
  const { rows } = await db.query('SELECT count(*)::int AS n FROM brands');
  if (rows[0].n > 0) return;

  for (const p of Object.values(PSP_PROFILES)) {
    const id = `psa_${p.key}_main`;
    const exists = await db.query('SELECT 1 FROM psp_accounts WHERE id = $1', [id]);
    if (exists.rows.length) continue;
    await createAccount(
      db,
      {
        provider: p.key,
        name: `${p.displayName} · Main MID`,
        baseUrl: providerDefaultBaseUrl(p.key),
        clientId: process.env[`${p.key.toUpperCase()}_CLIENT_ID`] ?? p.clientId,
        clientSecret: process.env[`${p.key.toUpperCase()}_CLIENT_SECRET`] ?? p.clientSecret,
        webhookSecret: process.env[`${p.key.toUpperCase()}_WEBHOOK_SECRET`] ?? p.webhookSecret,
        supportedTypes: p.supportedTypes,
        limits: p.limits,
        priority: p.priority * 10,
        enabled: true,
      },
      id,
    );
  }

  for (const b of DEMO_BRANDS) {
    await createBrand(
      db,
      {
        name: b.name,
        allowedOrigins: config.demoBrandOrigins,
        callbackUrl: config.demoBrandCallbackUrl,
        pspAccountIds: b.accounts,
      },
      { id: b.id, apiKey: b.apiKey, callbackSecret: `whsec_brand_demo_${b.id}` },
    );
  }
  log.info('demo_data_seeded', { brands: DEMO_BRANDS.map((b) => b.name) });
}
