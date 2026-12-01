import { afterEach, describe, expect, it, vi } from 'vitest';
import * as Sentry from '@sentry/react-router';
import { signOutAndLeave } from '@/lib/sign-out';

vi.mock('@sentry/react-router', () => ({ captureException: vi.fn() }));

const DEFAULT_HOME = 'https://corda.xyz';

afterEach(() => {
  // Restore first: the blocked-storage test replaces the localStorage getter.
  vi.restoreAllMocks();
  window.localStorage.clear();
  delete window.ENV;
  vi.mocked(Sentry.captureException).mockClear();
});

describe('signOutAndLeave', () => {
  it('ends the Privy session, then leaves for Corda home', async () => {
    const order: string[] = [];
    const signOut = vi.fn(async () => {
      order.push('signOut');
    });
    const leave = vi.fn(() => order.push('leave'));

    await signOutAndLeave({ signOut, leave });

    expect(order).toEqual(['signOut', 'leave']);
    expect(leave).toHaveBeenCalledWith(DEFAULT_HOME);
  });

  it('clears per-investor browser state but keeps the theme preference', async () => {
    window.localStorage.setItem('corda-theme', 'light');
    window.localStorage.setItem('corda_wallet_last', 'Phantom');
    window.localStorage.setItem('corda_agreements', '{"termsAcceptedAt":1}');
    window.localStorage.setItem('corda-kyc-mock:did:vault', '1');
    window.localStorage.setItem('corda:settled-by-vanish:wallet', '{}');

    await signOutAndLeave({ leave: vi.fn() });

    expect(window.localStorage.getItem('corda_wallet_last')).toBeNull();
    expect(window.localStorage.getItem('corda_agreements')).toBeNull();
    expect(window.localStorage.getItem('corda-kyc-mock:did:vault')).toBeNull();
    expect(window.localStorage.getItem('corda:settled-by-vanish:wallet')).toBeNull();
    expect(window.localStorage.getItem('corda-theme')).toBe('light');
  });

  it('still clears storage and leaves when the Privy sign-out throws', async () => {
    window.localStorage.setItem('corda_wallet_last', 'Phantom');
    const error = new Error('privy down');
    const leave = vi.fn();

    await signOutAndLeave({ signOut: vi.fn().mockRejectedValue(error), leave });

    expect(Sentry.captureException).toHaveBeenCalledWith(error);
    expect(window.localStorage.getItem('corda_wallet_last')).toBeNull();
    expect(leave).toHaveBeenCalledWith(DEFAULT_HOME);
  });

  it('still leaves when browser storage is blocked', async () => {
    vi.spyOn(window, 'localStorage', 'get').mockImplementation(() => {
      throw new DOMException('blocked', 'SecurityError');
    });
    const leave = vi.fn();

    await signOutAndLeave({ leave });

    expect(leave).toHaveBeenCalledWith(DEFAULT_HOME);
  });

  // The regression: SITE_URL is the app's own host in every deployed
  // environment, and leaving for it put the investor back on the terms.
  it('leaves the app even where SITE_URL names it', async () => {
    window.ENV = { SITE_URL: 'https://app.corda.xyz' };
    const leave = vi.fn();

    await signOutAndLeave({ leave });

    expect(leave).toHaveBeenCalledWith(DEFAULT_HOME);
  });

  it('leaves for a given destination instead', async () => {
    const leave = vi.fn();

    await signOutAndLeave({ to: '/login', leave });

    expect(leave).toHaveBeenCalledWith('/login');
  });
});
