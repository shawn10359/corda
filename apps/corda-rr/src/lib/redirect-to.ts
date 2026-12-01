export const REDIRECT_QUERY_PARAM = 'redirectTo';

const PLACEHOLDER_ORIGIN = 'http://app.invalid';

/** A pathname as React Router matches it: ignoring case and a trailing slash, so `/Login/` equals `/login`. */
export function normalizeRoutePath(pathname: string): string {
  return pathname.toLowerCase().replace(/\/+$/, '') || '/';
}

export function getSafeRedirectPath(redirectTo: string | null | undefined, { fallback = '/', sender }: { fallback?: string; sender?: string } = {}): string {
  if (!redirectTo || !redirectTo.startsWith('/') || redirectTo.startsWith('//') || redirectTo.startsWith('/\\')) {
    return fallback;
  }
  let url: URL;
  try {
    url = new URL(redirectTo, PLACEHOLDER_ORIGIN);
  } catch {
    return fallback;
  }
  const hasModifiedOrigin = url.origin !== PLACEHOLDER_ORIGIN;
  const doesRedirectToSender = !!sender && normalizeRoutePath(url.pathname) === normalizeRoutePath(sender);
  if (hasModifiedOrigin || doesRedirectToSender) {
    return fallback;
  }
  return `${url.pathname}${url.search}${url.hash}`;
}

export function addRedirectParamToGatePath(gatePath: string, redirectTo: string): string {
  return `${gatePath}?${REDIRECT_QUERY_PARAM}=${encodeURIComponent(redirectTo)}`;
}
