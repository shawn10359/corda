import { COOKIEBOT_CONNECT_SOURCES, COOKIEBOT_FRAME_SOURCES, COOKIEBOT_IMG_SOURCES } from '@/lib/cookie-consent';

/** Keep in step with `bff_core::security_headers` — investor-backend serves `/v1` on this
 *  same hostname. */
export const SECURITY_HEADERS: Record<string, string> = {
  'Strict-Transport-Security': 'max-age=63072000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  /** Camera and microphone are omitted on purpose: a policy here overrides the Sumsub KYC
   *  iframe's own `allow` and breaks onboarding. */
  'Permissions-Policy': 'accelerometer=(), bluetooth=(), geolocation=(), gyroscope=(), magnetometer=(), ' + 'midi=(), payment=(), serial=(), usb=()',
};

const PRIVY = [
  'https://auth.privy.io',
  'https://*.privy.io',
  // A different registrable domain from privy.io, so the wildcard above misses it.
  'https://*.rpc.privy.systems',
];
/** Turnstile, if the Privy app has CAPTCHA on. Framed, so strict-dynamic does not cover it. */
const TURNSTILE = ['https://challenges.cloudflare.com'];
const SUMSUB = ['https://*.sumsub.com'];
/** Privy's WalletConnect connector: the wallet list, the relay and Verify's iframe. */
const WALLETCONNECT = ['https://*.walletconnect.com', 'https://*.walletconnect.org', 'https://*.reown.com', 'https://api.web3modal.org'];
/** The relay is a websocket, so it belongs to connect-src and nowhere else. */
const WALLETCONNECT_RELAY = ['wss://*.walletconnect.com', 'wss://*.walletconnect.org'];
/** Cookiebot's own hosts, listed only where a CBID turns the banner on. */
function cookiebotSources(sources: string[]): string[] {
  return process.env.PUBLIC_COOKIEBOT_CBID?.trim() ? sources : [];
}
const GOOGLE_FONTS_CSS = 'https://fonts.googleapis.com';
const GOOGLE_FONTS_FILES = 'https://fonts.gstatic.com';

function originOf(url: string | undefined): string | null {
  if (!url) return null;
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
}

/** The RPC host appears twice: web3.js subscribes over a websocket, a source of its own. */
function runtimeConnectSources(): string[] {
  const sources = new Set<string>();
  const rpc = originOf(process.env.PUBLIC_SOLANA_RPC_URL);
  if (rpc) {
    sources.add(rpc);
    sources.add(rpc.replace(/^https:/, 'wss:'));
  }
  for (const name of ['PUBLIC_INVESTOR_BACKEND_URL', 'PUBLIC_SENTRY_DSN']) {
    const origin = originOf(process.env[name]);
    if (origin) sources.add(origin);
  }
  return [...sources];
}

/** Nonced because the page ships inline scripts; `strict-dynamic` covers the Sumsub widget
 *  and Cookiebot, which are appended as script tags at runtime. */
export function contentSecurityPolicy(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    `style-src 'self' 'unsafe-inline' ${GOOGLE_FONTS_CSS}`,
    `font-src 'self' ${GOOGLE_FONTS_FILES}`,
    `img-src ${["'self'", 'data:', 'blob:', ...SUMSUB, ...cookiebotSources(COOKIEBOT_IMG_SOURCES)].join(' ')}`,
    `connect-src ${[
      "'self'",
      ...runtimeConnectSources(),
      ...PRIVY,
      ...SUMSUB,
      ...WALLETCONNECT,
      ...WALLETCONNECT_RELAY,
      ...cookiebotSources(COOKIEBOT_CONNECT_SOURCES),
    ].join(' ')}`,
    `frame-src ${[...PRIVY, ...SUMSUB, ...WALLETCONNECT, ...TURNSTILE, ...cookiebotSources(COOKIEBOT_FRAME_SOURCES)].join(' ')}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join('; ');
}

/** Report violations without blocking, to roll the policy out on one environment first. */
export function cspHeaderName(): string {
  return process.env.CSP_REPORT_ONLY === '1' ? 'Content-Security-Policy-Report-Only' : 'Content-Security-Policy';
}

export function applySecurityHeaders(headers: Headers, nonce?: string): Headers {
  for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
    headers.set(name, value);
  }
  // A response that renders no document has no scripts to nonce.
  headers.set(cspHeaderName(), nonce ? contentSecurityPolicy(nonce) : "frame-ancestors 'none'");
  return headers;
}
