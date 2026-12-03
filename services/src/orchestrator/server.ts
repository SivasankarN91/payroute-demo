import { createLogger } from '../shared/logger.js';
import { config } from './config.js';
import { createOrchestratorApp } from './app.js';

/** Runs the orchestrator on its own port (local start script / docker compose). */
const log = createLogger('orchestrator');

createOrchestratorApp()
  .then(({ app, db }) =>
    app.listen(config.port, () => log.info('orchestrator_started', { port: config.port, publicUrl: config.publicUrl, db: db.kind })),
  )
  .catch((e) => {
    log.error('startup_failed', { error: String(e?.stack ?? e) });
    process.exit(1);
  });
