import { useState } from 'react';
import { useNavigate, useLoaderData, useRouteLoaderData } from 'react-router';
import { Navbar } from '@/components/layout/Navbar';
import { FooterBar } from '@/components/ui/FooterBar';
import { HeroStatTile } from '@/components/ui/HeroStatTile';
import { EntryGate } from '@/components/vault/EntryGate';
import { FeaturedVaultCard, FeaturedVaultPreviewTiles } from '@/components/vault/FeaturedVaultCard';
import { GetNotifiedModal } from '@/components/vault/GetNotifiedModal';
import { notifySiteKey, submitNotify } from '@/lib/notify-api';
import { upcomingVault, type UpcomingVault } from '@/lib/upcoming-vaults';
import { applyChainStateToVault, fetchVaultChainState } from '@/lib/chain/vault-reads';
import { fetchActiveVaultFromInvestorBackend } from '@/lib/chain/active-vault.server';
import { fetchPendingDepositUsd } from '@/lib/indexer/activity';
import { VAULT } from '@/lib/mock-data';
import { formatUsdCompact, formatUsdcBalance } from '@/lib/format';

interface LiveVaultRow {
  id: string;
  name: string;
  subtitle: string;
  token: string;
  targetYield: string;
  tvl: string;
  /** Asset token icons stacked. */
  assetIcons: string[];
  /** Network icon (single). */
  networkIcon: string;
  /** Integration icons stacked. */
  integrationIcons: string[];
}

/**
 * Server loader: the real active vault's headline stats from the
 * investor-backend + indexer (same sources as the /vault route). There
 * is only a single-active-vault endpoint today (no list-vaults API), so
 * the Live Vaults table shows that one real vault — or an honest empty
 * state when the backend is unwired/unreachable — never fabricated rows.
 */
export async function loader() {
  const [chain, bffVault, pendingDepositUsd] = await Promise.all([fetchVaultChainState(), fetchActiveVaultFromInvestorBackend(), fetchPendingDepositUsd()]);
  const vault = applyChainStateToVault(VAULT, chain);
  // Settled TVL = supply × NAV. `vtokenSupply` + the indexer's gross unsettled deposit USDC
  const settledTvlUsd = bffVault
    ? (Number(bffVault.vtokenSupply) / 10 ** bffVault.vtokenDecimals) * (Number(bffVault.vtokenPrice) / 10 ** bffVault.vtokenPriceDecimals)
    : null;
  // Null (rendered "—") when either source is down, never a partial figure.
  const tvlUsd = settledTvlUsd !== null && pendingDepositUsd !== null ? settledTvlUsd + pendingDepositUsd : null;

  return {
    vaultName: vault.name,
    vaultDescription: vault.description,
    vtokenName: vault.vtokenName,
    stablecoinName: vault.stablecoinName,
    // Hardcoded target yield (`vault.targetYield`, same VAULT constant the
    // /vault route's hero card reads) — the vault is too young for a
    // realised-yield number off the price series to be meaningful yet.
    targetYield: vault.targetYield,
    minDeposit: vault.minDeposit,
    tvlUsd,
    hasLiveVault: bffVault !== null || chain !== null,
  };
}

