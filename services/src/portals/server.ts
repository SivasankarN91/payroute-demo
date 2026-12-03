import { createLogger } from '../shared/logger.js';
import { createPortalApp, type PortalName } from './app.js';

/**
 * Runs ONE portal per process (local start script / docker compose):
 *   PORTAL=console :3000 · PORTAL=client :3001 (/<brand>/) · PORTAL=crm :3002 (/<brand>/)
 */
const PORTS: Record<PortalName, number> = { console: 3000, client: 3001, crm: 3002 };
const portal = (process.env.PORTAL ?? 'console').toLowerCase() as PortalName;
if (!PORTS[portal]) throw new Error(`PORTAL must be one of ${Object.keys(PORTS).join(', ')}`);
const port = Number(process.env.PORT ?? PORTS[portal]);
const slash = (u: string) => (u.endsWith('/') ? u : `${u}/`);

createPortalApp(portal, {
  apiUrl: process.env.PUBLIC_API_URL ?? 'http://localhost:8080',
  basePath: '/',
  links: {
    console: slash(process.env.CONSOLE_URL ?? 'http://localhost:3000'),
    client: slash(process.env.CLIENT_PORTAL_URL ?? 'http://localhost:3001'),
    crm: slash(process.env.CRM_URL ?? 'http://localhost:3002'),
  },
  demoMode: (process.env.DEMO_MODE ?? 'true') === 'true',
  adminToken: process.env.ADMIN_TOKEN ?? 'demo-admin-token',
}).listen(port, () => createLogger(`portal-${portal}`).info('portal_started', { portal, port }));
