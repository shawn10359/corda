/* ══════════════════════════════════════════════════════════════
   SIGNED-COOKIE HELPERS
   ------------------------------------------------------------
   Sign and verify cookie payloads with HMAC-SHA256 via the Web
   Crypto API. Works in both the Edge runtime (middleware) and
   Node runtime (route handlers).

   Cookie value format: `base64url(json).base64url(sig)`
   ══════════════════════════════════════════════════════════════ */

export const COOKIE_NAMES = {
  terms: 'corda_terms',
  session: 'corda_session',
} as const;

export type CookieName = (typeof COOKIE_NAMES)[keyof typeof COOKIE_NAMES];

export type TermsPayload = { at: string };

/** The signed-in Privy DID, and when (seconds since the epoch) the access token behind it expires. */
export type SessionPayload = { did: string; exp: number };

const enc = new TextEncoder();
const dec = new TextDecoder();

function base64UrlEncode(bytes: Uint8Array): string {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlDecode(input: string): Uint8Array {
  const pad = input.length % 4 === 0 ? '' : '='.repeat(4 - (input.length % 4));
  const s = atob(input.replace(/-/g, '+').replace(/_/g, '/') + pad);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

async function getKey(): Promise<CryptoKey> {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 16) {
    throw new Error('SESSION_SECRET env var is missing or too short (min 16 chars). See .env.example.');
  }
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

function timingSafeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function signPayload<T>(payload: T): Promise<string> {
  const json = JSON.stringify(payload);
  const body = base64UrlEncode(enc.encode(json));
  const key = await getKey();
  const sigBuf = await crypto.subtle.sign('HMAC', key, enc.encode(body));
  const sig = base64UrlEncode(new Uint8Array(sigBuf));
  return `${body}.${sig}`;
}

export async function verifyPayload<T>(value: string | undefined): Promise<T | null> {
  if (!value || !value.includes('.')) return null;
  const [body, sig] = value.split('.');
  if (!body || !sig) return null;
  try {
    const key = await getKey();
    const expected = await crypto.subtle.sign('HMAC', key, enc.encode(body));
    if (!timingSafeEqual(new Uint8Array(expected), base64UrlDecode(sig))) return null;
    return JSON.parse(dec.decode(base64UrlDecode(body))) as T;
  } catch {
    return null;
  }
}

export type CookieSetOptions = {
  name: CookieName;
  value: string;
  maxAgeSec: number;
};

export const COOKIE_DEFAULTS = {
  httpOnly: true,
  sameSite: 'lax' as const,
  path: '/',
  secure: process.env.NODE_ENV === 'production',
};

export const COOKIE_TTL = {
  terms: 60 * 60 * 24 * 365, // 1 year
} as const;
