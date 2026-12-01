import { publicInvestorBackendEndpoint } from '@/lib/investor-backend';

export const WAITLIST_PATH = '/v1/waitlist';

// Kept in lockstep with investor-backend requirements
export const WAITLIST_SOURCE = 'investor-ui-welcome-modal';
export const WAITLIST_CONSENT_VERSION = 'waitlist-v1-2026-11';

export async function joinWaitlist(accessToken: string, backendUrl: string | null | undefined): Promise<void> {
  const res = await fetch(publicInvestorBackendEndpoint(WAITLIST_PATH, backendUrl), {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${accessToken}`,
    },
    body: JSON.stringify({
      source: WAITLIST_SOURCE,
      consentVersion: WAITLIST_CONSENT_VERSION,
    }),
  });
  if (res.status !== 202) {
    throw new Error(`Failed to join the waitlist (${res.status})`);
  }
}
