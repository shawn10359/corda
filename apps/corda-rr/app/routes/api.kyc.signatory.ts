import type { Route } from './+types/api.kyc.signatory';
import { deriveVaultPda } from '@/lib/chain/pdas';
import { apiError } from '~/lib/api-error.server';
import { PrivySessionError, requirePrivyDid } from '@/lib/privy-session.server';
import { parseKycSubjectType, sumsubExternalUserId } from '@/lib/kyc';
import { signatoryFromApplicant, signerApplicantIds } from '@/lib/signatory';
import { SumsubUnconfiguredError, fetchApplicantByExternalUserId, fetchApplicantById } from '@/lib/sumsub.server';

/**
 * The name the authenticated investor signs the Subscription Agreement with:
 * an individual's verified name(s), or the company name a business signs for
 * and its signer's verified name. Same identity rules as the status route: DID
 * from the verified Privy token, vault derived server-side. Only the seven
 * response fields leave this route.
 */
export async function loader({ request }: Route.LoaderArgs) {
  let did: string;
  try {
    did = await requirePrivyDid(request);
  } catch (error) {
    if (error instanceof PrivySessionError) {
      console.warn(`[kyc-signatory] ${error.code}: ${error.message}`);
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
      return apiError('sumsub_status_failed', 502, `GET /api/kyc/signatory: sumsub returned ${status}`);
    }
    const applicant = status === 200 ? body : null;
    const signers = subject === 'company' ? await fetchSigners(applicant) : [];
    return Response.json(signatoryFromApplicant(subject, applicant, signers), {
      headers: { 'cache-control': 'no-store' },
    });
  } catch (e) {
    if (e instanceof SumsubUnconfiguredError) {
      return Response.json({ error: 'sumsub_unconfigured' }, { status: 503 });
    }
    return apiError('sumsub_unreachable', 502, 'GET /api/kyc/signatory', e);
  }
}

/** The signers' own applicants. A hint only, so a failed lookup is an absent one. */
async function fetchSigners(applicant: unknown): Promise<unknown[]> {
  const answers = await Promise.all(
    signerApplicantIds(applicant).map((id) =>
      fetchApplicantById(id).catch((e: unknown) => {
        console.warn(`[kyc-signatory] signer lookup failed: ${String(e)}`);
        return null;
      })
    )
  );
  return answers.flatMap((answer) => (answer?.status === 200 ? [answer.body] : []));
}
