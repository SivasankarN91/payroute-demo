import express from 'express';
import { createLogger } from '../shared/logger.js';
import { errorHandler, requestContext } from '../shared/http.js';
import { createDb, type Db } from './db.js';
import { corsPreflight } from './auth.js';
import { seedIfEmpty } from './seed.js';
import { setTransitionHook } from './repo.js';
import { notifyBrand } from './notifier.js';
import { paymentsRouter } from './routes/payments.js';
import { webhooksRouter } from './routes/webhooks.js';
import { manageRouter } from './routes/manage.js';

/** Builds the orchestrator Express app (DB ready, demo data seeded). server.ts / hosted.ts decide where it listens. */
export async function createOrchestratorApp(): Promise<{ app: express.Express; db: Db }> {
  const log = createLogger('orchestrator');
  const db = await createDb(log);
  await seedIfEmpty(db, log);
  setTransitionHook((id, from, to) => notifyBrand(db, log, id, 'payment.status_changed', from, to));

  const app = express();
  app.disable('x-powered-by');
  app.use(requestContext(log));
  app.use(corsPreflight(db));

  // Webhooks first: they need the RAW body for HMAC verification, before express.json() parses it.
  app.use(webhooksRouter(db, log));
  app.use(express.json({ limit: '100kb' }));

  app.get('/health', async (_req, res) => {
    try {
      await db.query('SELECT 1');
      res.json({ status: 'UP', db: db.kind });
    } catch {
      res.status(503).json({ status: 'DOWN' });
    }
  });
  app.get('/', (_req, res) =>
    res.json({
      service: 'PayRoute orchestrator',
      merchantApi: ['GET /brand', 'GET /payment-methods', 'POST /payments/deposit', 'POST /payments/withdrawal', 'POST /payments/:id/refund', 'GET /payments/:id'],
      managementApi: '/manage/* (X-Admin-Token)',
    }),
  );

  app.use(paymentsRouter(db, log));
  app.use(manageRouter(db, log));
  app.use((_req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } }));
  app.use(errorHandler(log));
  return { app, db };
}
