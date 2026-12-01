import { afterEach, describe, expect, it, vi } from 'vitest';
import { LOOPSCALE_DEFAULT_URL, loopscaleVaultUrl } from '@/lib/loopscale';
import { RUNTIME_ENV_KEYS } from '@/lib/runtime-env';

const VAULT_URL = 'https://app.loopscale.com/vault/epic';

afterEach(() => {
  delete window.ENV;
  vi.unstubAllEnvs();
});

describe('loopscaleVaultUrl', () => {
  it('is off when the flag is unset', () => {
    expect(loopscaleVaultUrl()).toBeNull();
    window.ENV = { PUBLIC_LOOPSCALE_VAULT_URL: VAULT_URL };
    expect(loopscaleVaultUrl()).toBeNull();
  });

  it.each(['0', 'true', 'yes', ''])('is off when the flag is %j', (flag) => {
    window.ENV = { PUBLIC_LOOPSCALE_ENABLED: flag, PUBLIC_LOOPSCALE_VAULT_URL: VAULT_URL };
    expect(loopscaleVaultUrl()).toBeNull();
  });

  it('defaults to the EPIC vault page', () => {
    window.ENV = { PUBLIC_LOOPSCALE_ENABLED: '1' };
    expect(loopscaleVaultUrl()).toBe(LOOPSCALE_DEFAULT_URL);
    window.ENV = { PUBLIC_LOOPSCALE_ENABLED: '1', PUBLIC_LOOPSCALE_VAULT_URL: '' };
    expect(loopscaleVaultUrl()).toBe(LOOPSCALE_DEFAULT_URL);
  });

  it('uses the configured vault page', () => {
    window.ENV = { PUBLIC_LOOPSCALE_ENABLED: '1', PUBLIC_LOOPSCALE_VAULT_URL: VAULT_URL };
    expect(loopscaleVaultUrl()).toBe(VAULT_URL);
  });

  it('falls back to process.env on the server', () => {
    vi.stubEnv('PUBLIC_LOOPSCALE_ENABLED', '1');
    vi.stubEnv('PUBLIC_LOOPSCALE_VAULT_URL', VAULT_URL);
    expect(loopscaleVaultUrl()).toBe(VAULT_URL);
  });

  it.each(['http://app.loopscale.com/vault/epic', 'javascript:alert(1)', 'data:text/html,x', '//evil.test', 'app.loopscale.com'])(
    'fails closed on %s',
    (value) => {
      window.ENV = { PUBLIC_LOOPSCALE_ENABLED: '1', PUBLIC_LOOPSCALE_VAULT_URL: value };
      expect(loopscaleVaultUrl()).toBeNull();
    }
  );

  it('is exposed to the browser', () => {
    expect(RUNTIME_ENV_KEYS).toContain('PUBLIC_LOOPSCALE_ENABLED');
    expect(RUNTIME_ENV_KEYS).toContain('PUBLIC_LOOPSCALE_VAULT_URL');
  });
});
