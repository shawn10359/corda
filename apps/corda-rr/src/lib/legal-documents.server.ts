import baseOfferingMemorandumHtml from '@/content/base-offering-memorandum.html?raw';
import pricingSupplementEpicHtml from '@/content/pricing-supplement-epic.html?raw';
import privacyNoticeHtml from '@/content/privacy-notice.html?raw';
import subscriptionAgreementEpicHtml from '@/content/subscription-agreement-epic.html?raw';
import termsOfServiceHtml from '@/content/terms-of-service.html?raw';
import tokenizedLoanNoteEpicHtml from '@/content/tokenized-loan-note-epic.html?raw';
import ukNoticeHtml from '@/content/uk-notice.html?raw';
import {
  OFFERING_DOCUMENT_URLS,
  PRIVACY_CONTACT_EMAIL,
  PRIVACY_NOTICE_LAST_UPDATED,
  TERMS_CONTACT_EMAIL,
  TERMS_LAST_UPDATED,
  siteUrl,
} from '@/lib/legal-config';
import { LEGAL_DOCUMENTS, type LegalDocument, type LegalDocumentKey } from '@/lib/legal-documents';

const LEGAL_DOCUMENT_HTML: Record<LegalDocumentKey, string> = {
  terms: termsOfServiceHtml,
  privacy: privacyNoticeHtml,
  'uk-notice': ukNoticeHtml,
  'offering-memorandum': baseOfferingMemorandumHtml,
  'pricing-supplement': pricingSupplementEpicHtml,
  'subscription-agreement': subscriptionAgreementEpicHtml,
  'tokenized-loan-note': tokenizedLoanNoteEpicHtml,
};

export interface RenderedLegalDocument extends LegalDocument {
  content: string;
}

/// `{{token}}` values for the Privacy Notice.
function privacyTokens(): Record<string, string> {
  return {
    contactEmail: PRIVACY_CONTACT_EMAIL,
    lastUpdated: PRIVACY_NOTICE_LAST_UPDATED,
    siteUrl: siteUrl(),
  };
}

/// A parenthetical link to an Offering Document, or nothing when no URL is
/// configured. The Terms name each document in prose regardless; the link is
/// the optional part, so an unsupplied URL costs a hyperlink, not a sentence.
function offeringDocumentLink(url: string): string {
  return url ? ` (<a href="${url}">link</a>)` : '';
}

/// `{{token}}` values for the Terms of Service.
function termsTokens(): Record<string, string> {
  return {
    contactEmail: TERMS_CONTACT_EMAIL,
    fiscalAgencyAgreementLink: offeringDocumentLink(OFFERING_DOCUMENT_URLS.fiscalAgencyAgreement),
    lastUpdated: TERMS_LAST_UPDATED,
    offeringMemorandumLink: offeringDocumentLink(OFFERING_DOCUMENT_URLS.offeringMemorandum),
    pricingSupplementLink: offeringDocumentLink(OFFERING_DOCUMENT_URLS.pricingSupplement),
    siteUrl: siteUrl(),
  };
}

/// Substitute every `{{token}}` in `html`. Throws on a token the caller did not
/// supply rather than leaving it in the output — an unresolved placeholder in a
/// published legal document is worse than a failed request. An explicitly empty
/// value is allowed and erases the token: that is how an Offering Document with
/// no URL yet drops its parenthetical. Whether the values that must be real are
/// real is asserted in legal-documents.test.ts, not here.
export function interpolate(html: string, tokens: Record<string, string>): string {
  return html.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => {
    const value = tokens[name];
    if (value === undefined) {
      throw new Error(`legal document placeholder {{${name}}} has no value`);
    }
    return value;
  });
}

/// A legal document with its placeholders resolved, ready to render or serve.
/// Server-side: [siteUrl] reads process.env, so call this from a loader rather
/// than at module scope or in browser code.
export function renderLegalDocument(key: LegalDocumentKey): RenderedLegalDocument {
  const tokens = key === 'privacy' ? privacyTokens() : termsTokens();
  return { ...LEGAL_DOCUMENTS[key], content: interpolate(LEGAL_DOCUMENT_HTML[key], tokens) };
}
