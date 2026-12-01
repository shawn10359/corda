import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// PostHog's stored identity, which survives across visits.
const identity = vi.hoisted(() => ({ distinctId: 'anon', state: 'anonymous' }));
const posthog = vi.hoisted(() => ({
  init: vi.fn(),
  identify: vi.fn((did: string) => {
    identity.distinctId = did;
    identity.state = 'identified';
  }),
  reset: vi.fn(() => {
    identity.distinctId = 'anon';
    identity.state = 'anonymous';
  }),
  get_distinct_id: vi.fn(() => identity.distinctId),
  get_property: vi.fn((name: string) => (name === '$user_state' ? identity.state : undefined)),
  capture: vi.fn(),
  captureException: vi.fn(),
  register_for_session: vi.fn(),
  set_config: vi.fn(),
  setPersonProperties: vi.fn(),
}));
vi.mock('posthog-js', () => ({ default: posthog }));

async function freshAnalytics(key?: string) {
  vi.resetModules();
  window.ENV = key ? { PUBLIC_POSTHOG_KEY: key } : {};
  return import('@/lib/analytics');
}

function answerBanner(statistics: boolean) {
  window.Cookiebot = { consent: { statistics } };
  window.dispatchEvent(new Event(statistics ? 'CookiebotOnAccept' : 'CookiebotOnDecline'));
}

// Each test imports a fresh module, so remove the consent listeners the last one added.
const listeners: [string, EventListenerOrEventListenerObject][] = [];
const addEventListener = window.addEventListener.bind(window);

