import { loginUrl } from './session';

/**
 * Send the browser to sign in again when the backend says the session has gone.
 *
 * Wrapping fetch rather than each call site: the curator screens fetch from a
 * dozen places, and an operator who has been working for longer than the session
 * lifetime would otherwise meet a screen that simply fails to load.
 *
 * Only 401 triggers this. A 403 means signed in but not permitted, and sending
 * that to the sign-in page would bounce the operator through Entra and back to
 * the same refusal.
 */
/// Set once the session is known. Until then, and where SSO is disabled, a 401 is
/// not something signing in would fix.
let signInAvailable = false;

export function setSignInAvailable(available: boolean) {
  signInAvailable = available;
}

export function installSessionExpiryHandler() {
  const original = window.fetch;

  window.fetch = async (...args: Parameters<typeof fetch>) => {
    const response = await original(...args);
    if (signInAvailable && response.status === 401 && isBackendRequest(args[0])) {
      window.location.assign(loginUrl());
    }
    return response;
  };
}

/** Same-origin backend calls only — a 401 from anywhere else is not our session. */
function isBackendRequest(input: RequestInfo | URL): boolean {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (url.startsWith('/api/')) return true;
  try {
    const parsed = new URL(url, window.location.origin);
    return parsed.origin === window.location.origin && parsed.pathname.startsWith('/api/');
  } catch {
    return false;
  }
}
