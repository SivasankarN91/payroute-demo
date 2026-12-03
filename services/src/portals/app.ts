import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLogger } from '../shared/logger.js';

/**
 * Serves one of the three browser apps (plain HTML + JS, no build step). Each one talks to the
 * orchestrator API directly from the browser, exactly like a real separate frontend would:
 *   console     Orchestration Console   (management API)
 *   client      Client Portal / cashier (merchant API, brand API key + allowed origin)
 *   backoffice  Back Office             (management API)
 * The client portal app also acts as the demo brand's backend for status callbacks:
 *   POST callbacks  receives the orchestrator's signed callbacks; GET callbacks/log lists them.
 * All asset URLs in the pages are relative, so an app works at "/" (own port) or under a path
 * prefix such as "/portal/" (single-URL hosted mode).
 */
export type PortalName = 'console' | 'client' | 'backoffice';

export interface PortalOptions {
  apiUrl: string; // what the BROWSER uses to reach the API (absolute URL or same-origin path like "/api")
  links: { console: string; client: string; backoffice: string; home?: string };
  demoMode: boolean;
  adminToken: string;
  publicDemo?: boolean; // shown as a banner in hosted mode
}

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../portals');

export function createPortalApp(portal: PortalName, opts: PortalOptions): express.Express {
  const log = createLogger(`portal-${portal}`);
  const app = express();
  app.disable('x-powered-by');

  app.get('/config.js', (_req, res) => {
    const cfg: Record<string, unknown> = { portal, apiUrl: opts.apiUrl, links: opts.links, publicDemo: !!opts.publicDemo };
    if (opts.demoMode && portal === 'client') {
      // FAKE demo keys seeded by the orchestrator, so the cashier works out of the box.
      cfg.demoBrands = [
        { name: 'Acme Trading', apiKey: 'pk_test_demo_acme_trading_0001' },
        { name: 'Nova Games', apiKey: 'pk_test_demo_nova_games_0002' },
      ];
    }
    if (opts.demoMode && portal !== 'client') cfg.demoAdminToken = opts.adminToken;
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