describe('analytics', () => {
  beforeEach(() => {
    vi.spyOn(window, 'addEventListener').mockImplementation((type, listener, options) => {
      listeners.push([type, listener]);
      addEventListener(type, listener, options);
    });
    vi.clearAllMocks();
    identity.distinctId = 'anon';
    identity.state = 'anonymous';
    delete window.ENV;
    delete window.Cookiebot;
    window.history.replaceState(null, '', '/');
  });

  afterEach(() => {
    for (const [type, listener] of listeners.splice(0)) window.removeEventListener(type, listener);
    vi.restoreAllMocks();
  });

  it('does nothing without a project key, even with consent', async () => {
    const analytics = await freshAnalytics();
    analytics.initAnalytics();
    answerBanner(true);
    analytics.track('investor_signed_in');
    expect(posthog.init).not.toHaveBeenCalled();
    expect(posthog.capture).not.toHaveBeenCalled();
  });

  it('starts nothing and sends nothing before the visitor consents', async () => {
    const analytics = await freshAnalytics('phc_test');
    analytics.initAnalytics();
    analytics.identifyInvestor('did:privy:a');
    analytics.track('investor_signed_in');
    answerBanner(false);
    expect(posthog.init).not.toHaveBeenCalled();
    expect(posthog.identify).not.toHaveBeenCalled();
    expect(posthog.capture).not.toHaveBeenCalled();
  });

  it('starts on consent, through our own origin, and identifies the investor already signed in', async () => {
    const analytics = await freshAnalytics('phc_test');
    analytics.initAnalytics();
    analytics.identifyInvestor('did:privy:a');
    answerBanner(true);
    answerBanner(true);

    expect(posthog.init).toHaveBeenCalledOnce();
    expect(posthog.init).toHaveBeenCalledWith(
      'phc_test',
      expect.objectContaining({
        api_host: '/ingest',
        persistence: 'localStorage',
        person_profiles: 'identified_only',
        autocapture: false,
        disable_session_recording: true,
      })
    );
    expect(posthog.identify).toHaveBeenCalledExactlyOnceWith('did:privy:a');
  });

  it('starts at once when consent was given on an earlier visit', async () => {
    window.Cookiebot = { consent: { statistics: true } };
    const analytics = await freshAnalytics('phc_test');
    analytics.initAnalytics();
    expect(posthog.init).toHaveBeenCalledOnce();
  });

  it("keeps the landing page's UTM parameters for a later consent", async () => {
    window.history.replaceState(null, '', '/?utm_source=x&utm_campaign=y&ref=z');
    const analytics = await freshAnalytics('phc_test');
    analytics.initAnalytics();
    window.history.replaceState(null, '', '/vault');
    answerBanner(true);
    expect(posthog.register_for_session).toHaveBeenCalledWith({ utm_source: 'x', utm_campaign: 'y' });
  });

  it('clears what PostHog stored when consent is withdrawn', async () => {
    const analytics = await freshAnalytics('phc_test');
    analytics.initAnalytics();
    answerBanner(true);
    answerBanner(false);
    expect(posthog.set_config).toHaveBeenCalledWith({ persistence: 'memory' });
  });

  it('identifies an investor once, and resets only after identifying', async () => {
    window.Cookiebot = { consent: { statistics: true } };
    const analytics = await freshAnalytics('phc_test');
    analytics.initAnalytics();
    analytics.resetAnalytics();
    expect(posthog.reset).not.toHaveBeenCalled();

    analytics.identifyInvestor('did:privy:a');
    analytics.identifyInvestor('did:privy:a');
    expect(posthog.identify).toHaveBeenCalledOnce();

    analytics.resetAnalytics();
    expect(posthog.reset).toHaveBeenCalledOnce();
    analytics.identifyInvestor('did:privy:a');
    expect(posthog.identify).toHaveBeenCalledTimes(2);
  });

  it("drops a previous investor's stored identity when the next visitor is signed out", async () => {
    identity.distinctId = 'did:privy:previous';
    identity.state = 'identified';
    const analytics = await freshAnalytics('phc_test');
    analytics.initAnalytics();
    analytics.resetAnalytics();
    expect(posthog.reset).not.toHaveBeenCalled();

    answerBanner(true);
    expect(posthog.reset).toHaveBeenCalledOnce();
  });

  it("drops a previous investor's stored identity before identifying the next one", async () => {
    identity.distinctId = 'did:privy:previous';
    identity.state = 'identified';
    window.Cookiebot = { consent: { statistics: true } };
    const analytics = await freshAnalytics('phc_test');
    analytics.initAnalytics();
    expect(posthog.reset).not.toHaveBeenCalled();

    analytics.identifyInvestor('did:privy:next');
    expect(posthog.reset).toHaveBeenCalledOnce();
    expect(posthog.identify).toHaveBeenCalledExactlyOnceWith('did:privy:next');
  });

  it("keeps a returning investor's stored identity", async () => {
    identity.distinctId = 'did:privy:a';
    identity.state = 'identified';
    window.Cookiebot = { consent: { statistics: true } };
    const analytics = await freshAnalytics('phc_test');
    analytics.initAnalytics();
    analytics.identifyInvestor('did:privy:a');
    expect(posthog.reset).not.toHaveBeenCalled();
    expect(posthog.identify).not.toHaveBeenCalled();
  });

  it('sets person properties alongside the event', async () => {
    window.Cookiebot = { consent: { statistics: true } };
    const analytics = await freshAnalytics('phc_test');
    analytics.initAnalytics();
    analytics.track('kyc_started', { kyc_subject: 'company' }, { kyc_subject: 'company' });
    expect(posthog.capture).toHaveBeenCalledWith('kyc_started', { kyc_subject: 'company' }, { $set: { kyc_subject: 'company' } });
  });

  it('marks R3 staff and test accounts as internal once, without sending the email', async () => {
    window.Cookiebot = { consent: { statistics: true } };
    const analytics = await freshAnalytics('phc_test');
    analytics.initAnalytics();
    analytics.identifyInvestor('did:privy:staff', true);
    analytics.identifyInvestor('did:privy:staff', true);
    expect(posthog.setPersonProperties).toHaveBeenCalledExactlyOnceWith({ $internal_or_test_user: true });
  });

  it('marks an internal investor who signed in before consenting, once they consent', async () => {
    const analytics = await freshAnalytics('phc_test');
    analytics.initAnalytics();
    analytics.identifyInvestor('did:privy:staff', true);
    expect(posthog.setPersonProperties).not.toHaveBeenCalled();
    answerBanner(true);
    expect(posthog.setPersonProperties).toHaveBeenCalledExactlyOnceWith({ $internal_or_test_user: true });
  });

  it('leaves real investors unmarked', async () => {
    window.Cookiebot = { consent: { statistics: true } };
    const analytics = await freshAnalytics('phc_test');
    analytics.initAnalytics();
    analytics.identifyInvestor('did:privy:investor');
    analytics.identifyInvestor('did:privy:investor', false);
    expect(posthog.setPersonProperties).not.toHaveBeenCalled();
  });

  it('recognises internal email domains only', async () => {
    const { isInternalEmail } = await freshAnalytics();
    expect(isInternalEmail('someone@r3.com')).toBe(true);
    expect(isInternalEmail('QA+prod16nov@Corda.xyz')).toBe(true);
    expect(isInternalEmail('someone@devnet.r3.com')).toBe(true);
    expect(isInternalEmail('qa@devnet.corda.xyz')).toBe(true);
    expect(isInternalEmail('someone@notr3.com')).toBe(false);
    expect(isInternalEmail('someone@r3.com.evil.io')).toBe(false);
    expect(isInternalEmail('someone@evilr3.com')).toBe(false);
    expect(isInternalEmail('someone@.r3.com')).toBe(false);
    expect(isInternalEmail('someone@r3.com@evil.io')).toBe(false);
    expect(isInternalEmail('investor@gmail.com')).toBe(false);
    expect(isInternalEmail(undefined)).toBe(false);
  });

  it('captures uncaught errors, with emails scrubbed, once the visitor consents', async () => {
    const analytics = await freshAnalytics('phc_test');
    analytics.initAnalytics();
    analytics.captureError(new Error('before consent'));
    expect(posthog.captureException).not.toHaveBeenCalled();

    answerBanner(true);
    const config = posthog.init.mock.calls[0][1];
    expect(config.capture_exceptions).toMatchObject({
      capture_unhandled_errors: true,
      capture_unhandled_rejections: true,
    });

    const exception = { event: '$exception', properties: { $exception_list: [{ value: 'no a@b.co' }] } };
    expect(config.before_send(exception).properties.$exception_list[0].value).toBe('no [email]');
    const pageview = { event: '$pageview', properties: { note: 'a@b.co' } };
    expect(config.before_send(pageview).properties.note).toBe('a@b.co');

    const error = new Error('boundary');
    analytics.captureError(error);
    expect(posthog.captureException).toHaveBeenCalledExactlyOnceWith(error);
  });
});