export default function ExplorePage() {
  const navigate = useNavigate();
  const { vaultName, vaultDescription, vtokenName, stablecoinName, targetYield, minDeposit, tvlUsd, hasLiveVault } = useLoaderData<typeof loader>();

  const targetYieldDisplay = `${targetYield}% p.a., gross of fees`;
  // Honest empty ("—") when the BFF TVL is unavailable — never a
  // fabricated figure.
  const tvlHeroDisplay = tvlUsd !== null ? formatUsdCompact(tvlUsd) : '—';

  // Single real vault (no list-vaults backend yet). Icons are static
  // branding, not data. TODO(PROT-2448): render N rows once a
  // list-vaults endpoint exists.
  const liveVaults: LiveVaultRow[] = hasLiveVault
    ? [
        {
          id: 'epic',
          name: vaultName,
          subtitle: vaultDescription,
          token: vtokenName,
          targetYield: targetYieldDisplay,
          tvl: tvlUsd !== null ? formatUsdcBalance(tvlUsd) : '—',
          assetIcons: ['/icons/usdc.svg', '/icons/vtoken.png', '/icons/corda-logo.svg'],
          networkIcon: '/icons/solana.png',
          integrationIcons: ['/icons/corda-logo.svg', '/icons/vtoken.png'],
        },
      ]
    : [];
  const [notifyVault, setNotifyVault] = useState<UpcomingVault | null>(null);
  const turnstileSiteKey = notifySiteKey();
  const notifyCta = (id: UpcomingVault['id']) =>
    turnstileSiteKey
      ? { label: 'Get notified', onClick: () => setNotifyVault(upcomingVault(id)), variant: 'dark' as const }
      : { label: 'Coming Soon', disabled: true, variant: 'dark' as const };
  const rootData = useRouteLoaderData('root') as { publicConfig?: { investorBackendUrl?: string | null } } | undefined;
  const investorBackendUrl = rootData?.publicConfig?.investorBackendUrl ?? '';

  return (
    <div className='min-h-screen bg-surface-warm-white dark:bg-surface-base flex flex-col'>
      <Navbar />
      <EntryGate>
        <main className='flex-1 max-w-content w-full mx-auto px-8 pt-8 pb-16 flex flex-col gap-10'>
          <section className='grid grid-cols-1 lg:grid-cols-[1fr_320px] gap-8 items-start'>
            <div className='flex flex-col gap-4'>
              <span className='self-start inline-flex items-center h-7 px-3 rounded-round bg-brand-orange/15 text-brand-orange font-display text-label-sm'>
                Institutional-Grade Autocallable notes, Onchain
              </span>
              <h1 className='font-display font-medium text-heading-lg text-text-black dark:text-text-primary'>Explore Vaults</h1>
              <p className='font-display text-body-md text-text-gray dark:text-text-secondary max-w-[560px]'>
                Corda brings exposure to curated institutional assets onchain and makes them accessible, liquid, and DeFi-composable.
              </p>
            </div>
            {/* Real TVL from the investor-backend, or "—" when unwired.
              No 30D delta / sparkline: there is no TVL time-series
              source yet (same reason the /vault TVL card omits its
              delta). TODO(PROT-2448): add a TVL history feed. */}
            <HeroStatTile label='TVL' value={tvlHeroDisplay} />
          </section>

          {/* TODO(PROT-2448): the Featured Vaults cards below are static
            marketing placeholders for future products (Wellington /
            Hamilton Lane are "Coming Soon"; the flagship card links to
            the one real /vault). Wire to a CMS/products feed when one
            exists rather than hardcoding manager names + terms. */}
          <section className='flex flex-col gap-4'>
            <h2 className='font-display font-medium text-heading-sm text-text-black dark:text-text-primary'>Featured Vaults</h2>
            <div className='grid grid-cols-1 md:grid-cols-3 gap-4'>
              <FeaturedVaultCard
                name='Corda Equity Premium Income'
                manager='Autocallable notes'
                status='Open for Deposits'
                monogramTone='warm'
                tagLabel={`${vtokenName} Vault`}
                primarySlot={
                  <FeaturedVaultPreviewTiles
                    tiles={[
                      { title: 'Structured premium income strategy linked to US equities', subtitle: 'Institutional Strategy' },
                      { title: 'Target Yield*', subtitle: `${targetYield}% p.a.` },
                    ]}
                  />
                }
                info={[
                  { label: 'Strategy', value: 'Yield derives from exposure to a hypothetical portfolio of autocallable securities' },
                  { label: 'Access', value: 'Reg S' },
                  //{ label: "Term", value: "12-36 months" },
                  { label: 'Chain', value: 'Solana' },
                ]}
                cta={{
                  label: 'Explore This Investment',
                  onClick: () => navigate('/vault'),
                  variant: 'primary',
                }}
                footerNote={`Minimum deposit: ${minDeposit} ${stablecoinName}`}
                footnote='*gross of fees'
              />
              <FeaturedVaultCard
                name='Top Tier Asset Manager'
                manager='US Treasury Product'
                status='Coming Soon'
                monogramTone='neutral'
                tagLabel='T-Bills Vault'
                primarySlot={
                  <FeaturedVaultPreviewTiles
                    tiles={[
                      { title: 'Capital Preservation', subtitle: 'Short-duration T-Bills' },
                      { title: 'Target Yield', subtitle: '3.5% net yield' },
                    ]}
                  />
                }
                info={[
                  { label: 'Strategy', value: 'US Treasuries' },
                  { label: 'Access', value: 'All investors' },
                  //{ label: "Term", value: "24-48 months" },
                  { label: 'Chain', value: 'Solana' },
                ]}
                cta={notifyCta('tbills')}
                footerNote='Launch date to be announced'
              />
              <FeaturedVaultCard
                name='Top Tier Asset Manager'
                manager='Senior Private Credit Product'
                status='Coming Soon'
                monogramTone='navy'
                tagLabel='Private Credit Vault'
                primarySlot={
                  <FeaturedVaultPreviewTiles
                    tiles={[
                      { title: 'Senior Secured Lending', subtitle: 'First-lien, sponsor-backed' },
                      { title: 'Target Yield', subtitle: '5-7% net yield' },
                    ]}
                  />
                }
                info={[
                  { label: 'Strategy', value: 'Direct Lending (Senior)' },
                  { label: 'Access', value: 'Accredited' },
                  //{ label: "Term", value: "5+ years" },
                  { label: 'Chain', value: 'Solana' },
                ]}
                cta={notifyCta('private-credit')}
                footerNote='Launch date to be announced'
              />
            </div>
          </section>

          {/* <section className="flex flex-col gap-3">
          <div className="flex items-center justify-between gap-3">
            <h2 className="font-display font-medium text-heading-sm text-text-black dark:text-text-primary">
              Live Vaults
            </h2>
            <div className="flex items-center gap-2">
              <DropdownButton
                labelPrefix="Label"
                value="selected"
                options={[{ value: "selected", label: "Selected item" }]}
                onChange={() => undefined}
                ariaLabel="Filter"
              />
              <DropdownButton
                labelPrefix="Label"
                value="selected"
                options={[{ value: "selected", label: "Selected item" }]}
                onChange={() => undefined}
                ariaLabel="Filter"
              />
            </div>
          </div>
          <TableShell title={null}>
            <div className="grid grid-cols-[2fr_90px_90px_140px_120px_70px_120px_28px] gap-3 px-6 py-3 border-b border-border-subtle dark:border-lines-base">
              {["Vault Name", "Token", "Target yield", "TVL", "Asset", "Network", "Integrations", ""].map((h) => (
                <span
                  key={h || "act"}
                  className="font-display text-label-sm text-text-gray dark:text-text-secondary"
                >
                  {h}
                </span>
              ))}
            </div>
            
            {liveVaults.length === 0 ? (
              <div className="bg-white px-6 py-12 text-center font-display text-body-md text-text-gray">
                No vaults available right now. Check back soon.
              </div>
            ) : null}
            <ul className="bg-white">
              {liveVaults.map((row) => (
                <li
                  key={row.id}
                  className="grid grid-cols-[2fr_90px_90px_140px_120px_70px_120px_28px] gap-3 items-center px-6 h-16 border-b last:border-b-0 border-border-subtle cursor-pointer hover:bg-surface-warm-white transition-colors"
                  onClick={() => navigate("/vault")}
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="w-8 h-8 rounded-md bg-hero-gradient inline-flex items-center justify-center shrink-0">
                      <span className="font-display font-medium text-label-sm text-white">
                        {row.name.charAt(0)}
                      </span>
                    </span>
                    <div className="flex flex-col min-w-0">
                      <span className="font-display font-medium text-label-md text-text-black truncate">
                        {row.name}
                      </span>
                      <span className="font-display text-body-sm text-text-gray truncate">
                        {row.subtitle}
                      </span>
                    </div>
                  </div>
                  <span className="font-display text-body-md text-text-black">
                    {row.token}
                  </span>
                  <span className="font-display font-medium text-label-md text-text-black">
                    {row.targetYield}
                  </span>
                  <span className="font-display font-medium text-label-md text-text-black">
                    {row.tvl}
                  </span>
                  <div className="flex -space-x-2">
                    {row.assetIcons.map((src, i) => (
                      <span
                        key={i}
                        className="w-6 h-6 rounded-full ring-2 ring-white bg-text-black overflow-hidden inline-flex items-center justify-center"
                      >
                        <img
                          src={src}
                          alt=""
                          className="w-6 h-6 object-cover"
                          onError={(e) =>
                            ((e.target as HTMLImageElement).style.display = "none")
                          }
                        />
                      </span>
                    ))}
                  </div>
                  <span className="w-7 h-7 rounded-full overflow-hidden inline-flex items-center justify-center bg-[radial-gradient(circle_at_30%_30%,#9945FF_0%,#14F195_100%)] ring-2 ring-white">
                    <img
                      src={row.networkIcon}
                      alt=""
                      className="w-7 h-7 object-cover"
                      onError={(e) =>
                        ((e.target as HTMLImageElement).style.display = "none")
                      }
                    />
                  </span>
                  <div className="flex -space-x-2">
                    {row.integrationIcons.map((src, i) => (
                      <span
                        key={i}
                        className="w-6 h-6 rounded-full ring-2 ring-white bg-text-black overflow-hidden inline-flex items-center justify-center"
                      >
                        <img
                          src={src}
                          alt=""
                          className="w-4 h-4 invert"
                          onError={(e) =>
                            ((e.target as HTMLImageElement).style.display = "none")
                          }
                        />
                      </span>
                    ))}
                  </div>
                  <ChevronRight className="w-4 h-4 text-text-tertiary justify-self-end" />
                </li>
              ))}
            </ul>
          </TableShell>
        </section> */}

          <section className='grid grid-cols-1 md:grid-cols-3 gap-3'>
            <InfoTile
              tone='orange'
              graphic='/icons/orange_card.svg'
              title='Access the markets once out of reach'
              body='Real-world assets provide the kind of yield opportunities existing cryptonative and stablecoin yield assets cannot. Weeks of paperwork to onboard and commercial-sized minimums keep most investors and capital allocators out. Corda levels the playing field with a simple onboarding flow that gives wider access to institutional assets, faster.'
            />
            <InfoTile
              tone='blue'
              graphic='/icons/blue_card.svg'
              title='Blue chip yield, with liquidity'
              body='Liquidity is built directly into the Corda protocol, not considered as an afterthought to yield. Redemptions run regularly without the typical waiting times of traditional fund structures. No cash drag required.'
            />
            <InfoTile
              tone='muted'
              graphic='/icons/gray_card.svg'
              title='Your capital keeps working'
              body='Put your onchain capital to work in Defi. Corda vault tokens make RWAs capital-efficient. Maintain exposure while putting your asset to work across DeFi.'
            />
          </section>
        </main>

        {turnstileSiteKey && (
          <GetNotifiedModal
            open={notifyVault !== null}
            onOpenChange={(open) => {
              if (!open) setNotifyVault(null);
            }}
            title={notifyVault ? `Get notified when the ${notifyVault.tagLabel} goes live` : undefined}
            siteKey={turnstileSiteKey}
            onSubmit={(email, captchaToken) => submitNotify({ email, vaultId: notifyVault!.id, captchaToken }, investorBackendUrl)}
          />
        )}

        <FooterBar />
      </EntryGate>
    </div>
  );
}

function InfoTile({ tone, graphic, title, body }: { tone: 'orange' | 'blue' | 'muted'; graphic: string; title: string; body: string }) {
  const toneClass = {
    orange: 'bg-brand-orange text-white',
    blue: 'bg-brand-blue text-text-black',
    muted: 'bg-[#D9D9D9] text-text-black',
  }[tone];

  return (
    <div className={`rounded-xl p-6 flex flex-col gap-4 min-h-[260px] ${toneClass}`}>
      {/* SVGs have baked-in fills (orange/white for G1, dark for G3); render as-is. */}
      <img src={graphic} alt='' className='w-20 h-20' />
      <div className='mt-auto flex flex-col gap-2'>
        <h3 className='font-display font-medium text-label-lg'>{title}</h3>
        <p className='font-display text-body-sm opacity-90 text-balance'>{body}</p>
      </div>
    </div>
  );
}
