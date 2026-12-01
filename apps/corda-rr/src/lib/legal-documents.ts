/// Names and routes of the legal documents, safe to import from browser code.
/// The document text lives in legal-documents.server.ts, so it never ships in
/// the client bundle where crawlers can read it.

export type DepositLegalDocumentKey =
  | "offering-memorandum"
  | "pricing-supplement"
  | "subscription-agreement"
  | "tokenized-loan-note";

export type LegalDocumentKey = "terms" | "privacy" | "uk-notice" | DepositLegalDocumentKey;

export interface LegalDocument {
  filename: string;
  title: string;
  /** Issuing entity shown above the title. */
  issuer: string;
  /** Route the document is served from. */
  href: string;
  /** Route to download the document. */
  downloadHref: string;
  /** Shown only to approved investors, or it could read as a public offering. */
  gated?: true;
}

/** Robots directive for the gated documents. */
export const NOT_INDEXED = "noindex, nofollow";

export const LEGAL_DOCUMENTS: Record<LegalDocumentKey, LegalDocument> = {
  terms: {
    filename: "r3-spc-terms-of-service.html",
    href: "/terms-of-service",
    title: "Terms of Service",
    issuer: "R3 SPC",
    downloadHref: "/legal/terms/download",
  },
  privacy: {
    filename: "r3-spc-privacy-notice.html",
    href: "/privacy-policy",
    title: "Privacy Notice",
    issuer: "R3 SPC SEZC",
    downloadHref: "/legal/privacy/download",
  },
  "uk-notice": {
    filename: "r3-spc-uk-notice.html",
    href: "/uk-notice",
    title: "UK Notice",
    issuer: "R3 SPC",
    downloadHref: "/legal/uk-notice/download",
  },
  "offering-memorandum": {
    filename: "corda-spc-base-offering-memorandum.html",
    href: "/offering-memorandum",
    // The documents name themselves: this one is the "Base Offering Memorandum",
    // and the supplement is read with it. Shown verbatim wherever either is linked,
    // so an investor ticking a box sees the name printed on the document itself.
    title: "Offering Memorandum",
    issuer: "Corda SPC",
    downloadHref: "/legal/offering-memorandum/download",
    gated: true,
  },
  "pricing-supplement": {
    filename: "corda-spc-pricing-supplement-epic.html",
    href: "/pricing-supplement",
    title: "Pricing Supplement",
    // Issued by the SPC acting for SP 1, not by the Foundation.
    issuer: "Corda SPC",
    downloadHref: "/legal/pricing-supplement/download",
    gated: true,
  },
  "subscription-agreement": {
    filename: "corda-spc-subscription-agreement-epic.html",
    href: "/subscription-agreement",
    title: "Subscription Agreement",
    issuer: "Corda SPC",
    downloadHref: "/legal/subscription-agreement/download",
    gated: true,
  },
  "tokenized-loan-note": {
    filename: "corda-spc-tokenized-loan-note-epic.html",
    href: "/tokenized-loan-note",
    title: "Tokenized Loan Note",
    issuer: "Corda SPC",
    downloadHref: "/legal/tokenized-loan-note/download",
    gated: true,
  },
};

/// Must mirror the current `DOCUMENT_SETS` entry in investor-backend
/// (src/routes/transactions.rs); the backend rejects a deposit that names any
/// other set.
export const REQUIRED_DOCUMENTS: readonly DepositLegalDocumentKey[] = [
  "offering-memorandum",
  "pricing-supplement",
  "subscription-agreement",
  "tokenized-loan-note",
];

/// Must equal `SUBSCRIPTION_WORDING_VERSION` in investor-backend (src/routes/transactions.rs).
export const SUBSCRIPTION_WORDING_VERSION = "2026-11-13";
export const SUBSCRIPTION_SIGNING_SENTENCE =
  "Type your full legal name to sign the Subscription Agreement for this deposit.";

/// The block a legal entity signs with: a natural person signs on its behalf (PROT-4121).
export const ENTITY_INVESTOR_NAME_SENTENCE = "Type the investor's full legal name.";
export const ENTITY_SIGNING_SENTENCE =
  "Type your full legal name to sign the Subscription Agreement for this deposit on behalf of the investor.";
export const ENTITY_TITLE_SENTENCE = "Type your title.";
export const ENTITY_TITLE_HINT = "For example, Director or Authorized Signatory.";
export const ENTITY_AUTHORITY_CONFIRMATION =
  "I confirm I'm authorized to sign on behalf of, and bind, the investor named above.";

/// The redemption click-through: no signature is taken at redemption, only this acceptance.
/// Must equal `REDEMPTION_WORDING_VERSION` in investor-backend (src/routes/transactions.rs);
/// bump both whenever the text changes.
export const REDEMPTION_WORDING_VERSION = "2026-11-12";
export const REDEMPTION_ACCEPTANCE_TEXT =
  "I accept that the redemption amount, worked out under the Offering Documents, net of fees and paid in USDC to my approved wallet, is payment in full satisfaction of the tokens I surrender. Once redeemed, the tokens are burned, and I have no further claim against R3 SPC in respect of them. I accept the redemption settlement will follow the timing set out in the Offering Documents.";
