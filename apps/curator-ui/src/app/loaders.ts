import { isCuratorDemoMode, readProductState } from './productData';
import type {
  AccessLoaderData,
  CuratorLoaderData,
  CuratorInvestor,
  CuratorProposalState,
  CuratorVTokenBalance,
  CuratorVTokenPriceEvent,
  InvestorOrder,
  InvestorState,
  InvestorLoaderData,
  OperationsLoaderData,
  QueueOrder,
  RootLoaderData,
} from './types';
import { configuredValue, getCuratorNetwork } from '../chain/contracts/runtime';
import { loadCuratorContractState } from '../chain/contracts/vaultState';
import { tokenLabels, type TokenLabels } from './tokenLabels';
import {
  loadCuratorEmergencyEvents,
  loadCuratorInvestorSummary,
  loadCuratorVTokenBalances,
  loadCuratorVTokenDailyNav,
  loadCuratorVTokenPriceEvents,
  loadCuratorVTokenTotalSupply,
  type CuratorInvestorSummary,
} from '../chain/contracts/indexer';
import { loadCuratorProposals } from '../chain/contracts/proposals';

// Off-ramped proposals are a separate treasury handoff state. They remain in
// the full proposal feed for history and operations, but must not re-enter the
// batchable subscription/redemption queue.
const OPEN_PROPOSAL_STATUSES = new Set(['PENDING']);

function isBatchableProposal(proposal: CuratorProposalState): boolean {
  return (
    OPEN_PROPOSAL_STATUSES.has(proposal.status) &&
    // A proposal can remain Pending on-chain while already belonging to a
    // snapshot. It is still unresolved, but it must not be added to another
    // snapshot or the vault will reject the transaction as already processed.
    proposal.batchSnapshotId == null
  );
}

function atomicUiAmount(value: string | null | undefined): number {
  if (!value) return 0;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed / 1_000_000 : 0;
}

function proposalAmountRaw(proposal: CuratorProposalState): string | null {
  return proposal.proposalType === 'DEPOSIT' ? proposal.depositUsdcAmountRaw : (proposal.redemptionExpectedUsdcRaw ?? proposal.redemptionVtokenAmountRaw);
}

function queueStatus(proposal: CuratorProposalState): string {
  if (proposal.status === 'OFFRAMPED') return 'Ready to Settle';
  if (proposal.status === 'SETTLED') return 'Settled';
  if (proposal.status === 'CANCELLED') return 'Cancelled';
  return 'Ready to Batch';
}

function proposalTransactionId(proposal: CuratorProposalState): string | undefined {
  return proposal.offrampedSignature ?? proposal.createdSignature ?? proposal.usdcTxSignature ?? undefined;
}

function proposalToQueueOrder(proposal: CuratorProposalState): QueueOrder {
  const amountRaw = proposalAmountRaw(proposal);
  return {
    id: `${proposal.proposalType === 'DEPOSIT' ? 'SUB' : 'RED'}-${proposal.proposalId}`,
    investor: proposal.investor || 'Unknown investor',
    amount: atomicUiAmount(amountRaw),
    status: queueStatus(proposal),
    risk: proposal.status === 'PENDING' ? 'Low' : proposal.status,
    source: 'indexer',
    proposalType: proposal.proposalType,
    proposalAccount: proposal.proposalAccount,
    proposalId: proposal.proposalId,
    vault: proposal.vault,
    amountRaw: amountRaw ?? undefined,
    expectedUsdcRaw: proposal.redemptionExpectedUsdcRaw ?? undefined,
    transactionId: proposalTransactionId(proposal),
    statusRaw: proposal.status,
    submittedAt: proposal.onChainCreatedTimestamp ?? proposal.indexerCreatedAt ?? undefined,
    batchSnapshotId: proposal.batchSnapshotId,
    batchSnapshotAccount: proposal.batchSnapshotAccount,
    nettedUsdcRaw: proposal.nettedUsdcRaw,
    matchedUsdcRaw: proposal.matchedUsdcRaw,
  };
}

function settledError(error: unknown, fallback: string): string {
  return error instanceof Error ? error.message : fallback;
}

function shortWallet(value: string): string {
  if (!value) return 'Unknown investor';
  return value.length > 18 ? `${value.slice(0, 8)}...${value.slice(-6)}` : value;
}

function feeRateLabel(bps: number): string {
  return `${bps} bps (${(bps / 100).toFixed(2)}%)`;
}

