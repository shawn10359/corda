import { useEffect, useState } from 'react';
import { ArrowRight } from 'lucide-react';
import { Link, useLoaderData, useNavigate, useSearchParams } from 'react-router';
import { Navbar } from '@/components/layout/Navbar';
import { FooterBar } from '@/components/ui/FooterBar';
import { MetricCard } from '@/components/ui/MetricCard';
import { TableShell } from '@/components/ui/TableShell';
import { EntryGate } from '@/components/vault/EntryGate';
import { requireAppSession } from '@/lib/app-session.server';
import { PortfolioTransactionRow } from '@/components/vault/TransactionRow';
import { PortfolioHeader } from '@/components/portfolio/PortfolioHeader';
import { PortfolioChart } from '@/components/portfolio/PortfolioChart';
import { VaultPositions } from '@/components/portfolio/VaultPositions';
import { TransactionDetailModal } from '@/components/vault/TransactionDetailModal';
import { portfolioTxToModalProps } from '@/lib/transaction-detail';
import type { PortfolioTransaction } from '@/lib/types';
import { useOptionalWallet } from '@/components/providers/WalletProvider';
import { useInvestorActivityPolling } from '@/lib/hooks/useInvestorActivityPolling';
import { useInvestorDeposits } from '@/lib/hooks/useInvestorDeposits';
import { useInvestorRedemptions } from '@/lib/hooks/useInvestorRedemptions';
import { useInvestorPnl } from '@/lib/hooks/useInvestorPnl';
import { useWalletBalances } from '@/components/providers/useWalletBalances';
import { applyChainStateToVault, fetchVaultChainState } from '@/lib/chain/vault-reads';
import { fetchVtokenPriceSeries } from '@/lib/indexer/prices';
import { computePortfolio, heldPosition, sumPendingRedemptionVtokens } from '@/lib/portfolio';
import { computeInvestorYield } from '@/lib/yield';
import { VAULT } from '@/lib/mock-data';
import { VaultProvider } from '@/components/providers/VaultProvider';
import { formatUsdcBalance, formatSignedUsdcBalance, isUsdcLoss, formatNumber, formatVTokenPrice } from '@/lib/format';

/**
 * Server loader: overlay live vault chain state onto the mock VaultInfo
 * (same pattern as the /vault route). Per-investor data (deposit detail,
 * activity, PnL) lives on the client via the polling hooks — the
 * connected wallet isn't known at loader time.
 */
const VTOKEN_PRICE_DECIMALS = 6;

/** Shown against each key metric — none of them is a settled figure. */
const ESTIMATE_NOTE = 'Estimated at the latest NAV and USDC/USD rate';

export async function loader({ request }: { request: Request }) {
  // Before any data is fetched: nothing protected is loaded for a visitor who is not signed in.
  await requireAppSession(request);
  const chain = await fetchVaultChainState();
  const vtokenMint = chain?.vtokenMint ?? null;
  // One point is all this page needs: the PnL chart is served by
  // `/api/investor-pnl`, so the only remaining reader is `currentPrice`
  // below. The indexer paginates newest-first, so limit 1 is the latest
  // NAV strike.
  const priceSeries = vtokenMint ? await fetchVtokenPriceSeries(vtokenMint, VTOKEN_PRICE_DECIMALS, 1) : null;
  return {
    vault: applyChainStateToVault(VAULT, chain),
    priceSeries,
    // USDC/USD from the stablecoin oracle, which the key metrics are estimated
    // at. Null when that feed is unreadable — the page then shows the
    // unconverted USDC amount rather than nothing.
    usdcUsdRate: chain?.stablecoinPrice ?? null,
  };
}

const ACTIVITY_PREVIEW_COUNT = 5;

