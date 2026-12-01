import type { Route } from './+types/api.portfolio-history';
import type { PortfolioTransaction } from '@/lib/types';
import { fetchInvestorProposalsFromChain } from '@/lib/chain/proposals';
import { fetchInvestorHistory } from '@/lib/indexer/activity';
import { PrivySessionError, requireWalletOwner } from '@/lib/privy-session.server';

/**
 * Per-investor transaction history for the portfolio + vault pages.
 *
 * Fetches both chain (live `InvestmentProposal` / `RedemptionProposal`
 * PDAs) and indexer (`deposit_event` / `redemption_event` rows
 * derived from Anchor event logs) in parallel. Merges them by
 * `(kind)-(proposalId)` id — chain wins on collision (live state
 * is canonical), indexer-only ids fill the gap for closed PDAs.
 *
 * 503 only when BOTH sources are unreachable. Empty array is
 * success (investor has no history yet).
 */
export async function loader({ request }: Route.LoaderArgs) {
  const url = new URL(request.url);
  const investor = (url.searchParams.get('investor') ?? '').trim();
  const limit = Number(url.searchParams.get('limit') ?? '50');
  if (!investor) {
    return Response.json({ error: 'missing_investor' }, { status: 400 });
  }

  try {
    await requireWalletOwner(request, investor);
  } catch (error) {
    if (error instanceof PrivySessionError) {
      console.warn(`[GET /api/portfolio-history] ${error.code}: ${error.message}`);
      return Response.json({ error: error.code }, { status: error.status });
    }
    throw error;
  }

  const safeLimit = Number.isFinite(limit) ? Math.min(Math.max(limit, 1), 200) : 50;

  const [chainRows, indexerRows] = await Promise.all([fetchInvestorProposalsFromChain(investor, safeLimit), fetchInvestorHistory(investor, safeLimit)]);

  if (chainRows === null && indexerRows === null) {
    return Response.json({ error: 'no_source_available' }, { status: 503 });
  }

  const merged = mergePreferringChain(chainRows ?? [], indexerRows ?? []);
  merged.sort((a, b) => (Date.parse(b.timestamp) || 0) - (Date.parse(a.timestamp) || 0));

  return Response.json({
    items: merged.slice(0, safeLimit),
    sources: {
      chain: chainRows !== null,
      indexer: indexerRows !== null,
    },
  });
}

function mergePreferringChain(chain: PortfolioTransaction[], indexer: PortfolioTransaction[]): PortfolioTransaction[] {
  const byId = new Map<string, PortfolioTransaction>();
  for (const row of indexer) byId.set(row.id, row);
  for (const row of chain) {
    const indexerRow = byId.get(row.id);
    byId.set(row.id, {
      ...indexerRow,
      ...row,
      // The chain proposal account does not retain its creating transaction
      // signature. Keep the indexer-provided on-chain signature when both
      // sources describe the same proposal.
      txHash: row.txHash ?? indexerRow?.txHash,
      // Settled burn from the indexer beats the proposal-time amount on the PDA.
      vtokenAmount: indexerRow?.vtokenAmount ?? row.vtokenAmount,
    });
  }
  return [...byId.values()];
}