function vaultStatusFromConfig(contract: Awaited<ReturnType<typeof loadCuratorContractState>>): string {
  const config = contract.vaultConfig;
  if (!config?.exists) return 'No deployed vault';
  if (config.emergencyStop) return 'Emergency stop';
  if (config.depositsPaused && config.redemptionsPaused) return 'Paused';
  if (config.depositsPaused || config.redemptionsPaused) return 'Partially paused';
  return 'Active';
}

function liveFeesFromConfig(contract: Awaited<ReturnType<typeof loadCuratorContractState>>) {
  const config = contract.vaultConfig;
  if (!config?.exists) return [];

  return [
    {
      id: 'entry-fee',
      label: 'Entry fee',
      rate: feeRateLabel(config.entryFeeBps),
      recipient: config.feeRecipient,
      status: 'On-chain',
    },
    {
      id: 'exit-fee',
      label: 'Exit fee',
      rate: feeRateLabel(config.exitFeeBps),
      recipient: config.feeRecipient,
      status: 'On-chain',
    },
    {
      id: 'fee-recipient',
      label: 'Fee recipient',
      rate: 'Address',
      recipient: config.feeRecipient,
      status: 'On-chain',
    },
  ];
}

function mergeLiveInvestors(summaries: CuratorInvestorSummary[], balances: CuratorVTokenBalance[], nav: number | null): CuratorInvestor[] {
  const summaryByOwner = new Map(summaries.map((summary) => [summary.investor.toLowerCase(), summary]));
  const balanceByOwner = new Map(balances.map((balance) => [balance.owner.toLowerCase(), balance]));
  const owners = Array.from(new Set([...summaries.map((summary) => summary.investor), ...balances.map((balance) => balance.owner)].filter(Boolean)));

  return owners.map((owner, index) => {
    const summary = summaryByOwner.get(owner.toLowerCase());
    const balance = balanceByOwner.get(owner.toLowerCase());
    const totalDeposited = summary?.totalSettledDeposit ?? summary?.totalInvested ?? 0;
    const totalRedeemed = summary?.totalRedeemed ?? 0;
    const netPosition = Math.max(totalDeposited - totalRedeemed, 0);
    const vtokenBalance = balance?.balance ?? 0;
    // Without a NAV a vToken holding has no dollar value; leave it unset rather than
    // valuing it at cost.
    const currentValue = vtokenBalance > 0 ? (nav === null ? null : vtokenBalance * nav) : netPosition;
    const pnl = currentValue === null ? null : currentValue - netPosition;
    const pnlPercent = pnl === null ? null : netPosition > 0 ? (pnl / netPosition) * 100 : 0;
    const pendingDeposits = summary?.pendingDeposits ?? 0;
    const pendingRedemptions = summary?.pendingRedemption ?? 0;
    const status =
      pendingRedemptions > 0 ? 'Pending exit' : currentValue !== null && currentValue > 0 ? 'Active' : pendingDeposits > 0 ? 'Pending' : 'Inactive';

    return {
      id: `INV-${String(index + 1).padStart(4, '0')}`,
      name: shortWallet(owner),
      wallet: owner,
      kyc: 'Indexer',
      balance: currentValue ?? 0,
      pending: pendingDeposits + pendingRedemptions,
      status,
      source: 'indexer',
      totalDeposited,
      totalRedeemed,
      netPosition,
      currentValue: currentValue ?? undefined,
      pnl: pnl ?? undefined,
      pnlPercent: pnlPercent ?? undefined,
      totalMintedVtokens: summary?.totalMintedVtokens ?? 0,
      pendingDeposits,
      pendingRedemptions,
      vtokenBalance,
      vtokenBalanceRaw: balance?.postBalanceRaw,
      lastActivity: balance?.onChainTimestamp ?? balance?.indexerUpdatedAt ?? undefined,
    };
  });
}

export async function rootLoader(): Promise<RootLoaderData> {
  const state = readProductState();
  return {
    session: state.session,
    fund: state.fund,
    integrations: state.integrations,
    activity: state.activity,
  };
}

function proposalToInvestorOrder(proposal: CuratorProposalState, tokens: TokenLabels): InvestorOrder {
  const subscription = proposal.proposalType === 'DEPOSIT';
  return {
    id: `${subscription ? 'SUB' : 'RED'}-${proposal.proposalId}`,
    type: subscription ? 'subscription' : 'redemption',
    amount: atomicUiAmount(proposalAmountRaw(proposal)),
    asset: subscription ? tokens.stablecoin : tokens.vtoken,
    status: queueStatus(proposal),
    date: proposal.onChainCreatedTimestamp ?? proposal.indexerCreatedAt ?? '',
    investor: proposal.investor || '',
    route: proposal.batchSnapshotId ? `Batch ${proposal.batchSnapshotId}` : 'Direct',
  };
}

