import { afterEach, describe, expect, it, vi } from 'vitest';
import { siteHomeUrl } from '@/lib/legal-config';
import { RUNTIME_ENV_KEYS } from '@/lib/runtime-env';

afterEach(() => {
  delete window.ENV;
  vi.unstubAllEnvs();
});

describe('siteHomeUrl', () => {
  it("is Corda's public site", () => {
    vi.stubEnv('SITE_URL', '');
    expect(siteHomeUrl()).toBe('https://corda.xyz');
  });

  // Every deployed environment points SITE_URL at the app's own host, so
  // following it would send a declined investor back into the entry gate.
  it.each(['https://app.corda.xyz', 'https://app.uat.devnet.corda.xyz', 'http://localhost:3000'])('ignores SITE_URL %s, which is the app itself', (value) => {
    window.ENV = { SITE_URL: value };
    expect(siteHomeUrl()).toBe('https://corda.xyz');
  });

  it('SITE_URL is exposed to the browser for the legal documents', () => {
    expect(RUNTIME_ENV_KEYS).toContain('SITE_URL');
  });
});