export default function PortfolioPage() {
  const { vault, priceSeries, usdcUsdRate } = useLoaderData<typeof loader>();
  const navigate = useNavigate();
  const [params] = useSearchParams();

  // Per-investor history from the connected wallet (chain proposals →
  // api.portfolio-history). Falls back to mock when no wallet is
  // connected or the feed is empty, per the integration's graceful
  // degradation (see INTEGRATION_PLAN.md).
  const connectedPubkey = useOptionalWallet()?.publicKey ?? null;
  const { items: investorActivity } = useInvestorActivityPolling(connectedPubkey);
  // Per-deposit detail from the indexer (settled vTokens minted,
  // settlement timestamps). Drives the per-deposit yield + the
  // multi-row VaultPositions table. Empty when disconnected or while
  // the indexer is silent. See `api.investor-deposits.ts`.
  const investorDeposits = useInvestorDeposits(connectedPubkey);
  // Settled redemptions, FIFO-consumed against deposits inside
  // `computeInvestorYield` to keep per-position vTokens correct after
  // a redemption. See `api.investor-redemptions.ts`.
  const investorRedemptions = useInvestorRedemptions(connectedPubkey);
  // Day-by-day cumulative PnL + windowed summaries from the indexer,
  // for the chart's "PnL" metric and its range badge. Both come back
  // null when the investor has too little history to plot — the chart
  // renders its own empty state. See `api.investor-pnl.ts`.
  const investorPnl = useInvestorPnl(connectedPubkey);

  // Live SPL balances for the connected wallet. Disconnected → zero
  // (honest empty); connected → real on-chain balances. Never mock.
  // TODO(PROT-2448): balances require a connected wallet + reachable RPC.
  const { vtoken: vtokenBalance } = useWalletBalances();

  const forceEmpty = params.get('empty') === '1';
  const notMinted = params.get('state') === 'not-minted';
  // Real per-investor history only. Disconnected or connected-but-empty
  // both show the genuine empty state (dashes / CTA) — never a fabricated
  // portfolio. TODO(PROT-2448): populated only once the wallet has activity.
  const transactions = forceEmpty ? [] : investorActivity;
  const hasData = transactions.length > 0;
  const recentTransactions = transactions.slice(0, ACTIVITY_PREVIEW_COUNT);

  // Latest indexer-observed vToken price. Falls back to the on-chain
  // price when the indexer has no history yet.
  const currentPrice = priceSeries?.at(-1)?.price ?? vault.vtokenPrice;

  // Derive the metric-card numbers from the live activity feed (see
  // `src/lib/portfolio.ts`).
  const { metrics: metricsFromActivity } = computePortfolio(transactions, vtokenBalance, currentPrice);

  // Real per-deposit cost basis from the indexer. When the wallet has
  // at least one settled deposit we use these numbers — they're more
  // accurate than `computePortfolio`'s sum-of-USDC, and they unlock the
  // per-deposit VaultPositions rows below. The yield computation also
  // returns a basis-weighted annualised return (with insufficient-data
  // handling so a deposit two minutes old doesn't turn into +500,000% APR).
  const settledDeposits = investorDeposits
    .filter((d) => d.hasSettlementData && d.vtokensMinted !== null)
    .map((d) => ({
      id: d.id,
      stablecoinAmount: d.stablecoinAmount,
      vtokensReceived: d.vtokensMinted as number,
      settledAtMs: d.occurredAtMs,
    }));
  const settledRedemptions = investorRedemptions
    .filter((r) => r.hasSettlementData && r.vtokensBurned !== null && r.stablecoinPaid !== null)
    .map((r) => ({
      id: r.id,
      vtokensBurned: r.vtokensBurned as number,
      stablecoinPaid: r.stablecoinPaid as number,
      settledAtMs: r.occurredAtMs,
    }));
  const nowMs = Date.now();
  const investorYield =
    settledDeposits.length > 0 && currentPrice !== null ? computeInvestorYield(settledDeposits, settledRedemptions, currentPrice, nowMs) : null;

  // Pending deposits: USDC the vault has received but not yet converted
  // to vTokens (indexer `settled === false`). This money isn't counted
  // toward cost basis or Current Value — it's still being processed —
  // so we surface it in its own "Pending Deposit" card. Once a deposit
  // settles it drops out of this total and starts contributing to
  // Current Value via `investorYield` above.
  const pendingDepositTotal = investorDeposits.filter((d) => !d.settled).reduce((sum, d) => sum + d.stablecoinAmount, 0);
  const hasPendingDeposit = pendingDepositTotal > 0;

  // Pending redemptions: vTokens the investor has asked to redeem that no batch
  // has settled (or the curator cancelled) yet, valued at the last posted NAV.
  // They are escrowed out of the wallet, so they appear in this card only, not
  // in Current Value or the vToken Balance (PROT-4191). `computeInvestorYield`
  // above is fed settled redemptions alone, so its FIFO position still holds
  // them, and `held` takes them out. The return keeps them: the investor still
  // owns those vTokens until the batch settles.
  const pendingRedemptionVtokens = sumPendingRedemptionVtokens(investorRedemptions);
  const hasPendingRedemption = pendingRedemptionVtokens > 0;
  const held =
    investorYield && currentPrice !== null
      ? heldPosition(
          investorYield.positions.reduce((s, p) => s + p.vtokensRemaining, 0),
          pendingRedemptionVtokens,
          currentPrice
        )
      : null;

  // The rate the two pending figures are converted at. Applied to those two
  // only: the PnL chip and the PnL chart both carry the indexer's own USDC
  // figures, which have no rate applied. Converting here and not there would
  // put numbers that must agree out of step.
  const usdRate = usdcUsdRate ?? 1;
  const pendingSubscriptionUsd = pendingDepositTotal * usdRate;
  const pendingRedemptionUsd = currentPrice === null ? 0 : pendingRedemptionVtokens * currentPrice * usdRate;

  // PnL in dollars for the Current Value chip.
  //
  // The indexer's 365-day window wins when it has one. It nets deposits
  // and redemptions settled inside the window against the value change
  // — `(endValue − startValue) + redemptions − deposits` — so money paid
  // in mid-window is not read as profit, which `totalYieldUsd` (current
  // value + redemptions − gross lifetime deposits) cannot distinguish.
  // It is also the same figure the PnL chart's last point carries, since
  // both come from the same window; deriving the chip separately is what
  // let the two drift apart.
  //
  // Falls back to the client-side yield when the indexer has no window
  // yet. Null when neither exists: with no cost basis there is nothing
  // to measure a change against, so the chip renders a dash rather than
  // "+$0.00".
  const pnlWindow = investorPnl.windows?.last365Days;
  const allTimePnlUsd = pnlWindow?.available && pnlWindow.pnlUsd !== null ? pnlWindow.pnlUsd : (investorYield?.totalYieldUsd ?? null);

  // Surface the better numbers when we have them; degrade gracefully
  // when the indexer hasn't caught up yet (or the wallet is fresh).
  const totalValue = held?.valueUsd ?? metricsFromActivity.totalValue;
  const totalDeposited = investorYield?.totalCostBasis ?? metricsFromActivity.totalDeposited;
  const pnlPercent = investorYield?.totalReturnPercent ?? metricsFromActivity.avgYield;
  // Sign and tone from the figure as shown to 2 decimals: a sub-0.005% loss
  // prints as "+0.00%", never "-0.00%" in red.
  const pnlLoss = pnlPercent !== null && Number(pnlPercent.toFixed(2)) < 0;
  const pnlSigned = pnlPercent === null ? '—' : pnlLoss ? `${pnlPercent.toFixed(2)}%` : `+${Math.abs(pnlPercent).toFixed(2)}%`;

  // Phase 3: per-deposit rows. One row per settled deposit so the
  // investor sees each position's age, basis, and return individually.
  // Falls back to a single roll-up row when we don't have per-deposit
  // detail (no settled deposits visible yet from the indexer).
  const positionRows = (() => {
    if (notMinted || !investorYield || !held || investorYield.positions.length === 0) {
      return [
        {
          id: 'flagship',
          name: vault.name,
          positionValue: notMinted || totalValue === null ? '-' : formatUsdcBalance(totalValue),
          vtokens: notMinted ? '-' : formatNumber(vtokenBalance, 0),
          vtokenPrice: notMinted || currentPrice === null ? '-' : `$${formatVTokenPrice(currentPrice)}`,
          pnl: notMinted ? '-' : pnlSigned,
          pnlTone: (pnlLoss ? 'negative' : 'positive') as 'positive' | 'negative',
          status:
            metricsFromActivity.activeRedemptions > 0
              ? { label: 'Settling' as const, tone: 'warning' as const }
              : { label: 'Active' as const, tone: 'success' as const },
        },
      ];
    }
    // Single roll-up row per vault. We compute totals from all settled
    // deposits (FIFO-aware via `investorYield`) so a wallet with N
    // separate deposits sees one consolidated vault
    // line rather than one line per deposit. Per-deposit detail still
    // exists in `investorYield.positions` and can be surfaced later in
    // a drill-down view.
    // `anyOpen` counts escrowed vTokens, so a position that is all pending
    // redemption shows Settling rather than Closed.
    const anyOpen = investorYield.positions.some((p) => p.vtokensRemaining > 0);
    return [
      {
        id: 'flagship',
        name: vault.name,
        positionValue: formatUsdcBalance(held.valueUsd),
        vtokens: formatNumber(held.vtokens, 2),
        vtokenPrice: `$${formatVTokenPrice(currentPrice)}`,
        pnl: pnlSigned,
        pnlTone: (pnlLoss ? 'negative' : 'positive') as 'positive' | 'negative',
        status: !anyOpen
          ? { label: 'Closed' as const, tone: 'neutral' as const }
          : metricsFromActivity.activeRedemptions > 0
            ? { label: 'Settling' as const, tone: 'warning' as const }
            : { label: 'Active' as const, tone: 'success' as const },
      },
    ];
  })();

  // Scroll to activity if navigated here with filter params (from vault page)
  const hasFilterParam = Boolean(params.get('type')) || Boolean(params.get('status'));
  useEffect(() => {
    if (!hasFilterParam || !hasData) return;
    document.getElementById('activity')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, [hasFilterParam, hasData]);

  const [isDev] = useState(import.meta.env.DEV);
  const [detailTx, setDetailTx] = useState<PortfolioTransaction | null>(null);

  return (
    <VaultProvider vault={vault}>
      <div className='min-h-screen bg-surface-warm-white dark:bg-surface-base flex flex-col'>
        <Navbar />
        <EntryGate>
          <PortfolioHeader showActions={hasData} onDeposit={() => navigate('/vault')} onRedeem={() => navigate('/vault?redeem=1')} />

          <main className='flex-1 max-w-content w-full mx-auto px-8 pt-8 pb-16'>
            {/* The four key metrics (PROT-2997). Every one is an estimate struck at
            the latest NAV and USDC/USD rate, so they all carry the same note —
            a figure here is never a settled, final number. */}
            <section className='grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 mb-8'>
              <MetricCard
                label='Current Value'
                value={hasData && totalValue !== null ? formatUsdcBalance(totalValue) : '-'}
                unit={hasData ? 'USD' : undefined}
                // A dash rather than no chip at all when there is no settled
                // deposit: the change is unknown, not zero, and an absent chip
                // reads as "unchanged".
                delta={allTimePnlUsd !== null ? formatSignedUsdcBalance(allTimePnlUsd) : '-'}
                deltaTone={allTimePnlUsd === null ? 'neutral' : isUsdcLoss(allTimePnlUsd) ? 'negative' : 'positive'}
                showInfo
                infoText={ESTIMATE_NOTE}
              />
              <MetricCard
                label='Total Deposited'
                // Gross lifetime deposits: every settled subscription, never reduced
                // by a later redemption. Pending money is not counted here — it sits
                // in Pending Subscriptions until it settles.
                value={hasData ? formatUsdcBalance(totalDeposited) : '-'}
                unit={hasData ? 'USD' : undefined}
                showInfo
                infoText={ESTIMATE_NOTE}
              />
              <MetricCard
                label='Pending Subscriptions'
                // USDC the vault has received but not yet converted to vTokens. It
                // moves into Current Value once the deposit settles.
                value={hasPendingDeposit ? formatUsdcBalance(pendingSubscriptionUsd) : '-'}
                unit={hasPendingDeposit ? 'USD' : undefined}
                showInfo
                infoText={ESTIMATE_NOTE}
              />
              <MetricCard
                label='Pending Redemptions'
                value={hasPendingRedemption ? formatUsdcBalance(pendingRedemptionUsd) : '-'}
                unit={hasPendingRedemption ? 'USD' : undefined}
                showInfo
                infoText={ESTIMATE_NOTE}
              />
            </section>

            {hasData ? (
              <div className='flex flex-col gap-8'>
                <PortfolioChart points={investorPnl.points} windows={investorPnl.windows} />

                <section className='flex flex-col gap-3'>
                  <h2 className='font-display font-medium text-heading-sm text-text-black dark:text-text-primary'>Vault Positions</h2>
                  <VaultPositions
                    rows={positionRows}
                    belowSlot={
                      notMinted ? (
                        <div className='px-6 py-3 flex items-center gap-3 bg-brand-orange/10 border-t border-border-subtle dark:border-lines-base'>
                          <span className='w-6 h-6 rounded-full bg-brand-orange flex items-center justify-center shrink-0'>
                            <span className='w-1.5 h-1.5 rounded-full bg-white' />
                          </span>
                          <p className='font-display text-body-md text-text-black dark:text-text-primary'>
                            <span className='font-medium'>Vault tokens are not yet minted.</span>
                            <span className='text-text-gray dark:text-text-secondary'>
                              {' '}
                              This is what fans will update automatically once the rewards are in place.
                            </span>
                          </p>
                        </div>
                      ) : null
                    }
                  />
                </section>

                <section id='activity' className='flex flex-col gap-3 scroll-mt-24'>
                  <div className='flex items-center justify-between'>
                    <h2 className='font-display font-medium text-heading-sm text-text-black dark:text-text-primary'>Your Activity</h2>
                    <Link
                      to='/portfolio/transactions'
                      className='inline-flex items-center gap-1 font-display text-label-md text-text-gray dark:text-text-secondary hover:text-text-black dark:hover:text-text-primary transition-colors'
                    >
                      View all Transactions
                      <ArrowRight className='w-3.5 h-3.5' />
                    </Link>
                  </div>
                  <TableShell
                    title='Past Transactions'
                    footerSlot={
                      <Link
                        to='/portfolio/transactions'
                        className='block w-full text-center py-3 font-display text-label-md text-text-gray dark:text-text-secondary hover:text-text-black dark:hover:text-text-primary transition-colors'
                      >
                        View all transactions
                      </Link>
                    }
                  >
                    {/* Column headers */}
                    <div className='grid grid-cols-[2fr_1.5fr_2fr_1fr_20px] items-center gap-4 px-6 py-3 border-b border-border-subtle dark:border-lines-base bg-white dark:bg-surface-sublabel'>
                      {['Type', 'Amount', 'Date', 'Status', ''].map((col) => (
                        <span key={col || 'chevron'} className='font-display text-label-sm text-text-gray dark:text-text-tertiary'>
                          {col}
                        </span>
                      ))}
                    </div>
                    {recentTransactions.map((tx) => (
                      <PortfolioTransactionRow key={tx.id} transaction={tx} onClick={setDetailTx} />
                    ))}
                  </TableShell>
                </section>
              </div>
            ) : (
              <div className='bg-surface-warm-white dark:bg-surface-base rounded-xl p-2'>
                {/* Empty CTA card. The right-hand vault
                summary card that used to live here was hardcoded
                ("Yield: 8.23 %", "TVL: $13.6M", "vToken Price: 1.221")
                with no live source — deleted rather than swapped to
                fakes that pretend to update. */}
                <div className='rounded-xl bg-white dark:bg-surface-primary-panel border border-border-subtle dark:border-lines-base px-8 py-16 flex flex-col items-center justify-center text-center gap-3'>
                  <h2 className='font-display font-medium text-heading-sm text-text-black dark:text-text-primary'>No portfolio data yet</h2>
                  <p className='font-display text-body-md text-text-gray dark:text-text-secondary max-w-content'>
                    Visit the vault to make your first deposit and start earning yield.
                  </p>
                  <button
                    type='button'
                    onClick={() => navigate('/vault')}
                    className='mt-3 h-11 px-6 rounded-md bg-text-black text-white font-display font-medium text-label-md hover:bg-text-charcoal transition-colors'
                  >
                    Go to Vault
                  </button>
                </div>
              </div>
            )}

            {isDev && (
              <button
                type='button'
                onClick={() => navigate(forceEmpty ? '/portfolio' : '/portfolio?empty=1')}
                className='fixed bottom-4 right-4 z-[999] font-mono text-[11px] text-text-gray bg-white border border-border-subtle rounded-md px-3 py-1.5 hover:bg-surface-warm-white transition-colors shadow-sm'
              >
                {forceEmpty ? 'Show data state' : 'Show empty state'}
              </button>
            )}
          </main>

          {detailTx ? (
            <TransactionDetailModal
              open={detailTx !== null}
              onOpenChange={(o) => !o && setDetailTx(null)}
              {...portfolioTxToModalProps(detailTx, vault, connectedPubkey)}
            />
          ) : null}

          <FooterBar />
        </EntryGate>
      </div>
    </VaultProvider>
  );
}
