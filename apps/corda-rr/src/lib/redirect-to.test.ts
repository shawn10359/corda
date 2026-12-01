import { describe, expect, it } from 'vitest';
import { addRedirectParamToGatePath, getSafeRedirectPath } from '@/lib/redirect-to';

describe('getSafeRedirectPath', () => {
  it('keeps a same-app path with its query and hash', () => {
    expect(getSafeRedirectPath('/portfolio/transactions?page=2#row')).toBe('/portfolio/transactions?page=2#row');
  });

  it.each([
    ['missing', null],
    ['undefined', undefined],
    ['empty', ''],
    ['absolute URL', 'https://invalid.example/vault'],
    ['protocol-relative URL', '//invalid.example/vault'],
    ['backslash trick', '/\\invalid.example'],
    ['tab trick', '/\t/invalid.example'],
    ['newline trick', '/\n/invalid.example'],
    ['javascript URL', 'javascript:alert(1)'],
    ['relative path', 'vault'],
  ])('falls back for a %s', (_label, value) => {
    expect(getSafeRedirectPath(value, { fallback: '/vault' })).toBe('/vault');
  });

  it('falls back to / when no fallback is given', () => {
    expect(getSafeRedirectPath('//invalid.example')).toBe('/');
  });

  it.each(['/login?redirectTo=/vault', '/Login', '/LOGIN/', '/login//'])("refuses the sender's own page %j, which would loop", (value) => {
    expect(getSafeRedirectPath(value, { fallback: '/vault', sender: '/login' })).toBe('/vault');
  });
});

describe('addRedirectParamToGatePath', () => {
  it('carries the page to return to under the shared query parameter', () => {
    expect(addRedirectParamToGatePath('/login', '/portfolio?type=deposit')).toBe('/login?redirectTo=%2Fportfolio%3Ftype%3Ddeposit');
    expect(addRedirectParamToGatePath('/uk-notice-gate', '/vault?tab=x')).toBe('/uk-notice-gate?redirectTo=%2Fvault%3Ftab%3Dx');
  });
});
