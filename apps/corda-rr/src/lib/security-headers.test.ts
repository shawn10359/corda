import { afterEach, describe, expect, it } from 'vitest';

import { SECURITY_HEADERS, applySecurityHeaders, contentSecurityPolicy } from '@/lib/security-headers';

const csp = (headers: Headers) => headers.get('Content-Security-Policy') ?? '';
const directive = (policy: string, name: string) =>
  policy
    .split(';')
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${name} `)) ?? '';

describe('security headers', () => {
  afterEach(() => {
    delete process.env.CSP_REPORT_ONLY;
    delete process.env.PUBLIC_SOLANA_RPC_URL;
    delete process.env.PUBLIC_INVESTOR_BACKEND_URL;
    delete process.env.PUBLIC_COOKIEBOT_CBID;
  });

  it('stamps every header onto a response', () => {
    const headers = applySecurityHeaders(new Headers());
    for (const name of Object.keys(SECURITY_HEADERS)) {
      expect(headers.get(name)).toBe(SECURITY_HEADERS[name]);
    }
  });

  it('leaves camera and microphone alone so Sumsub KYC still works', () => {
    const permissions = SECURITY_HEADERS['Permissions-Policy'];
    expect(permissions).not.toContain('camera');
    expect(permissions).not.toContain('microphone');
  });

  it('denies framing in both the legacy and the CSP form', () => {
    expect(SECURITY_HEADERS['X-Frame-Options']).toBe('DENY');
    expect(csp(applySecurityHeaders(new Headers()))).toContain("frame-ancestors 'none'");
  });

  /* Observatory takes 20 off for any of these in script-src: the B+ we are fixing. */
  it('keeps script-src free of everything Observatory marks down', () => {
    const scriptSrc = directive(contentSecurityPolicy('abc123'), 'script-src');
    expect(scriptSrc).toContain("'nonce-abc123'");
    expect(scriptSrc).not.toContain("'unsafe-inline'");
    expect(scriptSrc).not.toContain("'unsafe-eval'");
    expect(scriptSrc).not.toContain('data:');
    expect(scriptSrc).toEqual(expect.not.stringMatching(/\shttps:(\s|$)/));
    expect(contentSecurityPolicy('abc123')).toContain("object-src 'none'");
  });

  it('confines unsafe-inline to style-src', () => {
    const policy = contentSecurityPolicy('abc123');
    const unsafe = policy
      .split(';')
      .map((part) => part.trim())
      .filter((part) => part.includes("'unsafe-inline'"));
    expect(unsafe).toEqual([expect.stringMatching(/^style-src /)]);
  });

  it('names the configured backend and RPC origins so fetches are not blocked', () => {
    process.env.PUBLIC_SOLANA_RPC_URL = 'https://rpc.example.com/?api-key=x';
    process.env.PUBLIC_INVESTOR_BACKEND_URL = 'https://api.example.com';
    const connectSrc = directive(contentSecurityPolicy('abc123'), 'connect-src');
    expect(connectSrc).toContain('https://api.example.com');
    expect(connectSrc).toContain('https://rpc.example.com');
    // web3.js subscribes over a websocket on the same host.
    expect(connectSrc).toContain('wss://rpc.example.com');
    expect(connectSrc).not.toContain('api-key');
  });

  it("allows Cookiebot's hosts only when a CBID is configured", () => {
    const before = contentSecurityPolicy('abc123');
    expect(before).not.toContain('cookiebot.com');

    process.env.PUBLIC_COOKIEBOT_CBID = '0b6c5a1e-4f2d-4c3a-9e8b-1a2b3c4d5e6f';
    const policy = contentSecurityPolicy('abc123');
    expect(directive(policy, 'connect-src')).toContain('https://consentcdn.cookiebot.com');
    expect(directive(policy, 'frame-src')).toContain('https://consentcdn.cookiebot.com');
    expect(directive(policy, 'img-src')).toContain('https://imgsct.cookiebot.com');
    // strict-dynamic already trusts the script our bundle appends.
    expect(directive(policy, 'script-src')).not.toContain('cookiebot');
  });

  it('can report instead of block, for rolling out on one environment', () => {
    process.env.CSP_REPORT_ONLY = '1';
    const headers = applySecurityHeaders(new Headers(), 'abc123');
    expect(headers.get('Content-Security-Policy-Report-Only')).toContain('script-src');
    expect(headers.get('Content-Security-Policy')).toBeNull();
  });
});
