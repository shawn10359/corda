import { useState, useSyncExternalStore } from 'react';
import { ArrowRight, Clock } from 'lucide-react';
import { Link, useNavigate, useSearchParams, useLoaderData } from 'react-router';
import { applyChainStateToVault, fetchVaultChainState } from '@/lib/chain/vault-reads';
import { fetchActiveVaultFromInvestorBackend } from '@/lib/chain/active-vault.server';
import { requireAppSession } from '@/lib/app-session.server';
import { fetchVaultActivity, splitActivity, fetchPendingDepositUsd } from '@/lib/indexer/activity';
import { fetchVtokenNavSeries } from '@/lib/indexer/prices';
import { fetchVaultPauseState } from '@/lib/indexer/vaultPause';
import { computeLaunchReturn } from '@/lib/yield';
import { cutoffIntervalMinutes, formatNavCutoffLabel, formatNavCutoffLabelEt } from '@/lib/cutoff';
import { VaultProvider } from '@/components/providers/VaultProvider';
import { useWalletBalances } from '@/components/providers/useWalletBalances';
import { useOptionalWallet } from '@/components/providers/WalletProvider';
import { useInvestorActivityPolling } from '@/lib/hooks/useInvestorActivityPolling';
import { ActivityToastStack } from '@/components/vault/ActivityToastStack';
import type { PortfolioTransaction, Transaction } from '@/lib/types';
import { EntryGate } from '@/components/vault/EntryGate';
import { StatusBanner } from '@/components/ui/StatusBanner';
import { Navbar } from '@/components/layout/Navbar';
import { MetricCard } from '@/components/ui/MetricCard';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/Tabs';
import { VaultHeader } from '@/components/vault/VaultHeader';
import { StickyVaultHeader } from '@/components/vault/StickyVaultHeader';
import { AlertActionBanner } from '@/components/vault/AlertActionBanner';
import { DepositSidebar } from '@/components/vault/DepositSidebar';
import { LoopscaleVaultLink } from '@/components/vault/LoopscaleVaultLink';
import { TransactionDetailModal } from '@/components/vault/TransactionDetailModal';
import { portfolioTxToModalProps } from '@/lib/transaction-detail';
import { VaultDetails } from '@/components/vault/VaultDetails';
import { MERQUBE_URL, MerQubeLink, R3_URL } from '@/components/vault/MerQubeLink';
import { EligibilityTab } from '@/components/vault/EligibilityTab';
import { ActivityTable } from '@/components/vault/ActivityTable';
import { CumulativeReturnSection } from '@/components/vault/CumulativeReturnSection';
import { SecurityTab } from '@/components/vault/SecurityTab';
import { DocumentsTab } from '@/components/vault/DocumentsTab';
import { FactsheetCard } from '@/components/vault/FactsheetCard';
import { StructureTab } from '@/components/vault/StructureTab';
import { structureContent } from '@/lib/structure-content.server';
import { FooterBar } from '@/components/ui/FooterBar';
import { VAULT } from '@/lib/mock-data';
import { TARGET_YIELD_CALLOUT, ITD_RETURN_CALLOUT } from '@/lib/yield-callouts';

import { formatUsdcBalance, formatUsdCompact, formatVTokenPrice, formatNumber, formatPercent, truncateAddress } from '@/lib/format';

/** vToken oracle decimals — matches `oracle_wrapper`'s `update_token_price`
 *  precision (6, same as USDC) and the investor-backend's `vtokenPriceDecimals`
 *  response field. Kept as a constant so we don't accept any decimals
 *  the indexer happens to return — if the oracle convention ever
 *  changes, this needs to change with it. */
const VTOKEN_PRICE_DECIMALS = 6;
const TVL_CALLOUT = 'USD value of all EPIC notes outstanding at the latest price update, plus subscriptions received and awaiting settlement.';
const vtokenPriceCallout = (label: string) => `Price of the ${label} token based on the most recent NAV update from NAV Fund Services.`;

/**
 * Server loader: overlay live on-chain vault state (vToken price, min
 * deposit, fees, pause status) onto the mock VaultInfo, and pull the
 * vault-wide activity feed from the indexer. When RPC / the indexer
 * are unset or unreachable, the fetchers return null. Static vault content
 * remains available, while conversion estimates require both live price feeds.
 *
 * TVL now comes from the investor-backend when `INVESTOR_BACKEND_URL` is set: TVL_NAV = vToken
 * supply × NAV per vToken. This is the on-chain equivalent of total
 * AUM (the protocol deliberately omits an AUM field on chain and routes
 * RWA value through the NAV oracle — see vault-core's `Vault` docs).
 *
 * The target yield is hardcoded (`vault.targetYield`) rather than derived from the
 * price series — the vault is too young for a realised-yield number to
 * be meaningful. ITD return + the monthly-returns table *are* derived
 * from the indexer's `/api/vtoken/prices` series (`lib/yield.ts`), same
 * as before.
 */
