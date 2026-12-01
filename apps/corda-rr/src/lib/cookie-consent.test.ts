import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';

import {
  COOKIEBOT_SCRIPT_SRC,
  cookiebotCbid,
  cookieDeclarationSrc,
  hasConsent,
  loadCookieDeclaration,
  loadCookiebot,
  openCookieSettings,
  useConsent,
} from '@/lib/cookie-consent';

const CBID = '0b6c5a1e-4f2d-4c3a-9e8b-1a2b3c4d5e6f';

describe('cookie consent', () => {
  afterEach(() => {
    delete window.ENV;
    delete window.Cookiebot;
    document.getElementById('Cookiebot')?.remove();
  });

  it('reads the CBID from window.ENV and rejects anything but a UUID', () => {
    window.ENV = { PUBLIC_COOKIEBOT_CBID: CBID };
    expect(cookiebotCbid()).toBe(CBID);
    window.ENV = { PUBLIC_COOKIEBOT_CBID: '"><script>' };
    expect(cookiebotCbid()).toBeUndefined();
  });

  it('loads nothing without a CBID', () => {
    loadCookiebot();
    expect(document.getElementById('Cookiebot')).toBeNull();
  });

  it('loads the script once, in manual blocking mode', () => {
    loadCookiebot(CBID);
    loadCookiebot(CBID);
    const scripts = document.querySelectorAll<HTMLScriptElement>('script#Cookiebot');
    expect(scripts).toHaveLength(1);
    expect(scripts[0].src).toBe(COOKIEBOT_SCRIPT_SRC);
    expect(scripts[0].dataset.cbid).toBe(CBID);
    expect(scripts[0].dataset.blockingmode).toBe('manual');
  });

  it('reads every category as declined until the visitor answers', () => {
    expect(hasConsent('statistics')).toBe(false);
    window.Cookiebot = { consent: { statistics: false, marketing: false } };
    expect(hasConsent('statistics')).toBe(false);
    window.Cookiebot.consent = { statistics: true };
    expect(hasConsent('statistics')).toBe(true);
    expect(hasConsent('marketing')).toBe(false);
  });

  it('updates the hook when the visitor accepts or declines', () => {
    const { result } = renderHook(() => useConsent('statistics'));
    expect(result.current).toBe(false);

    act(() => {
      window.Cookiebot = { consent: { statistics: true } };
      window.dispatchEvent(new Event('CookiebotOnAccept'));
    });
    expect(result.current).toBe(true);

    act(() => {
      window.Cookiebot = { consent: { statistics: false } };
      window.dispatchEvent(new Event('CookiebotOnDecline'));
    });
    expect(result.current).toBe(false);
  });

  it('renders the cookie declaration into its container, and removes it on cleanup', () => {
    const container = document.createElement('div');
    loadCookieDeclaration(container);
    expect(container.childElementCount).toBe(0);

    const cleanup = loadCookieDeclaration(container, CBID);
    const script = container.querySelector<HTMLScriptElement>('script#CookieDeclaration');
    expect(script?.src).toBe(cookieDeclarationSrc(CBID));
    expect(script?.src).toBe(`https://consent.cookiebot.com/${CBID}/cd.js`);
    cleanup();
    expect(container.childElementCount).toBe(0);
  });

  it('reopens the banner from cookie settings', () => {
    const renew = vi.fn();
    window.Cookiebot = { renew };
    openCookieSettings();
    expect(renew).toHaveBeenCalledOnce();
  });
});
