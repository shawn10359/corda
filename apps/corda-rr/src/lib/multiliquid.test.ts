import { afterEach, describe, expect, it, vi } from 'vitest';
import { MULTILIQUID_DEFAULT_SWAP_URL, multiliquidPaused, multiliquidSwapUrl } from '@/lib/multiliquid';
import { RUNTIME_ENV_KEYS } from '@/lib/runtime-env';

afterEach(() => {
  delete window.ENV;
  vi.unstubAllEnvs();
});

describe('multiliquidSwapUrl', () => {
  it('is off when the flag is unset', () => {
    expect(multiliquidSwapUrl()).toBeNull();
  });

  it.each(['0', 'true', 'yes', ''])('is off when the flag is %j', (flag) => {
    window.ENV = { PUBLIC_MULTILIQUID_ENABLED: flag };
    expect(multiliquidSwapUrl()).toBeNull();
  });

  it("defaults to Multiliquid's swap app when switched on", () => {
    window.ENV = { PUBLIC_MULTILIQUID_ENABLED: '1' };
    expect(multiliquidSwapUrl()).toBe(MULTILIQUID_DEFAULT_SWAP_URL);
  });

  it('treats an empty URL as the default', () => {
    window.ENV = { PUBLIC_MULTILIQUID_ENABLED: '1', PUBLIC_MULTILIQUID_SWAP_URL: '' };
    expect(multiliquidSwapUrl()).toBe(MULTILIQUID_DEFAULT_SWAP_URL);
  });

  it('keeps the URL but reports paused when the flag is "paused"', () => {
    window.ENV = { PUBLIC_MULTILIQUID_ENABLED: 'paused' };
    expect(multiliquidSwapUrl()).toBe(MULTILIQUID_DEFAULT_SWAP_URL);
    expect(multiliquidPaused()).toBe(true);
  });

  it.each(['1', '0', undefined])('is not paused when the flag is %j', (flag) => {
    window.ENV = flag === undefined ? {} : { PUBLIC_MULTILIQUID_ENABLED: flag };
    expect(multiliquidPaused()).toBe(false);
  });

  it('uses the configured URL, query parameters included', () => {
    window.ENV = {
      PUBLIC_MULTILIQUID_ENABLED: '1',
      PUBLIC_MULTILIQUID_SWAP_URL: 'https://staging.swap.multiliquid.xyz/?from=EPIC&to=USDC&ref=corda',
    };
    expect(multiliquidSwapUrl()).toBe('https://staging.swap.multiliquid.xyz/?from=EPIC&to=USDC&ref=corda');
  });

  it('falls back to process.env on the server', () => {
    vi.stubEnv('PUBLIC_MULTILIQUID_ENABLED', '1');
    expect(multiliquidSwapUrl()).toBe(MULTILIQUID_DEFAULT_SWAP_URL);
  });

  it.each(['http://swap.multiliquid.xyz/', 'javascript:alert(1)', 'data:text/html,x', '//evil.test', 'swap.multiliquid.xyz'])('fails closed on %s', (value) => {
    window.ENV = { PUBLIC_MULTILIQUID_ENABLED: '1', PUBLIC_MULTILIQUID_SWAP_URL: value };
    expect(multiliquidSwapUrl()).toBeNull();
  });

  it('is exposed to the browser', () => {
    expect(RUNTIME_ENV_KEYS).toContain('PUBLIC_MULTILIQUID_ENABLED');
    expect(RUNTIME_ENV_KEYS).toContain('PUBLIC_MULTILIQUID_SWAP_URL');
  });
});
