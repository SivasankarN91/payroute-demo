import { createPspApp } from './app.js';
import { PSP_PROFILES } from '../shared/pspProfiles.js';
import { createLogger } from '../shared/logger.js';

/** Runs ONE mock PSP per process: PSP_NAME=alphapay|betapay|cryptopay (local start script / docker compose). */
const key = (process.env.PSP_NAME ?? 'alphapay').toLowerCase();
const port = Number(process.env.PORT ?? PSP_PROFILES[key]?.defaultPort ?? 8081);
createPspApp(key).listen(port, () => createLogger(key).info('psp_started', { psp: key, port }));
