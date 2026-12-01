import { describe, expect, it } from 'vitest';
import { UK_NOTICE_GATE_PATH, buildUkGatePath, buildUkNoticeReadCookie, isUkNoticeRequired } from '@/lib/uk-notice-gate.server';

function request(path: string, { country, read = false }: { country?: string; read?: boolean } = {}): Request {
  const headers = new Headers();
  if (country) headers.set('CF-IPCountry', country);
  if (read) headers.set('cookie', 'other=x; corda_uk_notice_read=1');
  return new Request(`https://app.example${path}`, { headers });
}

const gateFor = (path: string) => `${UK_NOTICE_GATE_PATH}?redirectTo=${encodeURIComponent(path)}`;

describe('isUkNoticeRequired', () => {
  it.each(['GB', 'gb', ' GB '])('is required for a visitor from %j', (country) => {
    expect(isUkNoticeRequired(request('/', { country }))).toBe(true);
  });

  it.each(['US', 'IE', 'JE', 'GG', 'IM', 'XX', 'T1'])('is not required for a visitor from %j', (country) => {
    expect(isUkNoticeRequired(request('/', { country }))).toBe(false);
  });

  it('is not required for a request that did not come through Cloudflare', () => {
    expect(isUkNoticeRequired(request('/'))).toBe(false);
  });

  it('is not required once the visitor has read it this session', () => {
    expect(isUkNoticeRequired(request('/', { country: 'GB', read: true }))).toBe(false);
  });
});

describe('buildUkGatePath', () => {
  it('sends a UK visitor to the gate, carrying the page they asked for', () => {
    expect(buildUkGatePath(request('/vault?tab=redeem', { country: 'GB' }))).toBe(gateFor('/vault?tab=redeem'));
  });

  it('gates the legal pages too, since the notice must come first', () => {
    expect(buildUkGatePath(request('/terms-of-service', { country: 'GB' }))).toBe(gateFor('/terms-of-service'));
  });

  it("drops the router's _routes parameter from a data request", () => {
    expect(buildUkGatePath(request('/vault?_routes=routes%2Fvault', { country: 'GB' }))).toBe(gateFor('/vault'));
  });

  it('keeps /login as the destination, rather than treating it as a loop', () => {
    expect(buildUkGatePath(request('/login?redirectTo=%2Fportfolio', { country: 'GB' }))).toBe(gateFor('/login?redirectTo=%2Fportfolio'));
  });

  it.each([UK_NOTICE_GATE_PATH, '/uk-notice', '/legal/uk-notice/download', '/healthz', '/version', '/api/session', '/metadata/epic.json'])(
    'lets a UK visitor reach %s without reading the notice',
    (path) => {
      expect(buildUkGatePath(request(path, { country: 'GB' }))).toBeNull();
    }
  );

  it.each(['/UK-Notice-Gate', '/uk-notice-gate/', '/UK-NOTICE/', '/API/session', '/api'])(
    'treats %s as exempt, as the router matches it case-insensitively and ignoring a trailing slash',
    (path) => {
      expect(buildUkGatePath(request(path, { country: 'GB' }))).toBeNull();
    }
  );

  it('lets a UK visitor through once they have read it', () => {
    expect(buildUkGatePath(request('/vault', { country: 'GB', read: true }))).toBeNull();
  });

  it('never gates a non-UK visitor', () => {
    expect(buildUkGatePath(request('/vault', { country: 'FR' }))).toBeNull();
  });
});

describe('buildUkNoticeReadCookie', () => {
  it('is a session cookie, so the notice shows again in a new session', () => {
    const cookie = buildUkNoticeReadCookie();
    expect(cookie).toMatch(/^corda_uk_notice_read=1;/);
    expect(cookie).toContain('Path=/');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).not.toMatch(/Max-Age|Expires/i);
  });

  it('is read back by isUkNoticeRequired', () => {
    const [nameValue] = buildUkNoticeReadCookie().split(';');
    const headers = new Headers({ 'CF-IPCountry': 'GB', cookie: nameValue });
    expect(isUkNoticeRequired(new Request('https://app.example/', { headers }))).toBe(false);
  });
});
