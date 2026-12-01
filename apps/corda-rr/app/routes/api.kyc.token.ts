import type { Route } from './+types/api.kyc.token';
import { deriveVaultPda } from '@/lib/chain/pdas';
import { apiError } from '~/lib/api-error.server';
import { PrivySessionError, privyEmail, requirePrivyDid } from '@/lib/privy-session.server';
import { SUMSUB_TOKEN_TTL_SECONDS, parseKycSubjectType, sumsubExternalUserId } from '@/lib/kyc';
import { SumsubUnconfiguredError, sumsubRequest } from '@/lib/sumsub.server';

/**
 * Sumsub WebSDK access-token endpoint. Server-side because the call to
 * Sumsub's /resources/accessTokens/sdk needs the secret-key HMAC signature,
 * which must never reach the browser (see `sumsub.server.ts`); 503s when the
 * credentials are unset.
 *
 * externalUserId (Sumsub `userId`) is `{privyDid}-{vault}` (`{privyDid}-company-{vault}`
 * for a business), so the curator KYC webhook can split it, resolve the investor's
 * Privy-linked Solana wallets, and whitelist them for that vault.
 *
 * The DID comes from the caller's verified Privy access token, never from the request: it names
 * the identity slot this token lets someone complete KYC against, so accepting it as input let
 * anyone who knew a DID run verification as that person (Halborn FIND-007). The vault is derived
 * server-side.
 *
 * `?subject` picks the level and is not an identity claim: it names one of two configured
 * levels, and reviewers see which one an applicant came in under.
 */
const SDK_PATH = '/resources/accessTokens/sdk';
const LEVEL_NAME = process.env.SUMSUB_LEVEL_NAME ?? 'id-only';
// No default: an unset value 503s rather than creating a company as an
// individual applicant, which Sumsub cannot undo.
const COMPANY_LEVEL_NAME = process.env.SUMSUB_COMPANY_LEVEL_NAME ?? '';

export async function loader({ request }: Route.LoaderArgs) {
  let did: string;
  try {
    did = await requirePrivyDid(request);
  } catch (error) {
    if (error instanceof PrivySessionError) {
      console.warn(`[kyc-token] ${error.code}: ${error.message}`);
      return Response.json({ error: error.code }, { status: error.status });
    }
    throw error;
  }

  // A stale client may still send `?did=`. Refuse a mismatch rather than ignoring it, so a caller
  // asking for someone else's slot gets an answer that says so.
  const claimed = new URL(request.url).searchParams.get('did')?.trim();
  if (claimed && claimed !== did) {
    console.warn('[kyc-token] did_mismatch: query did does not match the session');
    return Response.json({ error: 'did_mismatch' }, { status: 403 });
  }

  const subject = parseKycSubjectType(new URL(request.url).searchParams.get('subject')?.trim());
  if (!subject) {
    return Response.json({ error: 'invalid_subject' }, { status: 400 });
  }

  const levelName = subject === 'company' ? COMPANY_LEVEL_NAME : LEVEL_NAME;
  if (!levelName) {
    return Response.json({ error: 'sumsub_company_level_unconfigured' }, { status: 503 });
  }

  const vault = deriveVaultPda().toBase58();
  const userId = sumsubExternalUserId(did, vault, subject);

  // Prefill only, so a failed lookup must not stop KYC.
  let email: string | null = null;
  try {
    email = await privyEmail(did, request.headers.get('authorization') ?? '');
  } catch (error) {
    console.warn(`[kyc-token] email lookup failed: ${String(error)}`);
  }

  const body = JSON.stringify({
    ttlInSecs: SUMSUB_TOKEN_TTL_SECONDS,
    userId,
    levelName,
    ...(email ? { applicantIdentifiers: { email } } : {}),
  });

  try {
    const { status, body: payload } = await sumsubRequest('POST', SDK_PATH, body);
    const json = payload as { token?: string; description?: string } | null;
    if (status !== 200 || !json?.token) {
      // Sumsub's `description` stays in the log: it tells an anonymous caller whether our app
      // token, HMAC and level name are valid.
      return apiError('sumsub_token_failed', 502, `POST /api/kyc/token: sumsub returned ${status}: ${json?.description ?? ''}`);
    }
    return Response.json({ token: json.token, userId, email });
  } catch (e) {
    if (e instanceof SumsubUnconfiguredError) {
      return Response.json({ error: 'sumsub_unconfigured' }, { status: 503 });
    }
    return apiError('sumsub_unreachable', 502, 'POST /api/kyc/token', e);
  }
}
