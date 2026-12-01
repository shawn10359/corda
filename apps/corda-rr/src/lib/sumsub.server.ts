/**
 * Signed calls to the Sumsub API. The secret-key HMAC must never reach the
 * browser, hence the `.server` suffix — Vite refuses the import from client
 * code.
 *
 * Needs `INVESTOR_SUMSUB_APP_TOKEN` + `INVESTOR_SUMSUB_SECRET_KEY` from
 * process.env (not import.meta.env — those get bundled). The base URL is
 * overridable (SUMSUB_API_BASE_URL) so local dev can route through a host
 * proxy when the pod cannot reach api.sumsub.com directly; the HMAC is signed
 * over the path only, so proxying to a different host is fine.
 */

import { createHmac } from 'node:crypto';

const BASE = (process.env.SUMSUB_API_BASE_URL ?? 'https://api.sumsub.com').replace(/\/+$/, '');

const TIMEOUT_MS = 8000;

export class SumsubUnconfiguredError extends Error {}

export type SumsubResponse = { status: number; body: unknown };

export async function sumsubRequest(method: 'GET' | 'POST', path: string, body?: string): Promise<SumsubResponse> {
  const appToken = (process.env.INVESTOR_SUMSUB_APP_TOKEN ?? '').trim();
  const secretKey = (process.env.INVESTOR_SUMSUB_SECRET_KEY ?? '').trim();
  if (!appToken || !secretKey) {
    throw new SumsubUnconfiguredError('sumsub credentials are unset');
  }

  const ts = Math.floor(Date.now() / 1000).toString();
  // HMAC-SHA256-HEX(secret, ts + method + path + body).
  const sig = createHmac('sha256', secretKey)
    .update(ts + method + path + (body ?? ''))
    .digest('hex');

  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      accept: 'application/json',
      ...(body ? { 'content-type': 'application/json' } : {}),
      'X-App-Token': appToken,
      'X-App-Access-Sig': sig,
      'X-App-Access-Ts': ts,
    },
    ...(body ? { body } : {}),
    signal: AbortSignal.timeout(TIMEOUT_MS),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
}

/** `GET /resources/applicants/-;externalUserId=…/one`; 404 means no applicant yet. */
export function fetchApplicantByExternalUserId(externalUserId: string): Promise<SumsubResponse> {
  return sumsubRequest('GET', `/resources/applicants/-;externalUserId=${encodeURIComponent(externalUserId)}/one`);
}

/** `GET /resources/applicants/{id}/one`, by Sumsub's own applicant id. */
export function fetchApplicantById(applicantId: string): Promise<SumsubResponse> {
  return sumsubRequest('GET', `/resources/applicants/${encodeURIComponent(applicantId)}/one`);
}
