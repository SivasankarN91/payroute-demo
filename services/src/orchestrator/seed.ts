import type { Db } from './db.js';
import type { Logger } from '../shared/logger.js';
import { PSP_PROFILES } from '../shared/pspProfiles.js';
import { DEMO_BRANDS, DEMO_PASSWORD } from '../shared/demo.js';
import { config, providerDefaultBaseUrl } from './config.js';
import { createAccount, createBrand } from './configRepo.js';
import { createBrandUser, createCustomer } from './identity.js';

export { DEMO_BRANDS };

/**
 * First-run demo data (only when there are no brands yet):
 *  - one PSP account per provider, using each simulator's built-in sandbox merchant
 *  - "Acme Trading" (all three PSP accounts) and "Nova Games" (AlphaPay + CryptoPay), each with
 *    its own CRM admin (+ an agent for Acme) and a few customers in different KYC states
 * All keys and passwords are FAKE demo values (see src/shared/demo.ts).
 */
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
    const [admin, ...others] = b.crmUsers;
    await createBrand(
      db,
      {
        name: b.name,
        allowedOrigins: config.demoBrandOrigins,
        callbackUrl: config.demoBrandCallbackUrl,
        pspAccountIds: b.accounts,
        crmAdmin: { name: admin.name, email: admin.email },
      },
      { id: b.id, apiKey: b.apiKey, callbackSecret: `whsec_brand_demo_${b.id}`, slug: b.slug, crmAdminId: admin.id, crmAdminPassword: DEMO_PASSWORD },
    );
    for (const u of others) {
      await createBrandUser(db, b.id, { name: u.name, email: u.email, role: u.role, password: DEMO_PASSWORD }, { id: u.id });
    }
    for (const c of b.customers) {
      await createCustomer(db, b.id, { name: c.name, email: c.email, country: c.country, password: DEMO_PASSWORD }, 'seed', {
        id: c.id,
        kycStatus: c.kycStatus,
      });
    }
  }
  log.info('demo_data_seeded', { brands: DEMO_BRANDS.map((b) => b.slug) });
}
