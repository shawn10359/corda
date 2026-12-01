import { describe, expect, it } from 'vitest';
import { deriveKycReviewStatus, isJurisdictionRejection, parseKycReviewStatus, type KycReviewStatus } from '@/lib/kyc-status';

/* The gate shows "submitted" only for what this derives from a Sumsub
   applicant, so each shape maps to exactly one screen. */

const review = (reviewStatus: string, reviewAnswer?: string, reviewRejectType?: string) => ({
  reviewStatus,
  ...(reviewAnswer ? { reviewResult: { reviewAnswer, reviewRejectType } } : {}),
});

describe('deriveKycReviewStatus', () => {
  it('reports no applicant when Sumsub has none', () => {
    expect(deriveKycReviewStatus(null)).toBe<KycReviewStatus>('none');
    expect(deriveKycReviewStatus(undefined)).toBe<KycReviewStatus>('none');
  });

  it('keeps a created applicant in progress', () => {
    expect(deriveKycReviewStatus(review('init'))).toBe<KycReviewStatus>('in_progress');
    expect(deriveKycReviewStatus({})).toBe<KycReviewStatus>('in_progress');
  });

  it('treats every under-review status as pending', () => {
    for (const status of ['pending', 'queued', 'prechecked', 'onHold']) {
      expect(deriveKycReviewStatus(review(status))).toBe<KycReviewStatus>('pending');
    }
  });

  it('reads the answer of a completed review', () => {
    expect(deriveKycReviewStatus(review('completed', 'GREEN'))).toBe<KycReviewStatus>('approved');
    expect(deriveKycReviewStatus(review('completed', 'RED', 'FINAL'))).toBe<KycReviewStatus>('rejected');
  });

  it('asks for a resubmission on a retryable rejection', () => {
    expect(deriveKycReviewStatus(review('completed', 'RED', 'RETRY'))).toBe<KycReviewStatus>('resubmission_required');
    // A reopened applicant is back at init and keeps the RED answer.
    expect(deriveKycReviewStatus(review('init', 'RED', 'RETRY'))).toBe<KycReviewStatus>('resubmission_required');
  });

  it('waits rather than guess when a completed review has no answer', () => {
    expect(deriveKycReviewStatus(review('completed'))).toBe<KycReviewStatus>('pending');
  });

  it('does not claim a submission for a status it does not know', () => {
    expect(deriveKycReviewStatus(review('brand-new'))).toBe<KycReviewStatus>('unknown');
  });
});

describe('isJurisdictionRejection', () => {
  const finalReject = (rejectLabels?: string[]) => ({
    reviewStatus: 'completed',
    reviewResult: { reviewAnswer: 'RED', reviewRejectType: 'FINAL', rejectLabels },
  });
  const answered = (sectionId: string, itemId: string, value: string) => [{ id: 'q', sections: { [sectionId]: { items: { [itemId]: { value } } } } }];

  it('flags a final rejection after the investor picked Other', () => {
    for (const value of ['other', 'Other', 'OTHER', 'jurisdiction_other', 'other-jurisdiction']) {
      expect(
        isJurisdictionRejection({
          review: finalReject(),
          questionnaires: answered('investorJurisdiction', 'applicableJurisdiction', value),
        })
      ).toBe(true);
    }
    // KYB may name the question differently; the section still names it.
    expect(
      isJurisdictionRejection({
        review: finalReject(),
        questionnaires: answered('entityJurisdiction', 'country', 'other'),
      })
    ).toBe(true);
  });

  it('flags a final rejection that Sumsub labels as a wrong region', () => {
    expect(isJurisdictionRejection({ review: finalReject(['WRONG_USER_REGION']) })).toBe(true);
  });

  it('keeps every other final rejection an identity failure', () => {
    for (const labels of [['FORGERY'], ['SANCTIONS'], ['PEP', 'ADVERSE_MEDIA'], []]) {
      expect(
        isJurisdictionRejection({
          review: finalReject(labels),
          questionnaires: answered('investorJurisdiction', 'applicableJurisdiction', 'gbr'),
        })
      ).toBe(false);
    }
    // "Other" on a question that is not about the jurisdiction.
    expect(
      isJurisdictionRejection({
        review: finalReject(['SANCTIONS']),
        questionnaires: answered('sourceOfFunds', 'origin', 'other'),
      })
    ).toBe(false);
    // Nor does a questionnaire id alone make every answer in it a jurisdiction.
    expect(
      isJurisdictionRejection({
        review: finalReject(),
        questionnaires: [{ id: 'jurisdiction', sections: { investor: { items: { type: { value: 'other' } } } } }],
      })
    ).toBe(false);
    expect(
      isJurisdictionRejection({
        review: finalReject(),
        questionnaires: answered('investorJurisdiction', 'applicableJurisdiction', 'mother'),
      })
    ).toBe(false);
  });

  it('is never a jurisdiction rejection unless the rejection is final', () => {
    const questionnaires = answered('investorJurisdiction', 'applicableJurisdiction', 'other');
    for (const review of [
      { reviewStatus: 'init' },
      { reviewStatus: 'pending' },
      { reviewStatus: 'completed', reviewResult: { reviewAnswer: 'GREEN' } },
      {
        reviewStatus: 'completed',
        reviewResult: { reviewAnswer: 'RED', reviewRejectType: 'RETRY', rejectLabels: ['WRONG_USER_REGION'] },
      },
    ]) {
      expect(isJurisdictionRejection({ review, questionnaires })).toBe(false);
    }
    expect(isJurisdictionRejection(null)).toBe(false);
  });
});

describe('parseKycReviewStatus', () => {
  it('accepts the statuses the route answers with', () => {
    expect(parseKycReviewStatus('pending')).toBe('pending');
    expect(parseKycReviewStatus('resubmission_required')).toBe('resubmission_required');
  });

  it('rejects anything else', () => {
    for (const value of ['', 'submitted', 'PENDING', null, undefined, 1, {}]) {
      expect(parseKycReviewStatus(value)).toBeNull();
    }
  });
});
