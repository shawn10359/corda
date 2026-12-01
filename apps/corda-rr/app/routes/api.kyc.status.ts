import type { Route } from './+types/api.kyc.status';
import { deriveVaultPda } from '@/lib/chain/pdas';
import { apiError } from '~/lib/api-error.server';
import { PrivySessionError, requirePrivyDid } from '@/lib/privy-session.server';
import { parseKycSubjectType, sumsubExternalUserId } from '@/lib/kyc';
import { deriveKycReviewStatus, isJurisdictionRejection, questionnaireItems, type SumsubApplicantAnswers, type SumsubApplicantReview } from '@/lib/kyc-status';
import { SumsubUnconfiguredError, fetchApplicantByExternalUserId } from '@/lib/sumsub.server';

/**
 * The authenticated investor's real Sumsub review status.
 *
 * The gate needs a source of truth for "submitted" that is not the WebSDK's own
 * events: a jurisdiction workflow submits its routing level partway through
 * onboarding, which looks identical to the investor submitting their documents
 * (PROT-3908/PROT-3909).
 *
 * Same identity rules as the token route: the DID comes from the caller's
 * verified Privy access token, never the request, and the vault is derived
 * server-side, so the applicant looked up is always the caller's own.
 */
export async function loader({ request }: Route.LoaderArgs) {
  let did: string;
  try {
    did = await requirePrivyDid(request);
  } catch (error) {
    if (error instanceof PrivySessionError) {
      console.warn(`[kyc-status] ${error.code}: ${error.message}`);
      return Response.json({ error: error.code }, { status: error.status });
    }
    throw error;
  }

  const subject = parseKycSubjectType(new URL(request.url).searchParams.get('subject')?.trim());
  if (!subject) {
    return Response.json({ error: 'invalid_subject' }, { status: 400 });
  }

  const userId = sumsubExternalUserId(did, deriveVaultPda().toBase58(), subject);

  try {
    const { status, body } = await fetchApplicantByExternalUserId(userId);
    if (status !== 200 && status !== 404) {
      return apiError('sumsub_status_failed', 502, `GET /api/kyc/status: sumsub returned ${status}`);
    }
    // 404: the level has been chosen but the applicant does not exist yet.
    const applicant = status === 200 ? (body as ({ review?: SumsubApplicantReview } & SumsubApplicantAnswers) | null) : null;
    const reviewStatus = deriveKycReviewStatus(applicant?.review);
    const jurisdictionRejected = isJurisdictionRejection(applicant);
    if (reviewStatus === 'rejected') {
      // The jurisdiction answer is matched loosely (PROT-4141); this shows the
      // real labels and questionnaire keys if a jurisdiction rejection is ever
      // missed. Only jurisdiction answers are logged, no other personal ones.
      const items = questionnaireItems(applicant).map(({ path, values }) => (/jurisdiction/i.test(path) ? `${path}=${values.join('|')}` : path));
      console.info(
        `[kyc-status] final rejection: jurisdiction=${jurisdictionRejected} ` +
          `rejectLabels=${JSON.stringify(applicant?.review?.reviewResult?.rejectLabels ?? [])} ` +
          `questionnaire=${JSON.stringify(items)}`
      );
    }
    return Response.json({ status: reviewStatus, jurisdictionRejected }, { headers: { 'cache-control': 'no-store' } });
  } catch (e) {
    if (e instanceof SumsubUnconfiguredError) {
      return Response.json({ error: 'sumsub_unconfigured' }, { status: 503 });
    }
    return apiError('sumsub_unreachable', 502, 'GET /api/kyc/status', e);
  }
}
