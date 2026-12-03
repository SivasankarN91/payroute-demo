import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger } from './shared/logger.js';

/**
 * Single-process, single-URL mode for free hosting (Render, Koyeb, a small VM...).
 * Everything the docker-compose setup runs as 7 containers is mounted into ONE Express server:
 *
 *   /                 landing page + guided tour (for recruiters / reviewers)
 *   /console/         Orchestration Console
 *   /portal/          Client Portal (brand cashier) + demo callback receiver at /portal/callbacks
 *   /backoffice/      Back Office
 *   /api/...          orchestrator API (merchant + management + PSP webhooks)
 *   /psp/<name>/...   the three mock PSPs (incl. /_sim/mode to break them on purpose)
 *
 * The orchestrator still talks to the PSPs (and they to it) over real HTTP, through this server's
 * own port, so OAuth, timeouts, failover and HMAC webhooks behave exactly as in the multi-service setup.
 * Data lives in embedded PGlite unless DATABASE_URL is set (e.g. a free Neon / Supabase Postgres).
 */
const log = createLogger('hosted');
const port = Number(process.env.PORT ?? 10000);
const internal = `http://127.0.0.1:${port}`;
const external = (process.env.RENDER_EXTERNAL_URL ?? process.env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/+$/, '');
const externalOrigin = new URL(external).origin;
const localAliases = [`http://localhost:${port}`, `http://127.0.0.1:${port}`];
const origins = [...new Set([externalOrigin, ...localAliases])].join(',');

const setDefault = (k: string, v: string) => {
  if (!process.env[k]) process.env[k] = v;
};
setDefault('ORCHESTRATOR_PUBLIC_URL', `${internal}/api`); // PSPs -> orchestrator webhooks (internal hop)
setDefault('PUBLIC_API_URL', `${external}/api`); // shown in the console
setDefault('ALPHAPAY_URL', `${internal}/psp/alphapay`);
setDefault('BETAPAY_URL', `${internal}/psp/betapay`);
setDefault('CRYPTOPAY_URL', `${internal}/psp/cryptopay`);
setDefault('ADMIN_ORIGINS', origins);
setDefault('DEMO_BRAND_ORIGINS', origins);
setDefault('DEMO_BRAND_CALLBACK_URL', `${internal}/portal/callbacks`);
setDefault('DEMO_MODE', 'true');
setDefault('PUBLIC_DEMO', 'true');

async function main() {
  // Imported after the env is set: these modules read their configuration at import time.
  const { createOrchestratorApp } = await import('./orchestrator/app.js');
  const { createPspApp } = await import('./psp/app.js');
  const { createPortalApp } = await import('./portals/app.js');

  const { app: orchestrator } = await createOrchestratorApp();
  const adminToken = process.env.ADMIN_TOKEN ?? 'demo-admin-token';
  const links = { console: '/console/', client: '/portal/', backoffice: '/backoffice/', home: '/' };
  const portalOpts = { apiUrl: '/api', links, demoMode: true, adminToken, publicDemo: process.env.PUBLIC_DEMO === 'true' };

  const app = express();
  app.disable('x-powered-by');
  app.get('/health', (_req, res) => res.json({ status: 'UP', mode: 'hosted' }));

  app.use('/api', orchestrator);
  for (const psp of ['alphapay', 'betapay', 'cryptopay']) app.use(`/psp/${psp}`, createPspApp(psp));

  const mounts: [string, 'console' | 'client' | 'backoffice'][] = [
    ['/console', 'console'],
    ['/portal', 'client'],
    ['/backoffice', 'backoffice'],
  ];
  for (const [prefix, name] of mounts) {
    // Pages use relative asset URLs, so the trailing slash matters: /console -> /console/
    app.use(prefix, (req, res, next) => (req.originalUrl === prefix ? res.redirect(301, `${prefix}/`) : next()));
    app.use(prefix, createPortalApp(name, portalOpts));
  }

  const landingDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../portals/landing');
  app.get('/site.js', (_req, res) => {
    res.type('application/javascript').send(
      `window.PAYROUTE_SITE = ${JSON.stringify({
        owner: process.env.OWNER_NAME ?? 'Sivasankar N',
        linkedin: process.env.OWNER_LINKEDIN_URL ?? '',
        github: process.env.GITHUB_REPO_URL ?? '',
        adminToken,
      })};`,
    );
  });
  app.use(express.static(landingDir));

  app.listen(port, () => {
    log.info('hosted_started', { port, external, db: process.env.DATABASE_URL ? 'postgres' : 'pglite (in-memory)' });
    seedDemoTraffic().catch((e) => log.error('demo_traffic_failed', { error: String(e) }));
  });
}

