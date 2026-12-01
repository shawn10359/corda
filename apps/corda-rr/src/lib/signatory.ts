/**
 * Who signs the Subscription Agreement at deposit: the verified name an
 * individual must type, or the company name a business signs for and the
 * verified name of the person signing for it. Read through our own
 * `/api/kyc/signatory` route; browser-safe.
 */

import { parseKycSubjectType, type KycSubjectType } from '@/lib/kyc';
import { deriveKycReviewStatus, parseKycReviewStatus, type KycReviewStatus, type SumsubApplicantReview } from '@/lib/kyc-status';

export type SignatorySource = 'info' | 'idDocs' | 'companyInfo' | null;

export type SignatoryResponse = {
  subject: KycSubjectType;
  status: KycReviewStatus;
  name: string | null;
  acceptedNames: string[];
  source: SignatorySource;
  verified: boolean;
  signatoryName: string | null;
};

export type Signatory = {
  subject: KycSubjectType | null;
  name: string | null;
  acceptedNames: readonly string[];
  verified: boolean;
  /** A business only: the verified name of the person who signs for it. */
  signatoryName: string | null;
};

/** What a business adds to its signature, sent beside the typed name. */
export type EntitySignature = {
  investorName: string;
  signatoryTitle: string;
  authorityConfirmed: boolean;
};

export const TYPED_NAME_MAX_CHARS = 256;
export const SIGNATORY_TIMEOUT_MS = 10_000;

const SOURCES: readonly SignatorySource[] = ['info', 'idDocs', 'companyInfo', null];

export function freeTextSignatory(subject: KycSubjectType | null): Signatory {
  return { subject, name: null, acceptedNames: [], verified: false, signatoryName: null };
}

export function typedNameInBounds(typed: string): boolean {
  return typed.trim() !== '' && typed.length <= TYPED_NAME_MAX_CHARS;
}

type NameParts = {
  firstName?: unknown;
  middleName?: unknown;
  lastName?: unknown;
  firstNameEn?: unknown;
  middleNameEn?: unknown;
  lastNameEn?: unknown;
};

function part(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function variantsOf(parts: NameParts): string[] {
  const out: string[] = [];
  const add = (first: string, middle: string, last: string) => {
    if (!first || !last) return;
    out.push([first, middle, last].filter(Boolean).join(' '));
    if (middle) out.push(`${first} ${last}`);
  };
  add(part(parts.firstName), part(parts.middleName), part(parts.lastName));
  add(part(parts.firstNameEn), part(parts.middleNameEn), part(parts.lastNameEn));
  return out;
}

function dedupe(names: readonly string[]): string[] {
  const seen = new Set<string>();
  return names.filter((name) => {
    const key = name.toLowerCase().replace(/\s+/g, ' ').trim();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : null;
}

/** Beneficiary roles Sumsub lists a company's signer under. */
const SIGNER_ROLES: readonly unknown[] = ['representative', 'authorizedSignatory'];

/** Sumsub ids of the applicants who may sign for the company, for the route to look up. */
export function signerApplicantIds(applicant: unknown): string[] {
  const companyInfo = record(record(record(applicant)?.info)?.companyInfo);
  const beneficiaries = Array.isArray(companyInfo?.beneficiaries) ? companyInfo.beneficiaries : [];
  const ids = beneficiaries.flatMap((beneficiary) => {
    const entry = record(beneficiary);
    const types = Array.isArray(entry?.types) ? entry.types : [];
    return typeof entry?.applicantId === 'string' && types.some((t) => SIGNER_ROLES.includes(t)) ? [entry.applicantId] : [];
  });
  return [...new Set(ids)];
}

/** The signers' one verified name; none when Sumsub has none, or more than one person. */
function verifiedSignerName(signers: readonly unknown[]): string | null {
  const names = dedupe(
    signers.map((signer) => signatoryFromApplicant('individual', signer)).flatMap((signer) => (signer.verified && signer.name ? [signer.name] : []))
  );
  return names.length === 1 ? names[0] : null;
}

export function signatoryFromApplicant(subject: KycSubjectType, applicant: unknown, signers: readonly unknown[] = []): SignatoryResponse {
  const root = record(applicant);
  const status = deriveKycReviewStatus((root?.review as SumsubApplicantReview | null | undefined) ?? null);
  const info = record(root?.info);
  const approved = status === 'approved';

  if (subject === 'company') {
    const companyName = part(record(info?.companyInfo)?.companyName);
    const name = approved && companyName ? companyName : null;
    return {
      subject,
      status,
      name,
      acceptedNames: [],
      source: name ? 'companyInfo' : null,
      verified: false,
      signatoryName: approved ? verifiedSignerName(signers) : null,
    };
  }

  const fromInfo = approved && info ? variantsOf(info as NameParts) : [];
  const idDocs = Array.isArray(info?.idDocs) ? (info.idDocs as unknown[]) : [];
  const fromIdDocs = approved
    ? idDocs.flatMap((doc) => {
        const parts = record(doc);
        return parts ? variantsOf(parts as NameParts) : [];
      })
    : [];
  const acceptedNames = dedupe([...fromInfo, ...fromIdDocs]);
  const source: SignatorySource = fromInfo.length ? 'info' : fromIdDocs.length ? 'idDocs' : null;
  return {
    subject,
    status,
    name: acceptedNames[0] ?? null,
    acceptedNames,
    source,
    verified: acceptedNames.length > 0,
    signatoryName: null,
  };
}

export function parseSignatoryResponse(body: unknown): SignatoryResponse | null {
  const b = record(body);
  if (!b) return null;
  const subject = parseKycSubjectType(b.subject);
  const status = parseKycReviewStatus(b.status);
  const { name, acceptedNames, source, verified, signatoryName } = b;
  if (
    !subject ||
    !status ||
    (name !== null && typeof name !== 'string') ||
    (signatoryName !== null && typeof signatoryName !== 'string') ||
    !Array.isArray(acceptedNames) ||
    !acceptedNames.every((n) => typeof n === 'string') ||
    !SOURCES.includes(source as SignatorySource) ||
    typeof verified !== 'boolean'
  ) {
    return null;
  }
  return {
    subject,
    status,
    name: name as string | null,
    acceptedNames: acceptedNames as string[],
    source: source as SignatorySource,
    verified,
    signatoryName: signatoryName as string | null,
  };
}

async function attempt(subject: KycSubjectType, token: string): Promise<{ status: number; body: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SIGNATORY_TIMEOUT_MS);
  try {
    const res = await fetch(`/api/kyc/signatory?subject=${subject}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    return { status: res.status, body: await res.json().catch(() => null) };
  } finally {
    clearTimeout(timer);
  }
}

/** Never throws. No token, a 401 after one retry with a fresh token, any other non-2xx, a network
 *  error, a timeout or a malformed body is "no name available": `freeTextSignatory(subject)`. */
export async function fetchSignatory(subject: KycSubjectType, getAccessToken: () => Promise<string | null>): Promise<Signatory> {
  const fallback = freeTextSignatory(subject);
  try {
    let token = await getAccessToken();
    if (!token) return fallback;
    let res = await attempt(subject, token);
    if (res.status === 401) {
      token = await getAccessToken();
      if (!token) return fallback;
      res = await attempt(subject, token);
    }
    if (res.status < 200 || res.status >= 300) return fallback;
    const parsed = parseSignatoryResponse(res.body);
    if (!parsed) return fallback;
    const { name, acceptedNames, verified, signatoryName } = parsed;
    return { subject: parsed.subject, name, acceptedNames, verified, signatoryName };
  } catch {
    return fallback;
  }
}
