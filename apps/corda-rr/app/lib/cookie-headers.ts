import { COOKIE_DEFAULTS } from '@/lib/session-cookies';

export function serializeCookie(name: string, value: string, maxAgeSec: number): string {
  const parts = [`${name}=${value}`, `Path=${COOKIE_DEFAULTS.path}`, `Max-Age=${maxAgeSec}`, `SameSite=Lax`, `HttpOnly`];
  if (COOKIE_DEFAULTS.secure) parts.push('Secure');
  return parts.join('; ');
}

export function readCookie(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(/;\s*/)) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (decodeURIComponent(part.slice(0, eq).trim()) === name) {
      return decodeURIComponent(part.slice(eq + 1).trim());
    }
  }
  return undefined;
}

export function cookieReaderFromHeader(header: string | null) {
  const map = new Map<string, string>();
  if (header) {
    for (const part of header.split(/;\s*/)) {
      const eq = part.indexOf('=');
      if (eq < 0) continue;
      map.set(decodeURIComponent(part.slice(0, eq).trim()), decodeURIComponent(part.slice(eq + 1).trim()));
    }
  }
  return {
    get(name: string) {
      const v = map.get(name);
      return v === undefined ? undefined : { value: v };
    },
  };
}