/** Fills a fresh instance with a realistic mix of transactions so every portal has something to show. */
async function seedDemoTraffic() {
  const api = `${internal}/api`;
  const admin = { 'X-Admin-Token': process.env.ADMIN_TOKEN ?? 'demo-admin-token', 'Content-Type': 'application/json', 'X-Operator': 'ops.demo' };
  const existing = await fetch(`${api}/manage/payments?limit=1`, { headers: admin }).then((r) => r.json());
  if (existing.count > 0) return;

  const brands = { acme: 'pk_test_demo_acme_trading_0001', nova: 'pk_test_demo_nova_games_0002' };
  let n = 0;
  const pay = async (key: string, kind: 'deposit' | 'withdrawal', body: object): Promise<string> => {
    const r = await fetch(`${api}/payments/${kind}`, {
      method: 'POST',
      headers: { 'X-Api-Key': key, 'Content-Type': 'application/json', 'Idempotency-Key': `boot-${Date.now()}-${n++}` },
      body: JSON.stringify(body),
    });
    return (await r.json()).id;
  };
  const mode = (psp: string, m: string) =>
    fetch(`${internal}/psp/${psp}/_sim/mode`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: m }) });
  const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

  const d1 = await pay(brands.acme, 'deposit', { amount: 250, currency: 'USD', customerId: 'cust-1001' });
  await pay(brands.acme, 'deposit', { amount: 89.99, currency: 'EUR', customerId: 'cust-1002' });
  await pay(brands.acme, 'deposit', { amount: 320, currency: 'GBP', customerId: 'cust-1003' });
  await pay(brands.acme, 'deposit', { amount: 5000, currency: 'USD', customerId: 'cust-1004', pspAccountId: 'psa_betapay_main' });
  await pay(brands.nova, 'deposit', { amount: 135000, currency: 'KRW', customerId: 'nova-77' });
  await mode('alphapay', 'HTTP_500');
  await pay(brands.acme, 'deposit', { amount: 60, currency: 'USD', customerId: 'cust-1005' }); // fails over to BetaPay
  await mode('alphapay', 'DECLINE');
  await pay(brands.acme, 'deposit', { amount: 45, currency: 'USD', customerId: 'cust-1006' }); // hard decline
  await fetch(`${internal}/psp/alphapay/_sim/reset`, { method: 'POST' });
  await fetch(`${api}/manage/psps/health/reset`, { method: 'POST', headers: admin });
  const w1 = await pay(brands.acme, 'withdrawal', { amount: 120, currency: 'EUR', customerId: 'cust-1002' });
  await pay(brands.acme, 'withdrawal', { amount: 300, currency: 'USD', customerId: 'cust-1001' });
  await pay(brands.nova, 'withdrawal', { amount: 80, currency: 'USD', customerId: 'nova-77' });
  await wait(1200);
  await fetch(`${api}/manage/payments/${w1}/approve`, { method: 'POST', headers: admin });
  await fetch(`${api}/manage/payments/${d1}/refund`, {
    method: 'POST',
    headers: { ...admin, 'Idempotency-Key': 'boot-refund' },
    body: JSON.stringify({ amount: 50 }),
  });
  log.info('demo_traffic_seeded', { payments: n });
}

main().catch((e) => {
  log.error('startup_failed', { error: String(e?.stack ?? e) });
  process.exit(1);
});
