/**
 * The investor's real Sumsub review status, read through our own
 * `/api/kyc/status` route.
 *
 * The gate must never infer "submitted" from a widget event: a jurisdiction
 * workflow submits its routing level partway through onboarding, so
 * `idCheck.onApplicantSubmitted` fires long before a document is uploaded.
 * Widget events are only a reason to re-read this.
 */

export type KycReviewStatus =
  /** No applicant for this DID and level yet. */
  | 'none'
  /** Created; nothing submitted for review. */
  | 'in_progress'
  /** Submitted and under review. */
  | 'pending'
  | 'approved'
  /** RED with a RETRY: Sumsub wants another attempt at a step. */
  | 'resubmission_required'
  /** RED and final. */
  | 'rejected'
  /** Could not be read. The gate treats it as still in progress. */
  | 'unknown';

/** The slice of a Sumsub applicant the status derives from. */
export type SumsubApplicantReview = {
  reviewStatus?: unknown;
  reviewResult?: {
    reviewAnswer?: unknown;
    reviewRejectType?: unknown;
    rejectLabels?: unknown;
  } | null;
};

const ALL: readonly KycReviewStatus[] = ['none', 'in_progress', 'pending', 'approved', 'resubmission_required', 'rejected', 'unknown'];

function text(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/** A RED answer is final only when Sumsub says so; anything else is a retry. */
function redStatus(rejectType: string): KycReviewStatus {
  return rejectType === 'final' ? 'rejected' : 'resubmission_required';
}

export function deriveKycReviewStatus(review: SumsubApplicantReview | null | undefined): KycReviewStatus {
  if (!review) return 'none';
  const status = text(review.reviewStatus);
  const answer = text(review.reviewResult?.reviewAnswer);
  const rejectType = text(review.reviewResult?.reviewRejectType);

  if (status === 'completed') {
    if (answer === 'green') return 'approved';
    if (answer === 'red') return redStatus(rejectType);
    // Completed without an answer: keep waiting rather than claim an outcome.
    return 'pending';
  }
  // Submitted, queued behind checks, or held by a reviewer.
  if (['pending', 'queued', 'prechecked', 'onhold'].includes(status)) {
    return 'pending';
  }
  if (status === 'init' || status === '') {
    // A reopened applicant keeps its RED answer while it waits for the retry.
    return answer === 'red' ? redStatus(rejectType) : 'in_progress';
  }
  return 'unknown';
}

/** The slice of a Sumsub applicant the questionnaire answers are read from. */
export type SumsubApplicantAnswers = { questionnaires?: unknown };

export type QuestionnaireItem = { path: string; values: string[] };

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** Every questionnaire answer on the applicant, as
 *  `questionnaire.section.item` with its value(s). */
export function questionnaireItems(applicant: SumsubApplicantAnswers | null | undefined): QuestionnaireItem[] {
  const questionnaires = Array.isArray(applicant?.questionnaires) ? applicant.questionnaires : [];
  return questionnaires.flatMap((questionnaire) => {
    const { id, sections } = record(questionnaire);
    return Object.entries(record(sections)).flatMap(([sectionId, section]) =>
      Object.entries(record(record(section).items)).map(([itemId, item]) => {
        const { value, values } = record(item);
        return {
          path: `${typeof id === 'string' ? id : '?'}.${sectionId}.${itemId}`,
          values: [value, ...(Array.isArray(values) ? values : [])].map(text).filter(Boolean),
        };
      })
    );
  });
}

/** Sumsub's label for "applicants from certain regions/countries are not
 *  allowed to be registered". */
const WRONG_USER_REGION = 'wrong_user_region';

/**
 * True when the investor picked "Other" as their jurisdiction. A dropdown
 * stores the option's id, not its label, so any id with "other" as a word
 * counts (`other`, `jurisdiction_other`). Any item whose section or item id
 * names a jurisdiction counts, which covers the KYC and KYB questionnaires.
 */
export function pickedOtherJurisdiction(applicant: SumsubApplicantAnswers | null | undefined): boolean {
  return questionnaireItems(applicant).some(
    ({ path, values }) => /jurisdiction/i.test(path.slice(path.indexOf('.') + 1)) && values.some((value) => /(^|[^a-z])other([^a-z]|$)/.test(value))
  );
}

/**
 * True when a final rejection is because we do not serve the investor's
 * jurisdiction yet, not a failed identity check (PROT-4141). Sumsub ends the
 * "Other" route, after the marketing opt-in step, with a final rejection.
 *
 * Either the investor's own answer or Sumsub's region label is enough, so it
 * does not depend on which label the workflow's reject step was given.
 */
export function isJurisdictionRejection(applicant: ({ review?: SumsubApplicantReview | null } & SumsubApplicantAnswers) | null | undefined): boolean {
  if (deriveKycReviewStatus(applicant?.review) !== 'rejected') return false;
  const labels = applicant?.review?.reviewResult?.rejectLabels;
  return (Array.isArray(labels) && labels.map(text).includes(WRONG_USER_REGION)) || pickedOtherJurisdiction(applicant);
}

export function parseKycReviewStatus(value: unknown): KycReviewStatus | null {
  return ALL.includes(value as KycReviewStatus) ? (value as KycReviewStatus) : null;
}

export type KycReview = {
  status: KycReviewStatus;
  /** A final rejection because we do not serve the investor's jurisdiction
   *  yet, rather than a failed identity check. */
  jurisdictionRejected: boolean;
};

/** A route that answers anything but a known status resolves to `unknown`:
 *  the flow must stay in progress rather than claim a submission. */
export async function fetchKycReviewStatus(subject: string, accessToken: string): Promise<KycReview> {
  const res = await fetch(`/api/kyc/status?subject=${subject}`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
  const data = (await res.json().catch(() => null)) as {
    status?: unknown;
    jurisdictionRejected?: unknown;
  } | null;
  if (!res.ok) return { status: 'unknown', jurisdictionRejected: false };
  const status = parseKycReviewStatus(data?.status) ?? 'unknown';
  return {
    status,
    jurisdictionRejected: status === 'rejected' && data?.jurisdictionRejected === true,
  };
}