export async function loader({ request }: { request: Request }) {
  // Before any data is fetched: nothing protected is loaded for a visitor who is not signed in.
  await requireAppSession(request);
  const [chain, activity, bffVault, pauseState, pendingDepositUsd] = await Promise.all([
    fetchVaultChainState(),
    fetchVaultActivity(50),
    fetchActiveVaultFromInvestorBackend(),
    fetchVaultPauseState(),
    fetchPendingDepositUsd(),
  ]);

  const vtokenMint = chain?.vtokenMint ?? bffVault?.vtokenMint ?? null;
  const priceSeries = vtokenMint ? await fetchVtokenNavSeries(vtokenMint, VTOKEN_PRICE_DECIMALS) : null;

  const split = activity ? splitActivity(activity) : null;

  // Settled TVL = (supply / 10^decimals) × (price / 10^priceDecimals) + pending deposits.
  // The investor-backend batches both reads in a single RPC call so supply and price are
  // observed at the same slot — important because an in-flight settle
  // can move both atomically.
  const settledTvlUsd = bffVault
    ? (Number(bffVault.vtokenSupply) / 10 ** bffVault.vtokenDecimals) * (Number(bffVault.vtokenPrice) / 10 ** bffVault.vtokenPriceDecimals)
    : null;
  // Null (rendered "—") when either source is down, never a partial figure.
  const tvlUsd = settledTvlUsd !== null && pendingDepositUsd !== null ? settledTvlUsd + pendingDepositUsd : null;

  // `Date.now()` is called once at request time; the values flow into
  // the loader payload and stay stable for that request's render.
  const now = Date.now();
  // Cumulative inception-to-date return + the 7D/30D/YTD cumulative-return
  // table, all derived from the indexer's daily vToken NAV series.
  // All counted from the 16 Nov 2026 launch; `null` renders as "N/A".
  const launchReturn = priceSeries ? computeLaunchReturn(priceSeries, 'launch', now) : null;
  const perf7d = priceSeries ? computeLaunchReturn(priceSeries, '7d', now) : null;
  const perf30d = priceSeries ? computeLaunchReturn(priceSeries, '30d', now) : null;
  const perfYtd = priceSeries ? computeLaunchReturn(priceSeries, 'ytd', now) : null;
  const vault = applyChainStateToVault(VAULT, chain);
  return {
    vault,
    chainConnected: chain !== null,
    indexerConnected: activity !== null,
    // Honest empty when the indexer is unwired/silent — never fabricated
    // activity. Per-investor tables below are driven by the polling hook.
    activity: split?.recent ?? [],
    pendingActivity: split?.pending ?? [],
    tvlUsd,
    launchReturn,
    perf7d,
    perf30d,
    perfYtd,
    // Deposit/redemption pause flags from the indexer's decoded on-chain
    // vault. Null (indexer unset/unreachable) degrades to not paused.
    depositsPaused: pauseState?.depositsPaused ?? false,
    redemptionsPaused: pauseState?.redemptionsPaused ?? false,
    // Null hides the Structure tab. Its copy comes only from here, so an
    // environment with STRUCTURE_TAB off never receives the hedge provider's name.
    structure: structureContent(vault),
  };
}

type VaultStateParam = 'open' | 'closed' | 'disconnected';

const noopSubscribe = () => () => {};

