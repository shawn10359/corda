/// Cookie consent via Cookiebot (Usercentrics). Cookiebot runs in manual
/// blocking mode: it shows the banner and records the choice, and our own code
/// asks `hasConsent` before starting optional tracking such as analytics.
/// Necessary cookies (session, terms acceptance, Privy, Sumsub) are stored
/// whatever the visitor chooses. Unset PUBLIC_COOKIEBOT_CBID loads nothing and every optional category reads
/// as declined.

import { useSyncExternalStore } from 'react';
import { runtimeEnv } from '@/lib/runtime-env';

export const COOKIEBOT_SCRIPT_SRC = 'https://consent.cookiebot.com/uc.js';

/// Hosts the banner talks to once loaded; security-headers.ts lists them only
/// when a CBID is configured.
export const COOKIEBOT_CONNECT_SOURCES = ['https://consent.cookiebot.com', 'https://consentcdn.cookiebot.com'];
export const COOKIEBOT_FRAME_SOURCES = ['https://consentcdn.cookiebot.com'];
export const COOKIEBOT_IMG_SOURCES = ['https://consent.cookiebot.com', 'https://imgsct.cookiebot.com'];

/// Necessary cookies (session, Privy auth) need no consent, so they are not a category here.
export type ConsentCategory = 'preferences' | 'statistics' | 'marketing';

const CONSENT_EVENTS = ['CookiebotOnConsentReady', 'CookiebotOnAccept', 'CookiebotOnDecline'] as const;

const CBID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

declare global {
  interface Window {
    Cookiebot?: {
      consent?: Partial<Record<ConsentCategory | 'necessary', boolean>>;
      hasResponse?: boolean;
      renew?: () => void;
    };
  }
}

/// The Cookiebot domain group ID, or undefined when unset or not a UUID.
export function cookiebotCbid(): string | undefined {
  const cbid = runtimeEnv('PUBLIC_COOKIEBOT_CBID');
  return cbid && CBID_PATTERN.test(cbid) ? cbid : undefined;
}

/// Append the Cookiebot script. Call after hydration: the banner adds nodes to
/// <body>, which would otherwise break hydrating the document. The bundle that
/// creates the tag is nonced, so `strict-dynamic` lets it run.
export function loadCookiebot(cbid = cookiebotCbid()): void {
  if (!cbid || typeof document === 'undefined') return;
  if (document.getElementById('Cookiebot')) return;
  const script = document.createElement('script');
  script.id = 'Cookiebot';
  script.src = COOKIEBOT_SCRIPT_SRC;
  script.async = true;
  script.dataset.cbid = cbid;
  script.dataset.blockingmode = 'manual';
  document.head.appendChild(script);
}

/// The cookie declaration Cookiebot's scanner keeps current, for the domain group `cbid`.
export function cookieDeclarationSrc(cbid: string): string {
  return `https://consent.cookiebot.com/${cbid}/cd.js`;
}

/// Render the cookie declaration into `container`. cd.js draws the table next to
/// its own script tag, found by the id Cookiebot requires. Returns a cleanup.
export function loadCookieDeclaration(container: HTMLElement, cbid = cookiebotCbid()): () => void {
  if (!cbid) return () => {};
  const script = document.createElement('script');
  script.id = 'CookieDeclaration';
  script.src = cookieDeclarationSrc(cbid);
  script.async = true;
  container.appendChild(script);
  return () => container.replaceChildren();
}

/// Whether the visitor has opted into a category. False before they answer.
export function hasConsent(category: ConsentCategory): boolean {
  if (typeof window === 'undefined') return false;
  return window.Cookiebot?.consent?.[category] === true;
}

/// Calls `onChange` whenever the visitor answers or changes their choice.
export function subscribeToConsent(onChange: () => void): () => void {
  for (const event of CONSENT_EVENTS) window.addEventListener(event, onChange);
  return () => {
    for (const event of CONSENT_EVENTS) window.removeEventListener(event, onChange);
  };
}

/// Reopens the banner so the visitor can change their choice.
export function openCookieSettings(): void {
  window.Cookiebot?.renew?.();
}

export function useConsent(category: ConsentCategory): boolean {
  return useSyncExternalStore(
    subscribeToConsent,
    () => hasConsent(category),
    () => false
  );
}
