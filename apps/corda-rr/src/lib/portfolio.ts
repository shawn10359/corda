/* ══════════════════════════════════════════════════════════════
   PORTFOLIO METRICS
   ------------------------------------------------------------
   Derives the 4 portfolio-overview cards + the time-series chart
   from on-chain data:
     • settled deposits/redemptions (PortfolioTransaction[])
     • current vToken balance        (from /api/wallet-balances)
     • current vTokenPrice           (from /api/vault-accounts or
                                       fetchVaultChainState)

   Pending rows are NOT counted toward cost basis — their USDC is
   in the vault but not yet converted to vTokens, so attributing
   yield to them would inflate the displayed return.

   Chart shape: cumulative net-deposit step function from real
   events, plus one final "now" point with the live yield delta.
   Historical yield isn't reconstructable without per-event price
   snapshots (the indexer doesn't emit those today), so historical
   chart points carry yield=0. When that data lands we can fill in
   the intermediate yield values without breaking this signature.
   ══════════════════════════════════════════════════════════════ */

import type { PortfolioChartPoint, PortfolioMetrics, PortfolioTransaction } from '@/lib/types';

export interface ComputedPortfolio {
  metrics: PortfolioMetrics;
  chart: PortfolioChartPoint[];
}

export function computePortfolio(txs: readonly PortfolioTransaction[], vtokenBalance: number, vtokenPrice: number | null): ComputedPortfolio {
  const settled = txs.filter((t) => t.status === 'completed');

  let depositsTotal = 0;
  let redemptionsTotal = 0;
  for (const t of settled) {
    if (t.type === 'deposit') depositsTotal += t.amount;
    else redemptionsTotal += t.amount;
  }

  // A pending redemption escrows the investor's vTokens in the vault until
  // settlement. They are shown in Pending Redemptions, so `totalValue` is the
  // wallet balance alone (PROT-4191). They still count toward the return: a
  // redemption that hasn't settled has not reduced the cost basis either, so
  // leaving them out of the yield would read as a loss.
  const pendingRedemptionUsd = txs.filter((t) => t.type === 'redeem' && t.status === 'processing').reduce((sum, t) => sum + t.amount, 0);

  // Cost basis = net USDC put in (gross sent − gross withdrawn).
  // Clamp at 0 because the simple subtraction can go negative if
  // an investor withdrew more USDC than they ever put in (proceeds
  // from yield), in which case "cost basis" stops being meaningful.
  const costBasis = Math.max(depositsTotal - redemptionsTotal, 0);
  const totalValue = vtokenPrice === null ? null : vtokenBalance * vtokenPrice;
  const yieldEarned = totalValue === null ? null : totalValue + pendingRedemptionUsd - costBasis;
  // Avg yield = total-return %, not annualised. Annualising would
  // need each deposit's age — that's a follow-up.
  const avgYield = yieldEarned === null ? null : costBasis > 0 ? (yieldEarned / costBasis) * 100 : 0;

  // Chart: cumulative net-deposit at each settled event + a final
  // "now" point that carries the current live yield. Sorted oldest
  // → newest so the chart reads left-to-right.
  const sorted = [...settled].sort((a, b) => (Date.parse(a.timestamp) || 0) - (Date.parse(b.timestamp) || 0));

  const chart: PortfolioChartPoint[] = [];
  let cumDeposit = 0;
  for (const t of sorted) {
    cumDeposit += t.type === 'deposit' ? t.amount : -t.amount;
    chart.push({
      date: formatChartDate(t.timestamp),
      yield: 0,
      deposit: Math.max(cumDeposit, 0),
    });
  }
  if (chart.length > 0) {
    chart.push({
      date: formatChartDate(new Date().toISOString()),
      yield: yieldEarned === null ? 0 : Math.max(yieldEarned, 0),
      deposit: Math.max(cumDeposit, 0),
    });
  }

  return {
    metrics: {
      totalValue,
      costBasis,
      yieldEarned,
      avgYield,
      totalDeposited: depositsTotal,
      // Idle USDC needs the wallet's USDC balance, which this function
      // isn't given — left 0 here; the populated case uses the mock.
      availableToDeposit: 0,
      activeRedemptions: pendingRedemptionUsd,
    },
    chart,
  };
}

/** The fields of an indexer redemption row that decide whether it is still in flight. */
export interface RedemptionState {
  settled: boolean;
  cancelled: boolean;
  vtokensRequested: number;
}

/**
 * vTokens held in escrow by redemptions that have neither settled nor been
 * cancelled. A cancelled redemption's vTokens are back in the wallet, so
 * counting it would take them out of the position twice.
 */
export function sumPendingRedemptionVtokens(redemptions: readonly RedemptionState[]): number {
  return redemptions.filter((r) => !r.settled && !r.cancelled).reduce((sum, r) => sum + r.vtokensRequested, 0);
}

/**
 * The vTokens the investor holds once in-flight redemptions are taken out,
 * and their value at `price` (PROT-4191). `positionVtokens` is the FIFO
 * position from settled deposits and settled redemptions, which still
 * includes escrowed vTokens. Clamped at 0 so an indexer row that lags the
 * other can't produce a negative balance.
 */
export function heldPosition(positionVtokens: number, pendingVtokens: number, price: number): { vtokens: number; valueUsd: number } {
  const vtokens = Math.max(positionVtokens - pendingVtokens, 0);
  return { vtokens, valueUsd: vtokens * price };
}

function formatChartDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  // Matches the existing mock format ("01 Mar"). en-GB picks
  // day-first ordering; "short" month is the three-letter form.
  return d.toLocaleDateString('en-GB', {
    day: '2-digit',
    month: 'short',
  });
}
