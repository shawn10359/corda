/* ══════════════════════════════════════════════════════════════
   "GET NOTIFIED" CLIENT
   ------------------------------------------------------------
   The browser side of investor-backend's POST /v1/notify, called
   directly like /v1/auth/me. The email travels in the JSON body,
   never in the URL, and nothing here logs it.
   ══════════════════════════════════════════════════════════════ */

import { publicInvestorBackendEndpoint } from '@/lib/investor-backend';
import { runtimeEnv } from '@/lib/runtime-env';
import type { UpcomingVaultId } from '@/lib/upcoming-vaults';

export const NOTIFY_PATH = '/v1/notify';

export function notifySiteKey(): string | null {
  if (runtimeEnv('PUBLIC_NOTIFY_ENABLED') !== '1') return null;
  return runtimeEnv('PUBLIC_TURNSTILE_SITE_KEY') ?? null;
}

/** The consent line the modal shows. investor-backend refuses any other version, so bump both
 *  this and its NOTIFY_CONSENT_VERSION on any wording change. */
export const NOTIFY_CONSENT_VERSION = 'notify-v1-2026-10';

export interface NotifyRequest {
  email: string;
  vaultId: UpcomingVaultId;
  captchaToken: string;
}

/** The codes investor-backend answers 400 with. */
export const NOTIFY_REQUEST_ERRORS = ['invalid_request', 'invalid_email', 'invalid_vault', 'captcha_failed'] as const;
export type NotifyRequestError = (typeof NOTIFY_REQUEST_ERRORS)[number];

export type NotifyError = NotifyRequestError | 'rate_limited' | 'unavailable' | 'network';

export type NotifyResult = { ok: true } | { ok: false; error: NotifyError };

export async function submitNotify(request: NotifyRequest, backendUrl: string | null | undefined): Promise<NotifyResult> {
  let response: Response;
  try {
    response = await fetch(publicInvestorBackendEndpoint(NOTIFY_PATH, backendUrl), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // Always the current wording: the modal shows no other.
      body: JSON.stringify({ ...request, consentVersion: NOTIFY_CONSENT_VERSION }),
    });
  } catch {
    return { ok: false, error: 'network' };
  }

  if (response.status === 202) return { ok: true };
  if (response.status === 429) return { ok: false, error: 'rate_limited' };
  // 503: signups are switched off here. 502: the Turnstile check could not run.
  if (response.status === 502 || response.status === 503) return { ok: false, error: 'unavailable' };
  if (response.status === 400) {
    const body: unknown = await response.json().catch(() => null);
    const code = (body as { error?: unknown } | null)?.error;
    if (NOTIFY_REQUEST_ERRORS.includes(code as NotifyRequestError)) {
      return { ok: false, error: code as NotifyRequestError };
    }
    return { ok: false, error: 'invalid_request' };
  }
  return { ok: false, error: 'network' };
}
