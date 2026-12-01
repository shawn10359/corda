import type { Route } from './+types/api.investor-pnl';
import { fetchVaultChainState } from '@/lib/chain/vault-reads';
import { PrivySessionError, requireWalletOwner } from '@/lib/privy-session.server';
import { fetchInvestorPnlDaily, PNL_WINDOW_KEYS, type PnlWindowKey, sliceToWindow } from '@/lib/indexer/pnl';
import { deriveInvestorPnlSeries } from '@/lib/indexer/pnlSeries';

const DEFAULT_SERIES_WINDOW: PnlWindowKey = 'last-365-days';

/**
 * Per-investor PnL: window summary (last 5 business days / 30 days / 365
 * days) plus a day-by-day cumulative series for the chart — both from the
 * one fetch `src/lib/indexer/pnl.ts` makes to the indexer's
 * `/api/investor/pnl/daily`. `windows` is the indexer's own pre-computed
 * summary, passed straight through; `series` is derived here from the raw
 * points. See that module's doc and `src/lib/indexer/pnlSeries.ts` for
 * exactly how each is built.
 *
 * `windows` always covers all three (the indexer computes them from the
 * same rows regardless of `?window=` — no extra round trip). `series`
 * defaults to the full 365-day list, but an optional `?window=` — the same
 * three values the indexer itself accepts (`last-5-business-days`,
 * `last-30-days`, `last-365-days`) — narrows it to just that range, e.g.
 * for a chart tab that shouldn't have to plot (and a caller shouldn't have
 * to fetch) a year of points to show a 5-day view.
 *
 * Resolves the vault's vToken mint server-side the same way
 * `portfolio.tsx`'s loader does, so the client only ever needs to pass
 * `investor` — no mint plumbing required from the caller.
 *
 * A wallet's PnL is its owner's business alone, so the Privy session
 * has to own `investor` — same `requireWalletOwner` gate as
 * `api.investor-deposits` / `api.investor-redemptions`, and the same
 * 401/403 codes. Without it any caller could read any wallet's history
 * by editing the query string.
 *
 * 503 only when the vault mint itself can't be resolved — without that
 * there's no vault to scope anything to. Both `windows` and `series` come
 * back `null` when there isn't enough real data (indexer unreachable, or
 * the investor has no daily snapshot yet) — the response is
 * still a 200, the client just has nothing to chart. No fabricated data
 * is ever returned; seed the indexer with real activity to see a chart
 * locally.
 */
export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const investor = (url.searchParams.get('investor') ?? '').trim();
  if (!investor) {
    return Response.json({ error: 'missing_investor' }, { status: 400 });
  }

  try {
    await requireWalletOwner(request, investor);
  } catch (error) {
    if (error instanceof PrivySessionError) {
      console.warn(`[GET /api/investor-pnl] ${error.code}: ${error.message}`);
      return Response.json({ error: error.code }, { status: error.status });
    }
    throw error;
  }

  const windowParam = url.searchParams.get('window');
  if (windowParam !== null && !(PNL_WINDOW_KEYS as readonly string[]).includes(windowParam)) {
    return Response.json({ error: 'invalid_window', allowed: PNL_WINDOW_KEYS }, { status: 400 });
  }
  const seriesWindow = (windowParam as PnlWindowKey | null) ?? DEFAULT_SERIES_WINDOW;

  const chain = await fetchVaultChainState();
  const mint = chain?.vtokenMint ?? null;
  if (!mint) {
    return Response.json({ error: 'vault_unavailable' }, { status: 503 });
  }

  const daily = await fetchInvestorPnlDaily(investor, mint);
  const windows = daily?.windows ?? null;
  const series = daily ? deriveInvestorPnlSeries(sliceToWindow(daily.points, daily.windows, seriesWindow)) : null;

  return Response.json({ investor, mint, windows, series });
}
