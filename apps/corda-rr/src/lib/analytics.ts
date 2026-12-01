/// Product analytics (PostHog) for the PROT-3969 funnel. Non-essential, so
/// PostHog does not start until the visitor accepts Cookiebot's statistics
/// category: before that nothing is loaded, sent or stored. Withdrawing clears
/// what PostHog stored. Events go through our own `/ingest` route
/// (app/routes/ingest.$.ts), which `connect-src 'self'` already allows.
///
/// The investor is identified by their Privy DID, the same distinct id the
/// curator backend uses for the server-side `kyc_reviewed` event. The landing
/// URL's UTM parameters are held in memory, so they still reach PostHog when the
/// visitor consents on a later page. Unset PUBLIC_POSTHOG_KEY turns every call
/// into a no-op.
///
/// Never send email addresses, wallet addresses or KYC document data here.
///
/// Error tracking rides on the same consent: once PostHog starts, uncaught errors
/// and unhandled rejections become `$exception` events, and `captureError` reports
/// the ones React Router's error boundary catches. Exceptions go through the same
/// email scrub as Sentry, since their messages and stacks are free text.

import posthog, { type CaptureResult } from 'posthog-js';
import { hasConsent, subscribeToConsent } from '@/lib/cookie-consent';
import { runtimeEnv } from '@/lib/runtime-env';
import { scrubEmails } from '@/lib/sentry-scrub';

export const ANALYTICS_PATH = '/ingest';

/// Where the PostHog app lives, for links PostHog builds (the toolbar).
const POSTHOG_UI_HOST = 'https://eu.posthog.com';

export type AnalyticsEvent =
  | 'investor_signed_up'
  | 'investor_signed_in'
  | 'terms_accepted'
  | 'terms_declined'
  | 'kyc_started'
  | 'kyc_start_failed'
  | 'kyc_status_seen'
  | 'pioneers_joined'
  | 'wallet_connected'
  | 'wallet_connect_failed'
  | 'wallet_linked'
  | 'deposit_submitted'
  | 'deposit_confirmed'
  | 'deposit_failed'
  | 'redemption_submitted'
  | 'redemption_failed'
  | 'partner_exit'
  | 'vault_notify_signed_up'
  | 'document_opened';

let listening = false;
let started = false;
/// Who Privy says is here, known before consent so PostHog can follow it on start:
/// a DID when signed in, null when signed out, undefined until Privy is ready.
let signedInDid: string | null | undefined;
/// Whether the signed-in investor is R3 staff or a test account, and the DID already flagged as one.
let signedInInternal = false;
let flaggedDid: string | undefined;
let landingUtm: Record<string, string> = {};

export function initAnalytics(): void {
  if (!runtimeEnv('PUBLIC_POSTHOG_KEY') || listening || typeof window === 'undefined') return;
  listening = true;
  landingUtm = utmParams(window.location.search);
  subscribeToConsent(applyConsent);
  applyConsent();
}

function utmParams(search: string): Record<string, string> {
  return Object.fromEntries([...new URLSearchParams(search)].filter(([name]) => name.startsWith('utm_')));
}

function applyConsent(): void {
  if (hasConsent('statistics')) start();
  else if (started) stop();
}

function start(): void {
  const key = runtimeEnv('PUBLIC_POSTHOG_KEY');
  if (started || !key) return;
  posthog.init(key, {
    api_host: ANALYTICS_PATH,
    ui_host: POSTHOG_UI_HOST,
    persistence: 'localStorage',
    person_profiles: 'identified_only',
    capture_pageview: 'history_change',
    autocapture: false,
    disable_session_recording: true,
    disable_surveys: true,
    advanced_disable_flags: true,
    capture_exceptions: {
      capture_unhandled_errors: true,
      capture_unhandled_rejections: true,
      capture_console_errors: false,
    },
    before_send: scrubExceptions,
  });
  started = true;
  if (Object.keys(landingUtm).length > 0) posthog.register_for_session(landingUtm);
  syncIdentity();
}

function scrubExceptions(event: CaptureResult | null): CaptureResult | null {
  return event?.event === '$exception' ? scrubEmails(event) : event;
}

/// posthog-js cannot stop without storing an opt-out flag of its own, and Cookiebot
/// already records the refusal. So move PostHog's state to memory, which clears
/// what it stored, and reload: the new page never starts it.
function stop(): void {
  posthog.set_config({ persistence: 'memory' });
  window.location.reload();
}

/// Match PostHog's identity to Privy's. PostHog's is stored across visits, so on a
/// shared browser it can still be a previous investor's: reset it before the
/// next visitor's events are recorded against them.
function syncIdentity(): void {
  if (!started || signedInDid === undefined) return;
  const identified = posthog.get_property('$user_state') === 'identified';
  if (signedInDid === null) {
    if (identified) posthog.reset();
    return;
  }
  if (posthog.get_distinct_id() !== signedInDid) {
    if (identified) posthog.reset();
    posthog.identify(signedInDid);
  }
  flagInternal();
}

/// Email domains whose accounts are R3 staff or QA test accounts, never investors.
/// Their subdomains count too, such as `devnet.r3.com` and `devnet.corda.xyz`.
const INTERNAL_EMAIL_DOMAINS = ['r3.com', 'corda.xyz'];

export function isInternalEmail(email: string | null | undefined): boolean {
  const address = email?.trim().toLowerCase();
  const at = address?.lastIndexOf('@') ?? -1;
  if (!address || at < 0) return false;
  const domain = address.slice(at + 1);
  if (domain.split('.').includes('')) return false;
  return INTERNAL_EMAIL_DOMAINS.some((internal) => domain === internal || domain.endsWith(`.${internal}`));
}

/// Marks the person as internal, which the project's "Internal / Test users" cohort
/// matches on, so every report that filters test accounts drops them for good. The
/// flag is only ever set, never cleared, and the email itself is not sent.
function flagInternal(): void {
  if (!signedInInternal || !signedInDid || flaggedDid === signedInDid) return;
  posthog.setPersonProperties({ $internal_or_test_user: true });
  flaggedDid = signedInDid;
}

/// Ties this page's events to the investor, now or when they consent. `internal`
/// marks R3 staff and test accounts so they are filtered out of reports.
export function identifyInvestor(did: string, internal = false): void {
  signedInDid = did;
  signedInInternal = internal;
  syncIdentity();
}

/// When Privy reports nobody signed in, so their events are not recorded
/// against whoever last signed in on this browser.
export function resetAnalytics(): void {
  signedInDid = null;
  signedInInternal = false;
  syncIdentity();
}

/// `personProperties` are set on the investor as well as recorded on the event.
export function track(event: AnalyticsEvent, properties: Record<string, string | number | boolean> = {}, personProperties?: Record<string, string>): void {
  if (!started) return;
  posthog.capture(event, properties, personProperties ? { $set: personProperties } : undefined);
}

/// For errors something caught (an error boundary), which autocapture never sees.
export function captureError(error: unknown): void {
  if (!started) return;
  posthog.captureException(error);
}