/** `MMM` in UTC, matching the NAV sparkline's existing month labels. */
const NAV_MONTH = new Intl.DateTimeFormat('en-US', { month: 'short', timeZone: 'UTC' });

function navSeriesFrom(prices: CuratorVTokenPriceEvent[]): InvestorState['navSeries'] {
  return prices
    .filter((price) => price.price > 0 && price.onChainTimestamp)
    .map((price) => ({ at: Date.parse(price.onChainTimestamp as string), value: price.price }))
    .filter((point) => Number.isFinite(point.at))
    .sort((a, b) => a.at - b.at)
    .map((point) => ({ label: NAV_MONTH.format(point.at), value: point.value }));
}

export async function investorLoader(): Promise<InvestorLoaderData> {
  const state = readProductState();
  if (isCuratorDemoMode() && getCuratorNetwork() !== 'localnet') {
    return {
      session: state.session,
      fund: state.fund,
      integrations: state.integrations,
      investor: state.investor,
      activity: state.activity,
    };
  }

  const wallet = state.session.walletAddress.trim();
  const contract = await loadCuratorContractState(state.curator.contract);
  const vault = contract.vaultConfig?.vault || contract.vaultPda;
  const vtokenMint = contract.vaultConfig?.vtokenMint || configuredValue('VITE_VTOKEN_MINT');
  const tokens = tokenLabels(contract.vaultConfig);
  const noMint = () => Promise.reject(new Error(`${tokens.vtoken} mint is unavailable in vault config.`));

  const [summaries, balances, prices, proposals, supply] = await Promise.allSettled([
    loadCuratorInvestorSummary({ limit: 250 }),
    vtokenMint ? loadCuratorVTokenBalances({ mint: vtokenMint, limit: 250 }) : noMint(),
    vtokenMint ? loadCuratorVTokenPriceEvents({ mint: vtokenMint, limit: 50 }) : noMint(),
    loadCuratorProposals({ vault, limit: 100 }),
    vtokenMint ? loadCuratorVTokenTotalSupply({ mint: vtokenMint }) : noMint(),
  ]);

  const summary = summaries.status === 'fulfilled' ? summaries.value.items.find((item) => item.investor === wallet) : undefined;
  const balance = balances.status === 'fulfilled' ? balances.value.items.find((item) => item.owner === wallet) : undefined;
  const priceItems = prices.status === 'fulfilled' ? prices.value.items : [];
  const latestPrice = priceItems.find((price) => price.price > 0);
  const previousPrice = priceItems.find((p) => p.id !== latestPrice?.id && p.price > 0);
  const nav = latestPrice?.price ?? null;

  const vtokens = balance?.balance ?? 0;
  const fund = {
    ...state.fund,
    ticker: tokens.vtoken,
    stablecoinTicker: tokens.stablecoin,
    nav,
    navChange: latestPrice && previousPrice && previousPrice.price > 0 ? ((latestPrice.price - previousPrice.price) / previousPrice.price) * 100 : null,
    aum: supply.status === 'fulfilled' && nav !== null ? supply.value.totalBalance * nav : null,
  };

  const orders =
    proposals.status === 'fulfilled'
      ? proposals.value.items.filter((proposal) => proposal.investor === wallet).map((proposal) => proposalToInvestorOrder(proposal, tokens))
      : [];

  return {
    session: state.session,
    fund,
    integrations: state.integrations,
    investor: {
      ...state.investor,
      // No indexer source for these: portfolio composition, subscription documents and
      // vendor onboarding state are not indexed events. Empty rather than invented.
      allocations: [],
      documents: [],
      onboarding: [],
      applicantId: '',
      balances: {
        // No indexer source: a wallet's USDC sits in a token account, not an indexed event.
        usdc: null,
        vtokens,
        valueUsd: nav === null ? null : vtokens * nav,
        pendingSubscriptions: summary?.pendingDeposits ?? 0,
        pendingRedemptions: summary?.pendingRedemption ?? 0,
      },
      navSeries: navSeriesFrom(priceItems),
      orders,
    },
    activity: state.activity,
  };
}