export default function VaultPage() {
  const { vault, tvlUsd, launchReturn, perf7d, perf30d, perfYtd, depositsPaused, redemptionsPaused, structure } = useLoaderData<typeof loader>();
  // Honest empty ("—") when the investor-backend isn't wired or is
  // unreachable — no fabricated TVL. TODO(PROT-2448): once the BFF is
  // guaranteed in every environment, `tvlUsd` is always present.
  const tvlDisplay = tvlUsd !== null ? formatUsdCompact(tvlUsd) : '—';
  const navigate = useNavigate();
  const [params] = useSearchParams();
  // Redeem/deposit availability is driven by the vault's on-chain pause
  // flags (via the indexer).
  const isRedeemable = !redemptionsPaused;
  const isDepositable = !depositsPaused;
  const [detailTxId, setDetailTxId] = useState<string | null>(null);

  // SSR and hydration use the day's ET label (11:00 AM ET on early-close
  // days); the client then re-renders in the viewer's local zone, so
  // server and client markup match.
  const navCutoffLabel = useSyncExternalStore(
    noopSubscribe,
    () => formatNavCutoffLabel(),
    () => formatNavCutoffLabelEt()
  );
  const cutoffInterval = cutoffIntervalMinutes();

  // Disconnected → zero position (honest empty). A connected wallet gets
  // its real on-chain vToken balance from the hook; it never shows a
  // fabricated position. TODO(PROT-2448): balances require a connected wallet.
  const { vtoken: vtokenBalance } = useWalletBalances();

  // Per-investor activity feed. Polls the connected wallet's
  // proposal history (see app/routes/api.portfolio-history.ts) and
  // emits diff events on status changes — drives both the in-page
  // activity tables and the toast stack.
  const wallet = useOptionalWallet();
  const connectedPubkey = wallet?.publicKey ?? null;
  const walletAddressDisplay = connectedPubkey ? truncateAddress(connectedPubkey) : undefined;
  const { items: investorActivity, changes } = useInvestorActivityPolling(connectedPubkey);

  // Your Position is the vTokens in the wallet, the same balance the Redeem
  // tab shows as Available (PROT-4190). A pending redemption escrows its
  // vTokens out of the wallet, so they leave the position as soon as the
  // request is made; the activity table lists the redemption until it settles.
  // A pending deposit is not added either: no vTokens are minted yet.
  const vtokenPrice = vault.vtokenPrice;
  const position = {
    vtokens: vtokenBalance,
    valueUsd: vtokenPrice === null ? null : vtokenBalance * vtokenPrice,
  };
  const positionValue = position.valueUsd === null ? '—' : formatUsdcBalance(position.valueUsd);

  // Map per-investor rows into the Transaction shape the tables consume.
  const fromMine = (m: PortfolioTransaction): Transaction => ({
    id: m.id,
    type: m.type === 'redeem' ? 'withdrawal' : 'deposit',
    amount: m.amount,
    vtokens: m.vtokenAmount ?? 0,
    txHash: m.txHash ?? '',
    timestamp: m.timestamp,
    status: m.status === 'completed' ? 'confirmed' : 'pending',
  });
  const mineActivity = investorActivity.filter((m) => m.status === 'completed').map(fromMine);
  const minePending = investorActivity.filter((m) => m.status === 'processing').map(fromMine);
  // The detail modal reads the full history row, same as the Portfolio pages.
  const detailTx = investorActivity.find((m) => m.id === detailTxId) ?? null;

  const vaultState = (params.get('state') as VaultStateParam) || 'open';
  // TODO(PROT-2448): the alert banner has no live feed yet — these
  // "Placeholder" rows only render behind the `?alert=single|multi` dev
  // query param (never in the default view). Wire to a real alerts source.
  const alertMode = params.get('alert'); // "single" | "multi" | null
  const alerts =
    alertMode === 'multi'
      ? [
          { id: 'a1', tone: 'error' as const, title: 'Placeholder', timestamp: '02/01/2025 12:44 PM', ctaLabel: 'View Details/CTA', ctaHref: '#' },
          { id: 'a2', tone: 'error' as const, title: 'Placeholder', timestamp: '02/01/2025 12:44 PM', ctaLabel: 'View Details/CTA', ctaHref: '#' },
        ]
      : alertMode === 'single'
        ? [{ id: 'a1', tone: 'error' as const, title: 'Placeholder', timestamp: '02/01/2025 12:44 PM', ctaLabel: 'View Details', ctaHref: '#' }]
        : [];

  // Target yield — hardcoded (`vault.targetYield`), not indexer-derived. The vault
  // is too young for a realised-yield number off the price series to be
  // meaningful yet.
  const targetYieldForDisplay = String(vault.targetYield);
  // Return since launch: NAV_latest / NAV_(16 Nov 2026 price update) − 1
  // (computeLaunchReturn), off the indexer's vToken price series. "N/A"
  // until there is a later price update to measure to.
  const perfDisplay = launchReturn ? formatPercent(launchReturn.value, { sign: true }) : 'N/A';

  const goToPortfolio = (params: Record<string, string>) => {
    const qs = new URLSearchParams(params).toString();
    navigate(qs ? `/portfolio?${qs}` : '/portfolio');
  };

  return (
    <VaultProvider vault={vault}>
      <div className='min-h-screen'>
        <ActivityToastStack changes={changes} />
        <Navbar />
        <EntryGate>
          {alerts.length > 0 ? <AlertActionBanner items={alerts} /> : null}

          <StickyVaultHeader
            vaultName={vault.name}
            vaultLabel={vault.vtokenName}
            stats={[
              { label: 'Target yield', value: `~${vault.targetYield}% p.a.*` },
              { label: 'TVL', value: tvlDisplay },
              {
                label: `${vault.vtokenName} price`,
                value: formatVTokenPrice(vault.vtokenPrice),
                unit: 'USD',
              },
            ]}
            footnote='*Gross of fees; not guaranteed; capital at risk.'
            positionValue={positionValue}
            positionTokensLabel={`${formatNumber(position.vtokens, 0)} ${vault.vtokenName}`}
          />

          <VaultHeader
            vault={vault}
            positionValue={positionValue}
            positionTokensLabel={`${formatNumber(position.vtokens, 0)} ${vault.vtokenName}`}
            onExternalClick={() => goToPortfolio({})}
            statusBadge={vaultState === 'closed' ? { label: 'Closed', tone: 'closed' } : undefined}
          />

          <div className='page-grid rounded-t-[20px] overflow-hidden mt-8'>
            <div className='max-w-content mx-auto px-8 pt-0'>
              <div className='grid grid-cols-1 lg:grid-cols-[1fr_400px] gap-8 lg:gap-10'>
                <div className='min-w-0 flex flex-col gap-8'>
                  <section>
                    <div className='flex flex-col gap-3'>
                      <MetricCard
                        variant='hero'
                        label='Target yield*'
                        value={targetYieldForDisplay}
                        unit='% p.a.'
                        footnote='*Target, gross of fees. Not guaranteed. Capital at risk.'
                        secondaryStat={{
                          label: 'Return since launch',
                          value: perfDisplay,
                          infoText: ITD_RETURN_CALLOUT,
                        }}
                        showInfo
                        infoText={TARGET_YIELD_CALLOUT}
                      />

                      <CumulativeReturnSection perf7d={perf7d} perf30d={perf30d} perfYtd={perfYtd} />

                      <div className='grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3'>
                        <MetricCard
                          label='Total value locked (TVL)'
                          value={tvlDisplay}
                          // delta omitted — would need a TVL time series (e.g.
                          // settled-deposit / redemption deltas over a 30D
                          // window from the indexer). Tracked in PRODUCTION_TODO.
                          showInfo
                          infoText={TVL_CALLOUT}
                        />
                        <MetricCard
                          label={`${vault.vtokenName} price`}
                          value={`${formatVTokenPrice(vault.vtokenPrice)}`}
                          unit='USD'
                          // delta omitted — sparkline + computed 7D/30D delta
                          // from `/api/vtoken/prices` is the next wire (see
                          // PRODUCTION_TODO Quick wins).
                          showInfo
                          infoText={vtokenPriceCallout(vault.vtokenName)}
                        />
                        {/* Deposit-timing note, sitting alongside TVL / vToken price.
                      Copy stays in lockstep with the deposit flow via the
                      shared cut-off helpers (@/lib/cutoff). */}
                        <div className='rounded-md p-5 flex flex-col justify-start gap-3 min-h-[110px] bg-white border border-border-med dark:bg-surface-base dark:border-lines-base md:col-span-2 lg:col-span-1'>
                          <div className='flex items-center gap-2'>
                            <span className='w-5 h-5 rounded-sm flex items-center justify-center shrink-0 bg-brand-orange/10 text-brand-orange'>
                              <Clock className='w-3.5 h-3.5' />
                            </span>
                            <span className='font-display text-label-md text-text-light-gray dark:text-text-tertiary'>NAV cut-off</span>
                          </div>
                          <p className='font-display text-label-md text-text-gray dark:text-text-secondary leading-snug'>
                            {cutoffInterval === null
                              ? `Deposits and redemptions after ${navCutoffLabel} cut-off roll over to the next business day's NAV.`
                              : `Cut-offs run every ${cutoffInterval} minutes. Deposits and redemptions join the batch at the next one.`}
                          </p>
                        </div>
                      </div>
                    </div>
                  </section>

                  <section>
                    <h3 className='font-display font-medium text-heading-sm text-text-black dark:text-text-primary mb-3'>About Vault</h3>
                    <div className='font-display text-body-md text-text-gray dark:text-text-secondary leading-normal flex flex-col gap-1.5'>
                      <p>
                        EPIC is a tokenized note issued by R3 SPC and linked to the{' '}
                        <MerQubeLink>MerQube US Large-Cap Vol Advantage Autocallable 10% Contingent Target Yield Index (MQAUTOR3)</MerQubeLink>. The index
                        models an evergreen ladder of synthetic five-year autocallables on a <MerQubeLink href={MERQUBE_URL}>MerQube</MerQubeLink>{' '}
                        volatility-targeted index of E-mini S&amp;P 500 futures (35% target volatility). A new note is added each week and targets a 10% per
                        annum contingent coupon, observed every 4 weeks. The ladder of 52 to 260 notes with staggered start dates spreads timing risk across
                        market cycles.
                      </p>
                      <p>
                        Coupons are contingent and accrue inside the index and reinvest every week. Nothing is paid out in cash: your return shows up in the
                        daily NAV, priced in USD and settled in USDC on Solana.
                      </p>
                      <p>
                        <MerQubeLink href={R3_URL}>R3</MerQubeLink> and <MerQubeLink href={MERQUBE_URL}>MerQube</MerQubeLink> co-designed the index for onchain
                        investors. See Strategy for how it works and Risks before you invest.
                      </p>
                    </div>
                  </section>

                  <Tabs defaultValue='overview'>
                    <TabsList>
                      <TabsTrigger value='overview'>Overview</TabsTrigger>
                      {structure && <TabsTrigger value='structure'>Structure</TabsTrigger>}
                      <TabsTrigger value='eligibility'>Eligibility</TabsTrigger>
                      <TabsTrigger value='security'>Security</TabsTrigger>
                      <TabsTrigger value='documents'>Documents</TabsTrigger>
                    </TabsList>

                    <TabsContent value='overview'>
                      <VaultDetails />

                      <div className='mt-8 space-y-6'>
                        <div className='flex items-center justify-between'>
                          <h3 className='font-display font-medium text-heading-sm text-text-black dark:text-text-primary'>Your Activity</h3>
                          <Link
                            to='/portfolio'
                            className='inline-flex items-center gap-1 font-display text-label-md text-text-gray dark:text-text-secondary hover:text-text-black dark:hover:text-text-primary transition-colors'
                          >
                            View your Portfolio
                            <ArrowRight className='w-3.5 h-3.5' />
                          </Link>
                        </div>

                        <ActivityTable
                          title='Pending Activity'
                          transactions={minePending}
                          viewAllLabel='View all recent'
                          showFilter
                          onRowClick={(tx) => setDetailTxId(tx.id)}
                          onViewAll={(filter) => {
                            const params: Record<string, string> = {
                              status: 'pending',
                            };
                            if (filter === 'deposit') params.type = 'deposit';
                            else if (filter === 'withdrawal') params.type = 'redeem';
                            goToPortfolio(params);
                          }}
                        />

                        <ActivityTable
                          title='Past Transactions'
                          transactions={mineActivity}
                          viewAllLabel='View all transactions'
                          onRowClick={(tx) => setDetailTxId(tx.id)}
                          onViewAll={() => goToPortfolio({ status: 'completed' })}
                        />
                      </div>
                    </TabsContent>

                    {structure && (
                      <TabsContent value='structure'>
                        <StructureTab content={structure} />
                      </TabsContent>
                    )}

                    <TabsContent value='eligibility'>
                      <EligibilityTab />
                    </TabsContent>

                    <TabsContent value='security'>
                      <SecurityTab />
                    </TabsContent>

                    <TabsContent value='documents'>
                      <DocumentsTab />
                    </TabsContent>
                  </Tabs>
                </div>

                <div className='w-full lg:w-[400px] lg:shrink-0'>
                  <div className='lg:sticky lg:top-20 flex flex-col gap-4'>
                    <FactsheetCard />
                    <DepositSidebar
                      walletAddress={walletAddressDisplay}
                      isRedeemable={isRedeemable}
                      isDepositable={isDepositable}
                      vaultState={vaultState}
                      onConnectWallet={() => {
                        void wallet?.connect().catch((error) => {
                          console.warn('[wallet] connect failed:', error);
                        });
                      }}
                    />
                    <LoopscaleVaultLink vtokenName={vault.vtokenName} />
                  </div>
                </div>
              </div>
            </div>
            <FooterBar className='mt-12' />
          </div>
          {/* end page-grid */}

          {detailTx ? (
            <TransactionDetailModal
              open={detailTx !== null}
              onOpenChange={(o) => !o && setDetailTxId(null)}
              {...portfolioTxToModalProps(detailTx, vault, connectedPubkey)}
            />
          ) : null}
        </EntryGate>
      </div>
    </VaultProvider>
  );
}
