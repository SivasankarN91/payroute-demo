import { PSP_PROFILES } from '../shared/pspProfiles.js';

const num = (v: string | undefined, d: number) => (v ? Number(v) : d);
const list = (v: string | undefined, d: string) =>
  (v ?? d)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

export const config = {
  port: num(process.env.PORT, 8080),
  /** URL the PSPs use to reach our webhook endpoint (inside docker: http://orchestrator:8080). */
  publicUrl: process.env.ORCHESTRATOR_PUBLIC_URL ?? 'http://localhost:8080',
  /** URL a browser uses to reach the API (shown in the console). */
  browserApiUrl: process.env.PUBLIC_API_URL ?? 'http://localhost:8080',
  pspTimeoutMs: num(process.env.PSP_TIMEOUT_MS, 1500),
  breakerFailureThreshold: num(process.env.BREAKER_FAILURE_THRESHOLD, 3),
  breakerCooldownMs: num(process.env.BREAKER_COOLDOWN_MS, 30000),
  webhookToleranceSeconds: num(process.env.WEBHOOK_TOLERANCE_SECONDS, 300),
  /** Enables demo-only endpoints such as POST /manage/psps/health/reset (used by tests). */
  demoMode: (process.env.DEMO_MODE ?? 'true') === 'true',
  /** Management API credential (console + back office). FAKE demo value. */
  adminToken: process.env.ADMIN_TOKEN ?? 'demo-admin-token',
  /** Browser origins allowed to call the management API (console + back office). */
  adminOrigins: list(
    process.env.ADMIN_ORIGINS,
    'http://localhost:3000,http://127.0.0.1:3000,http://localhost:3002,http://127.0.0.1:3002',
  ),
  /**
   * Public internet demo (hosted mode): outbound calls (PSP base URLs, brand callback URLs) may only
   * target the hosts below, and visitors can create a limited number of brands / PSP accounts.
   * Without this, anyone could point the server at arbitrary URLs (SSRF).
   */
  publicDemo: process.env.PUBLIC_DEMO === 'true',
  outboundHostAllowlist: list(process.env.OUTBOUND_HOST_ALLOWLIST, '127.0.0.1,localhost'),
  publicDemoMaxBrands: num(process.env.PUBLIC_DEMO_MAX_BRANDS, 25),
  publicDemoMaxPspAccounts: num(process.env.PUBLIC_DEMO_MAX_PSP_ACCOUNTS, 20),
  /** Seed values for the demo brands. */
  demoBrandOrigins: list(process.env.DEMO_BRAND_ORIGINS, 'http://localhost:3001,http://127.0.0.1:3001'),
  demoBrandCallbackUrl: process.env.DEMO_BRAND_CALLBACK_URL ?? 'http://localhost:3001/callbacks',
};

/** Built-in provider integrations (code). PSP accounts (config) are created on top of these. */
export const PROVIDERS = PSP_PROFILES;

export const providerDefaultBaseUrl = (provider: string) =>
  process.env[`${provider.toUpperCase()}_URL`] ?? `http://localhost:${PSP_PROFILES[provider]?.defaultPort ?? 0}`;
