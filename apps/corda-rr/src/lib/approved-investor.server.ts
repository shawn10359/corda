/**
 * Lets through only investors with an approved KYC or KYB. Call it first in
 * every loader that serves an offering document.
 */

import { redirect } from 'react-router';
import { deriveVaultPda } from '@/lib/chain/pdas';
import { KYC_SUBJECT_TYPES, sumsubExternalUserId, type KycSubjectType } from '@/lib/kyc';
import { deriveKycReviewStatus, type SumsubApplicantReview } from '@/lib/kyc-status';
import { isProductionRuntime, requireAppSession } from '@/lib/app-session.server';
import { SumsubUnconfiguredError, fetchApplicantByExternalUserId } from '@/lib/sumsub.server';
import { NOT_INDEXED } from '@/lib/legal-documents';

/** Not for caches or search engines, whoever is reading. */
export const GATED_DOCUMENT_HEADERS = {
  'Cache-Control': 'private, no-store',
  'X-Robots-Tag': NOT_INDEXED,
} as const;

async function isApproved(did: string, subject: KycSubjectType): Promise<boolean> {
  const { status, body } = await fetchApplicantByExternalUserId(sumsubExternalUserId(did, deriveVaultPda().toBase58(), subject));
  if (status === 404) return false;
  if (status !== 200) throw new Error(`sumsub returned ${status}`);
  return deriveKycReviewStatus((body as { review?: SumsubApplicantReview } | null)?.review) === 'approved';
}

/** Signed out: to /login. Signed in but not approved: to /vault, where verification starts. */
export async function requireApprovedInvestor(request: Request): Promise<void> {
  const session = await requireAppSession(request);
  if (!session) return;
  try {
    const approved = await Promise.all(KYC_SUBJECT_TYPES.map((subject) => isApproved(session.did, subject)));
    if (approved.some(Boolean)) return;
  } catch (error) {
    if (error instanceof SumsubUnconfiguredError && !isProductionRuntime()) return;
    console.error('[approved-investor] verification lookup failed', error);
    throw new Response('Documents are unavailable', { status: 503, headers: GATED_DOCUMENT_HEADERS });
  }
  throw redirect('/vault', { headers: GATED_DOCUMENT_HEADERS });
}
