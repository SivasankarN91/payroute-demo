import { config } from './config.js';
import type { Logger } from '../shared/logger.js';
import type { PspAccount } from './configRepo.js';

/**
 * HTTP client for PSP accounts: OAuth 2.0 client-credentials token cache (per account),
 * per-call timeout, and one automatic token refresh when a PSP answers 401.
 */
interface CachedToken {
  token: string;
  expiresAt: number;
  credentials: string; // cache is invalidated when the account's credentials change
}
const tokens = new Map<string, CachedToken>();

type PspTarget = Pick<PspAccount, 'id' | 'baseUrl' | 'clientId' | 'clientSecret'>;

export class PspCallError extends Error {
  constructor(
    public kind: 'TIMEOUT' | 'NETWORK_ERROR' | 'HTTP_5XX' | 'DECLINED' | 'HTTP_4XX',
    public httpStatus: number | null,
    public body: any,
    message: string,
  ) {
    super(message);
  }
  /** Technical failures are worth trying on another PSP; business declines are not. */
  get retryableOnOtherPsp() {
    return this.kind === 'TIMEOUT' || this.kind === 'NETWORK_ERROR' || this.kind === 'HTTP_5XX';
  }
}

export async function rawFetch(url: string, init: RequestInit, timeoutMs = config.pspTimeoutMs): Promise<Response> {
  try {
    return await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch (e: any) {
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
      throw new PspCallError('TIMEOUT', null, null, `No response within ${timeoutMs}ms`);
    }
    throw new PspCallError('NETWORK_ERROR', null, null, String(e?.cause?.code ?? e?.message ?? e));
  }
}

async function getToken(psp: PspTarget, log: Logger, forceRefresh = false): Promise<string> {
  const creds = `${psp.baseUrl}|${psp.clientId}|${psp.clientSecret}`;
  const cached = tokens.get(psp.id);
  if (!forceRefresh && cached && cached.credentials === creds && cached.expiresAt - 30_000 > Date.now()) return cached.token;
  const res = await rawFetch(`${psp.baseUrl}/oauth/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: psp.clientId, client_secret: psp.clientSecret }).toString(),
  });
  const body: any = await res.json().catch(() => null);
  if (!res.ok || !body?.access_token) {
    const kind = res.status >= 500 ? 'HTTP_5XX' : 'HTTP_4XX';
    throw new PspCallError(kind, res.status, body, `OAuth token request failed (${res.status} ${body?.error ?? ''})`.trim());
  }
  tokens.set(psp.id, { token: body.access_token, expiresAt: Date.now() + Number(body.expires_in ?? 3600) * 1000, credentials: creds });
  log.debug('psp_token_issued', { pspAccountId: psp.id });
  return body.access_token;
}

export async function callPsp(psp: PspTarget, log: Logger, method: string, path: string, payload?: unknown): Promise<any> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await getToken(psp, log, attempt > 0);
    const res = await rawFetch(`${psp.baseUrl}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: payload === undefined ? undefined : JSON.stringify(payload),
    });
    const body: any = await res.json().catch(() => null);
    if (res.status === 401 && attempt === 0) {
      log.info('psp_token_rejected_refreshing', { pspAccountId: psp.id });
      continue;
    }
    if (res.ok) return body;
    if (res.status >= 500) throw new PspCallError('HTTP_5XX', res.status, body, `PSP returned ${res.status}`);
    if (res.status === 422 || res.status === 402) {
      throw new PspCallError('DECLINED', res.status, body, body?.reason ?? body?.error ?? 'Declined');
    }
    throw new PspCallError('HTTP_4XX', res.status, body, body?.error ?? `PSP returned ${res.status}`);
  }
  throw new PspCallError('HTTP_4XX', 401, null, 'PSP rejected a freshly issued token');
}

export const forgetToken = (accountId: string) => tokens.delete(accountId);
