import type { Route } from './+types/api.rewards.points';
import { investorBackendEndpoint, isInvestorBackendUrlMissing } from '@/lib/investor-backend';
import { apiError } from '~/lib/api-error.server';

/**
 * Per-wallet Fuul rewards points. Pure proxy to the investor-backend — the bearer
 * token only lives inside the investor-backend process. Returns the investor-backend's response
 * verbatim so future fields land in the UI without a re-mapping layer.
 *
 *   GET /api/rewards/points?address=<solana-pubkey>
 *
 * 503 when `INVESTOR_BACKEND_URL` is unset (matches the route's offline behaviour
 * — UI degrades to the empty/disconnected state).
 */
const FETCH_TIMEOUT_MS = 5000;

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const address = (url.searchParams.get('address') ?? '').trim();
  if (!address) {
    return Response.json({ error: 'missing_address' }, { status: 400 });
  }
  try {
    const backendEndpoint = investorBackendEndpoint(`/v1/rewards/points?address=${encodeURIComponent(address)}`);
    const res = await fetch(backendEndpoint, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    });
    // Safe because investor-backend's own error bodies are generic.
    const text = await res.text();
    return new Response(text, {
      status: res.status,
      headers: { 'Content-Type': 'application/json' },
    });
  } catch (err) {
    if (isInvestorBackendUrlMissing(err)) {
      return Response.json({ error: 'rewards_unconfigured' }, { status: 503 });
    }
    return apiError('bff_unreachable', 502, 'GET /api/rewards/points', err);
  }
}
