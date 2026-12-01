import { readCookie } from '~/lib/cookie-headers';
import { COOKIE_DEFAULTS } from '@/lib/session-cookies';
import { addRedirectParamToGatePath, normalizeRoutePath } from '@/lib/redirect-to';

export const UK_NOTICE_GATE_PATH = '/uk-notice-gate';

// United Kingdom (GB, which also covers Northern Ireland)
// Jersey, Guernsey and the Isle of Man are not included
const UK_COUNTRY_CODE = 'GB';
const UK_NOTICE_COOKIE = 'corda_uk_notice_read';
const CLOUDFLARE_COUNTRY_HEADER = 'cf-ipcountry';
const EXEMPT_PATHS = new Set([UK_NOTICE_GATE_PATH, '/uk-notice', '/legal/uk-notice/download', '/healthz', '/version']);
const EXEMPT_PREFIXES = ['/api/', '/metadata/'];

export function isUkNoticeRequired(request: Request): boolean {
  const country = request.headers.get(CLOUDFLARE_COUNTRY_HEADER)?.trim().toUpperCase() ?? '';
  const isUkVisitor = UK_COUNTRY_CODE === country;
  const hasReadUkNotice = readCookie(request.headers.get('cookie'), UK_NOTICE_COOKIE) === '1';
  return isUkVisitor && !hasReadUkNotice;
}

export function buildUkGatePath(request: Request): string | null {
  const url = new URL(request.url);
  const pathname = normalizeRoutePath(url.pathname);
  const isPathExempt = EXEMPT_PATHS.has(pathname) || EXEMPT_PREFIXES.some((prefix) => `${pathname}/`.startsWith(prefix));
  if (!isUkNoticeRequired(request) || isPathExempt) {
    return null;
  }
  // A client-side navigation arrives as a data request carrying the router's
  // own `_routes` parameter, which is not part of the page the visitor asked for.
  url.searchParams.delete('_routes');
  return addRedirectParamToGatePath(UK_NOTICE_GATE_PATH, `${url.pathname}${url.search}`);
}

export function buildUkNoticeReadCookie(): string {
  const parts = [`${UK_NOTICE_COOKIE}=1`, `Path=${COOKIE_DEFAULTS.path}`, 'SameSite=Lax', 'HttpOnly'];
  if (COOKIE_DEFAULTS.secure) {
    parts.push('Secure');
  }
  return parts.join('; ');
}
