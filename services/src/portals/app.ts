import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger } from '../shared/logger.js';
import { DEMO_BRANDS, DEMO_PASSWORD } from '../shared/demo.js';

/**
 * Serves one of the three browser apps (plain HTML + JS, no build step). Each talks to the
 * orchestrator API from the browser, exactly like a real separate frontend would:
 *   console  Orchestration Console      platform team   (management API, admin token)
 *   client   Client Portal / cashier    a brand's customers, at <base>/<brand-slug>/  (customer API)
 *   crm      CRM / back office          a brand's staff,     at <base>/<brand-slug>/  (CRM API)
 * The client portal app also stands in for the brands' own backends and receives their signed
 * status callbacks at POST <base>/callbacks.
 * Asset URLs in the pages are relative, so an app works at "/" (its own port) or under a prefix
 * such as "/portal/" (single-URL hosted mode).
 */
export type PortalName = 'console' | 'client' | 'crm';

export interface PortalOptions {
  apiUrl: string; // what the BROWSER uses to reach the API (absolute URL or same-origin path like "/api")
  basePath: string; // where this app is mounted, e.g. "/" or "/portal/" (used to find the brand slug in the URL)
  links: { console: string; client: string; crm: string; home?: string };
  demoMode: boolean;
  adminToken: string;
  publicDemo?: boolean; // shown as a pill in hosted mode
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../portals');
const RESERVED = new Set(['shared', 'callbacks', 'health']);

export function createPortalApp(portal: PortalName, opts: PortalOptions): express.Express {
  const log = createLogger(`portal-${portal}`);
  const app = express();
  app.disable('x-powered-by');

  // <base>/<brand-slug>/... serves the same app; the page reads the slug from its own URL.
  if (portal !== 'console') {
    app.use((req, res, next) => {
      const m = req.path.match(/^\/([a-z0-9][a-z0-9-]*)(\/.*)?$/);
      if (!m || RESERVED.has(m[1])) return next();
      const query = req.url.slice(req.path.length);
      if (!m[2]) return res.redirect(302, `${req.baseUrl}/${m[1]}/${query}`);
      req.url = m[2] + query;
      next();
    });
  }

  app.get('/config.js', (_req, res) => {
    const cfg: Record<string, unknown> = {
      portal,
      apiUrl: opts.apiUrl,
      basePath: opts.basePath,
      links: opts.links,
      publicDemo: !!opts.publicDemo,
    };
    if (opts.demoMode) {
      // FAKE demo identities seeded by the orchestrator, shown as sign-in hints.
      cfg.demo = {
        password: DEMO_PASSWORD,
        brands: DEMO_BRANDS.map((b) => ({
          name: b.name,
          slug: b.slug,
          crmUsers: b.crmUsers.map((u) => ({ email: u.email, role: u.role })),
          customers: b.customers.map((c) => ({ email: c.email, name: c.name, kycStatus: c.kycStatus })),
        })),
      };
      if (portal === 'console') cfg.demoAdminToken = opts.adminToken;
    }
    res.type('application/javascript').send(`window.PAYROUTE_CONFIG = ${JSON.stringify(cfg)};`);
  });

  if (portal === 'client') {
    const received: object[] = [];
    app.post('/callbacks', express.text({ type: '*/*', limit: '100kb' }), (req, res) => {
      let body: any = null;
      try {
        body = JSON.parse(String(req.body));
      } catch {
        body = { raw: String(req.body).slice(0, 500) };
      }
      // Keep the raw bytes too: a receiver must verify the HMAC over exactly what was sent.
      received.unshift({ receivedAt: new Date().toISOString(), signature: req.header('x-payroute-signature') ?? null, raw: String(req.body), body });
      if (received.length > 200) received.length = 200;
      log.info('brand_callback_received', { paymentId: body?.paymentId, status: body?.status, event: body?.event });
      res.json({ received: true });
    });
    app.get('/callbacks/log', (req, res) => {
      const brandId = req.query.brandId ? String(req.query.brandId) : null;
      const paymentId = req.query.paymentId ? String(req.query.paymentId) : null;
      res.json({
        data: received.filter((r: any) => (!brandId || r.body?.brandId === brandId) && (!paymentId || r.body?.paymentId === paymentId)).slice(0, 50),
      });
    });
  }

  app.use('/shared', express.static(path.join(root, 'shared'), { index: false }));
  app.use(express.static(path.join(root, portal)));
  app.get('/health', (_req, res) => res.json({ status: 'UP', portal }));
  return app;
}
