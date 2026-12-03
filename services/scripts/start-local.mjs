// Starts everything as child processes (no Docker needed):
//   3 mock PSPs (8081-8083), the orchestrator (8080) and the 3 portals (3000-3002).
// Without DATABASE_URL the orchestrator uses embedded PGlite (in-memory PostgreSQL).
// Usage: npm run start:local      (Ctrl+C stops everything)
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const procs = [
  { name: 'alphapay', script: 'dist/psp/server.js', env: { PSP_NAME: 'alphapay' } },
  { name: 'betapay', script: 'dist/psp/server.js', env: { PSP_NAME: 'betapay' } },
  { name: 'cryptopay', script: 'dist/psp/server.js', env: { PSP_NAME: 'cryptopay' } },
  { name: 'orchestrator', script: 'dist/orchestrator/server.js', env: {} },
  { name: 'console', script: 'dist/portals/server.js', env: { PORTAL: 'console' } },
  { name: 'client', script: 'dist/portals/server.js', env: { PORTAL: 'client' } },
  { name: 'crm', script: 'dist/portals/server.js', env: { PORTAL: 'crm' } },
];

const children = procs.map(({ name, script, env }) => {
  const child = spawn(process.execPath, [script], { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  const prefix = `[${name.padEnd(12)}] `;
  const pipe = (stream, out) =>
    stream.on('data', (buf) => buf.toString().split(/\r?\n/).filter(Boolean).forEach((l) => out.write(prefix + l + '\n')));
  pipe(child.stdout, process.stdout);
  pipe(child.stderr, process.stderr);
  child.on('exit', (code) => {
    console.log(`${prefix}exited with code ${code}`);
    shutdown(code ?? 1);
  });
  return child;
});

setTimeout(() => {
  console.log(`
  PayRoute is up:
    Orchestration Console  http://localhost:3000   (admin token: demo-admin-token)
    Client portals         http://localhost:3001/acme-trading/   (alex@example.test / demo1234)
    Brand CRMs             http://localhost:3002/acme-trading/   (admin@acme-trading.test / demo1234)
    Orchestrator API       http://localhost:8080
`);
}, 2500);

let stopping = false;
function shutdown(code = 0) {
  if (stopping) return;
  stopping = true;
  children.forEach((c) => c.kill());
  setTimeout(() => process.exit(code), 300);
}
process.on('SIGINT', () => shutdown(0));
process.on('SIGTERM', () => shutdown(0));
