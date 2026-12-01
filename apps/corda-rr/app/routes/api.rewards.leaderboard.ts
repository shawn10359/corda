import type { Route } from './+types/api.rewards.leaderboard';
import { investorBackendEndpoint, isInvestorBackendUrlMissing } from '@/lib/investor-backend';
import { apiError } from '~/lib/api-error.server';

/**
 * Rewards leaderboard, proxied through the investor-backend. `page` and `pageSize`
 * forward verbatim; investor-backend clamps page_size server-side.
 *
 *   GET /api/rewards/leaderboard?page=<n>&pageSize=<n>
 */
const FETCH_TIMEOUT_MS = 5000;

export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const page = (url.searchParams.get('page') ?? '1').trim();
  const pageSize = (url.searchParams.get('pageSize') ?? '25').trim();
  try {
    const backendEndpoint = investorBackendEndpoint('/v1/rewards/leaderboard');
    // investor-backend uses snake_case for query params (`page_size`); convert here so
    // the UI's call sites stay camelCase.
    const target = new URL(backendEndpoint);
    target.searchParams.set('page', page);
    target.searchParams.set('page_size', pageSize);
    const res = await fetch(target.toString(), {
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
    return apiError('bff_unreachable', 502, 'GET /api/rewards/leaderboard', err);
  }
}
