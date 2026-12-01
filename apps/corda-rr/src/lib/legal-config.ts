/* ══════════════════════════════════════════════════════════════
   LEGAL DOCUMENT CONFIG
   ------------------------------------------------------------
   The values interpolated into the legal documents in src/content.
   They live here, not inline in the HTML, so a published notice can
   never ship an unfilled `[insert …]` placeholder and so the same
   values reach both the rendered page and the downloaded copy.
   ══════════════════════════════════════════════════════════════ */

import { runtimeEnv } from '@/lib/runtime-env';

/// Corda's public website. [siteHomeUrl] always leaves for it, and the Privacy
/// Notice names it when SITE_URL is unset — local dev, CI, and any environment
/// whose chart renders no ingress host.
const CORDA_HOME_URL = 'https://corda.xyz';

/// Where the Privacy Notice sends privacy enquiries and data-rights requests.
export const PRIVACY_CONTACT_EMAIL = 'privacy@r3.com';

/// Where the Terms of Service send questions about the Terms or the Services.
export const TERMS_CONTACT_EMAIL = 'legal@r3.com';

/// Where investors go for help — the maintenance page and the terms-declined
/// screen's "contact us here".
export const SUPPORT_CONTACT_EMAIL = 'support@corda.xyz';

/// Where investors go for help — for onboarding
/// screen's "contact us here".
export const ONBOARDING_SUPPORT_CONTACT_EMAIL = 'onboarding@corda.xyz';

/// The date the Privacy Notice text last changed — a claim about the document,
/// not about the build. Deliberately NOT derived from the build clock or git
/// mtime: either would bump this on deploys and reformats that changed no terms.
/// Bump it by hand when the notice text changes; PRIVACY_NOTICE_CONTENT_HASH in
/// legal-documents.test.ts fails the build until someone has considered it.
export const PRIVACY_NOTICE_LAST_UPDATED = 'Oct 21, 2026';

/// The date the Terms of Service text last changed. Same rule as
/// [PRIVACY_NOTICE_LAST_UPDATED]: a claim about the document, bumped by hand,
/// guarded by TERMS_CONTENT_HASH in legal-documents.test.ts.
export const TERMS_LAST_UPDATED = 'Nov 11, 2026';

/// Where the Offering Documents referenced by the Terms are published. Empty
/// until legal supplies them: an unset URL renders the document's name with no
/// parenthetical rather than a dead "[link]", so the sentence reads correctly
/// either way and filling one in is a one-line change here.
export const OFFERING_DOCUMENT_URLS = {
  fiscalAgencyAgreement: '',
  offeringMemorandum: '',
  pricingSupplement: '',
} as const;

/// The public website URL the legal documents name. Resolved at request time
/// from SITE_URL, which the chart derives from the environment's ingress host
/// (see helm/corda-rr/templates/deployment.yaml), so no per-environment URL is
/// typed into the document itself. The legal routes render on the server; the
/// value also reaches the browser through window.ENV.
export function siteUrl(): string {
  return runtimeEnv('SITE_URL') ?? CORDA_HOME_URL;
}

/// Where the terms-declined screen's "Back to Corda.xyz" leaves for.
/// Deliberately not [siteUrl]: every deployed environment points SITE_URL at
/// the app's own host, so leaving for it reloads the app and lands the investor
/// back on the terms they just declined.
export function siteHomeUrl(): string {
  return CORDA_HOME_URL;
}