export async function accessLoader(): Promise<AccessLoaderData> {
  const state = readProductState();
  return {
    session: state.session,
    fund: state.fund,
    integrations: state.integrations,
    access: state.access,
    investor: state.investor,
    activity: state.activity,
  };
}

export async function curatorLoader(): Promise<CuratorLoaderData> {
  const state = readProductState();
  // Localnet is the real end-to-end environment. Keep the explicit demo seed
  // for remote/non-chain preview environments, but never let it replace live
  // vault and indexer data on localhost.
  if (isCuratorDemoMode() && getCuratorNetwork() !== 'localnet') {
    return {
      session: state.session,
      fund: state.fund,
      integrations: state.integrations,
      activity: state.activity,
      curator: state.curator,
    };
  }

  const contract = await loadCuratorContractState(state.curator.contract);
  const tokens = tokenLabels(contract.vaultConfig);
  const refreshedAt = new Date().toISOString();
  const vault = contract.vaultConfig?.vault || contract.vaultPda;
  const vtokenMint = contract.vaultConfig?.vtokenMint || configuredValue('VITE_VTOKEN_MINT');
  let fund = { ...state.fund, ticker: tokens.vtoken, stablecoinTicker: tokens.stablecoin };
  let curator = {
    ...state.curator,
    contract,
    vaultStatus: vaultStatusFromConfig(contract),
    fees: liveFeesFromConfig(contract),
    securityActions: [],
  };

  try {
    const proposals = await loadCuratorProposals({
      vault: contract.vaultConfig?.vault || contract.vaultPda,
      limit: 100,
    });
    const openProposals = proposals.items.filter(isBatchableProposal);
    curator = {
      ...curator,
      proposals: {
        loaded: true,
        total: proposals.items.length,
        openTotal: openProposals.length,
        items: proposals.items,
        refreshedAt,
      },
      queues: {
        ...curator.queues,
        subscriptions: openProposals.filter((proposal) => proposal.proposalType === 'DEPOSIT').map(proposalToQueueOrder),
        redemptions: openProposals.filter((proposal) => proposal.proposalType === 'REDEMPTION').map(proposalToQueueOrder),
      },
    };
  } catch (error) {
    curator = {
      ...curator,
      proposals: {
        loaded: false,
        total: 0,
        openTotal: 0,
        items: [],
        error: error instanceof Error ? error.message : 'Curator proposals are unavailable.',
        refreshedAt,
      },
      queues: {
        ...curator.queues,
        subscriptions: [],
        redemptions: [],
      },
    };
  }

  const [investorSummariesResult, priceEventsResult, dailyNavResult, vtokenBalancesResult, vtokenSupplyResult, emergencyEventsResult] =
    await Promise.allSettled([
      loadCuratorInvestorSummary({ limit: 250 }),
      loadCuratorVTokenPriceEvents({ mint: vtokenMint, limit: 50 }),
      vtokenMint ? loadCuratorVTokenDailyNav({ mint: vtokenMint }) : Promise.reject(new Error(`${tokens.vtoken} mint is unavailable in vault config.`)),
      vtokenMint
        ? loadCuratorVTokenBalances({ mint: vtokenMint, limit: 250, orderBy: 'balance_desc' })
        : Promise.reject(new Error(`${tokens.vtoken} mint is unavailable in vault config.`)),
      vtokenMint ? loadCuratorVTokenTotalSupply({ mint: vtokenMint }) : Promise.reject(new Error(`${tokens.vtoken} mint is unavailable in vault config.`)),
      loadCuratorEmergencyEvents({ vault, limit: 25 }),
    ]);

  const priceItems = priceEventsResult.status === 'fulfilled' ? priceEventsResult.value.items : [];
  const latestPrice = priceItems.find((item) => item.price > 0);
  const previousPrice = priceItems.find((item) => item.id !== latestPrice?.id && item.price > 0);
  const dailyNavItems = dailyNavResult.status === 'fulfilled' ? dailyNavResult.value.items : [];
  // The fund is valued at the day's official NAV, as the indexer values holdings, not at whatever
  // price was recorded last: a settlement can land after the day's oracle push at its own price.
  const latestNav = dailyNavItems.find((item) => item.price > 0);
  const previousNav = dailyNavItems.find((item) => item.date !== latestNav?.date && item.price > 0);
  const navPoint = latestNav ?? latestPrice;
  const previousNavPoint = latestNav ? previousNav : previousPrice;
  const liveNav = navPoint?.price ?? null;
  if (navPoint) {
    const navChange = previousNavPoint && previousNavPoint.price > 0 ? ((navPoint.price - previousNavPoint.price) / previousNavPoint.price) * 100 : 0;
    fund = {
      ...fund,
      nav: navPoint.price,
      navChange,
    };
  }
  if (latestPrice) {
    curator = {
      ...curator,
      navDraft: latestPrice.price.toFixed(6).replace(/0+$/, '').replace(/\.$/, ''),
    };
  }

  const balanceItems = vtokenBalancesResult.status === 'fulfilled' ? vtokenBalancesResult.value.items : [];
  const summaryItems = investorSummariesResult.status === 'fulfilled' ? investorSummariesResult.value.items : [];
  const investorRows = mergeLiveInvestors(summaryItems, balanceItems, liveNav);

  if (vtokenSupplyResult.status === 'fulfilled' && liveNav !== null) {
    fund = {
      ...fund,
      aum: vtokenSupplyResult.value.totalBalance * liveNav,
    };
  }

  curator = {
    ...curator,
    investors: investorRows,
    investorsRead: {
      loaded: investorSummariesResult.status === 'fulfilled' || vtokenBalancesResult.status === 'fulfilled',
      total: Math.max(
        investorSummariesResult.status === 'fulfilled' ? investorSummariesResult.value.count : 0,
        vtokenBalancesResult.status === 'fulfilled' ? vtokenBalancesResult.value.total : 0
      ),
      error:
        investorSummariesResult.status === 'rejected' && vtokenBalancesResult.status === 'rejected'
          ? settledError(investorSummariesResult.reason, 'Investor summary is unavailable.')
          : undefined,
      refreshedAt,
    },
    priceEvents: {
      loaded: priceEventsResult.status === 'fulfilled',
      total: priceEventsResult.status === 'fulfilled' ? priceEventsResult.value.total : 0,
      items: priceItems,
      error: priceEventsResult.status === 'rejected' ? settledError(priceEventsResult.reason, `${tokens.vtoken} prices are unavailable.`) : undefined,
      refreshedAt,
    },
    dailyNav: {
      loaded: dailyNavResult.status === 'fulfilled',
      total: dailyNavItems.length,
      items: dailyNavItems,
      error: dailyNavResult.status === 'rejected' ? settledError(dailyNavResult.reason, `${tokens.vtoken} daily NAV is unavailable.`) : undefined,
      refreshedAt,
    },
    vtokenBalances: {
      loaded: vtokenBalancesResult.status === 'fulfilled',
      total: vtokenBalancesResult.status === 'fulfilled' ? vtokenBalancesResult.value.total : 0,
      items: balanceItems,
      error: vtokenBalancesResult.status === 'rejected' ? settledError(vtokenBalancesResult.reason, `${tokens.vtoken} balances are unavailable.`) : undefined,
      refreshedAt,
    },
    vtokenSupply:
      vtokenSupplyResult.status === 'fulfilled'
        ? vtokenSupplyResult.value
        : {
            mint: vtokenMint,
            totalBalanceRaw: '0',
            totalBalance: 0,
            ownersCount: 0,
            loaded: false,
            error: settledError(vtokenSupplyResult.reason, `${tokens.vtoken} total supply is unavailable.`),
            refreshedAt,
          },
    emergencyEvents: {
      loaded: emergencyEventsResult.status === 'fulfilled',
      total: emergencyEventsResult.status === 'fulfilled' ? emergencyEventsResult.value.total : 0,
      items: emergencyEventsResult.status === 'fulfilled' ? emergencyEventsResult.value.items : [],
      error: emergencyEventsResult.status === 'rejected' ? settledError(emergencyEventsResult.reason, 'Emergency events are unavailable.') : undefined,
      refreshedAt,
    },
  };

  return {
    session: state.session,
    fund,
    integrations: state.integrations,
    curator,
    activity: state.activity,
  };
}

export async function operationsLoader(): Promise<OperationsLoaderData> {
  const state = readProductState();
  return {
    fund: state.fund,
    integrations: state.integrations,
    activity: state.activity,
    missingBackend: [
      'Privy token verification endpoint',
      'Sumsub applicant token endpoint and webhook receiver',
      'Product order API that joins gateway, vault transactions, and indexer status',
      'Curator aggregate API for queues, batches, NAV drafts, and settlement operations',
      'Signed Solana transaction submit boundary for curator roles after IDL simulation',
      'Production wallet signing boundary for curator/operator roles',
    ],
  };
}
