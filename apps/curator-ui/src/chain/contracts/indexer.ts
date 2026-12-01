// Read and normalize curator history, investor summaries, and token balances.
import { curatorBackendPath, getCuratorNetwork, loadPublicCuratorRuntimeConfig } from './runtime';
import type { CuratorEmergencyEvent, CuratorVTokenBalance, CuratorVTokenDailyNav, CuratorVTokenPriceEvent, CuratorVTokenTotalSupply } from '../../app/types';

export interface CuratorWhitelistEvent {
  id: string;
  signature: string;
  slot: number;
  vault: string;
  owner: string;
  eventType: string;
  onChainTimestamp: string | null;
  indexerUpdatedAt: string | null;
}

export interface CuratorWhitelistEventsResponse {
  total: number;
  limit: number;
  offset: number;
  items: CuratorWhitelistEvent[];
}

export interface CuratorInvestorSummary {
  investor: string;
  totalInvestedRaw: string;
  pendingDepositsRaw: string;
  totalSettledDepositRaw: string;
  totalMintedVtokensRaw: string;
  totalRedemptionRequestedRaw: string;
  pendingRedemptionRaw: string;
  totalRedeemedRaw: string;
  totalInvested: number;
  pendingDeposits: number;
  totalSettledDeposit: number;
  totalMintedVtokens: number;
  totalRedemptionRequested: number;
  pendingRedemption: number;
  totalRedeemed: number;
}

export interface CuratorInvestorSummaryResponse {
  count: number;
  items: CuratorInvestorSummary[];
}

export interface CuratorVTokenPriceEventsResponse {
  total: number;
  limit: number;
  offset: number;
  items: CuratorVTokenPriceEvent[];
}

export interface CuratorVTokenDailyNavResponse {
  mint: string;
  /** Newest day first. */
  items: CuratorVTokenDailyNav[];
}

export interface CuratorVTokenBalancesResponse {
  total: number;
  limit: number;
  offset: number;
  items: CuratorVTokenBalance[];
}

export interface CuratorEmergencyEventsResponse {
  total: number;
  limit: number;
  offset: number;
  items: CuratorEmergencyEvent[];
}

interface RawWhitelistEvent {
  id?: string;
  signature?: string;
  slot?: number;
  vault?: string;
  owner?: string;
  event_type?: string;
  eventType?: string;
  on_chain_timestamp?: string | null;
  onChainTimestamp?: string | null;
  indexer_updated_at?: string | null;
  indexerUpdatedAt?: string | null;
}

interface RawInvestorSummary {
  investor?: unknown;
  total_invested_raw?: unknown;
  totalInvestedRaw?: unknown;
  pending_deposits_raw?: unknown;
  pendingDepositsRaw?: unknown;
  total_settled_deposit_raw?: unknown;
  totalSettledDepositRaw?: unknown;
  total_minted_vtokens_raw?: unknown;
  totalMintedVtokensRaw?: unknown;
  total_redemption_requested_raw?: unknown;
  totalRedemptionRequestedRaw?: unknown;
  pending_redemption_raw?: unknown;
  pendingRedemptionRaw?: unknown;
  total_redeemed_raw?: unknown;
  totalRedeemedRaw?: unknown;
}

interface RawVTokenPriceEvent {
  id?: unknown;
  mint?: unknown;
  price_raw?: unknown;
  priceRaw?: unknown;
  source_event_type?: unknown;
  sourceEventType?: unknown;
  signature?: unknown;
  slot?: unknown;
  on_chain_timestamp?: string | null;
  onChainTimestamp?: string | null;
  indexer_updated_at?: string | null;
  indexerUpdatedAt?: string | null;
}

interface RawVTokenDailyNav {
  date?: unknown;
  price_raw?: unknown;
  priceRaw?: unknown;
  source_event_type?: unknown;
  sourceEventType?: unknown;
  timestamp?: unknown;
}

interface RawVTokenBalance {
  owner?: unknown;
  post_balance_raw?: unknown;
  postBalanceRaw?: unknown;
  signature?: unknown;
  slot?: unknown;
  on_chain_timestamp?: string | null;
  onChainTimestamp?: string | null;
  indexer_updated_at?: string | null;
  indexerUpdatedAt?: string | null;
}

interface RawVTokenTotalSupply {
  mint?: unknown;
  total_balance_raw?: unknown;
  totalBalanceRaw?: unknown;
  owners_count?: unknown;
  ownersCount?: unknown;
}

interface RawEmergencyEvent {
  id?: unknown;
  signature?: unknown;
  slot?: unknown;
  vault?: unknown;
  event_type?: unknown;
  eventType?: unknown;
  deposits?: unknown;
  redemptions?: unknown;
  engaged_by?: unknown;
  engagedBy?: unknown;
  lifted_by?: unknown;
  liftedBy?: unknown;
  on_chain_timestamp?: string | null;
  onChainTimestamp?: string | null;
  indexer_updated_at?: string | null;
  indexerUpdatedAt?: string | null;
}

export interface RawPaginatedResponse<T> {
  total?: number;
  limit?: number;
  offset?: number;
  items?: T[];
}

interface RawCountedItemsResponse<T> {
  count?: number;
  items?: T[];
}

export function rawString(value: unknown): string {
  if (value === null || value === undefined) return '';
  return String(value);
}

function rawBoolean(value: unknown): boolean | null {
  if (typeof value === 'boolean') return value;
  return null;
}

function rawNumber(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

export function rawNullableString(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null;
  return String(value);
}

export function rawNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

/**
 * USDC and vToken mints are required to have six decimals by initialize_vault;
 * indexed prices use the same 10^6 fixed-point scale. Convert for display only:
 * retain the raw amounts for transaction inputs and exact calculations.
 */
function sixDecimalAmountToUi(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed / 1_000_000 : 0;
}

function indexerErrorMessage(payload: unknown, fallback: string): string {
  if (payload && typeof payload === 'object' && 'error' in payload) {
    const error = (payload as { error?: unknown }).error;
    if (typeof error === 'string' && error.trim()) return error;
  }
  return fallback;
}

function normalizeInvestorSummary(raw: RawInvestorSummary): CuratorInvestorSummary {
  const totalInvestedRaw = rawString(raw.total_invested_raw ?? raw.totalInvestedRaw ?? 0);
  const pendingDepositsRaw = rawString(raw.pending_deposits_raw ?? raw.pendingDepositsRaw ?? 0);
  const totalSettledDepositRaw = rawString(raw.total_settled_deposit_raw ?? raw.totalSettledDepositRaw ?? 0);
  const totalMintedVtokensRaw = rawString(raw.total_minted_vtokens_raw ?? raw.totalMintedVtokensRaw ?? 0);
  const totalRedemptionRequestedRaw = rawString(raw.total_redemption_requested_raw ?? raw.totalRedemptionRequestedRaw ?? 0);
  const pendingRedemptionRaw = rawString(raw.pending_redemption_raw ?? raw.pendingRedemptionRaw ?? 0);
  const totalRedeemedRaw = rawString(raw.total_redeemed_raw ?? raw.totalRedeemedRaw ?? 0);

  return {
    investor: rawString(raw.investor),
    totalInvestedRaw,
    pendingDepositsRaw,
    totalSettledDepositRaw,
    totalMintedVtokensRaw,
    totalRedemptionRequestedRaw,
    pendingRedemptionRaw,
    totalRedeemedRaw,
    totalInvested: sixDecimalAmountToUi(totalInvestedRaw),
    pendingDeposits: sixDecimalAmountToUi(pendingDepositsRaw),
    totalSettledDeposit: sixDecimalAmountToUi(totalSettledDepositRaw),
    totalMintedVtokens: sixDecimalAmountToUi(totalMintedVtokensRaw),
    totalRedemptionRequested: sixDecimalAmountToUi(totalRedemptionRequestedRaw),
    pendingRedemption: sixDecimalAmountToUi(pendingRedemptionRaw),
    totalRedeemed: sixDecimalAmountToUi(totalRedeemedRaw),
  };
}

function normalizeVTokenPriceEvent(raw: RawVTokenPriceEvent): CuratorVTokenPriceEvent {
  const priceRaw = rawString(raw.price_raw ?? raw.priceRaw ?? 0);
  return {
    id: rawString(raw.id),
    mint: rawString(raw.mint),
    priceRaw,
    price: sixDecimalAmountToUi(priceRaw),
    sourceEventType: rawString(raw.source_event_type ?? raw.sourceEventType),
    signature: rawString(raw.signature),
    slot: rawNullableNumber(raw.slot),
    onChainTimestamp: raw.on_chain_timestamp ?? raw.onChainTimestamp ?? null,
    indexerUpdatedAt: raw.indexer_updated_at ?? raw.indexerUpdatedAt ?? null,
  };
}

function normalizeVTokenDailyNav(raw: RawVTokenDailyNav): CuratorVTokenDailyNav {
  const priceRaw = rawString(raw.price_raw ?? raw.priceRaw ?? 0);
  return {
    date: rawString(raw.date),
    priceRaw,
    price: sixDecimalAmountToUi(priceRaw),
    sourceEventType: rawString(raw.source_event_type ?? raw.sourceEventType),
    timestamp: rawString(raw.timestamp),
  };
}

function normalizeVTokenBalance(raw: RawVTokenBalance): CuratorVTokenBalance {
  const postBalanceRaw = rawString(raw.post_balance_raw ?? raw.postBalanceRaw ?? 0);
  return {
    owner: rawString(raw.owner),
    postBalanceRaw,
    balance: sixDecimalAmountToUi(postBalanceRaw),
    signature: rawString(raw.signature),
    slot: rawNullableNumber(raw.slot),
    onChainTimestamp: raw.on_chain_timestamp ?? raw.onChainTimestamp ?? null,
    indexerUpdatedAt: raw.indexer_updated_at ?? raw.indexerUpdatedAt ?? null,
  };
}

function normalizeVTokenTotalSupply(raw: RawVTokenTotalSupply, refreshedAt: string): CuratorVTokenTotalSupply {
  const totalBalanceRaw = rawString(raw.total_balance_raw ?? raw.totalBalanceRaw ?? 0);
  return {
    mint: rawString(raw.mint),
    totalBalanceRaw,
    totalBalance: sixDecimalAmountToUi(totalBalanceRaw),
    ownersCount: rawNumber(raw.owners_count ?? raw.ownersCount ?? 0),
    loaded: true,
    refreshedAt,
  };
}

function normalizeEmergencyEvent(raw: RawEmergencyEvent): CuratorEmergencyEvent {
  return {
    id: rawString(raw.id),
    signature: rawString(raw.signature),
    slot: rawNullableNumber(raw.slot),
    vault: rawString(raw.vault),
    eventType: rawString(raw.event_type ?? raw.eventType),
    deposits: rawBoolean(raw.deposits),
    redemptions: rawBoolean(raw.redemptions),
    engagedBy: rawNullableString(raw.engaged_by ?? raw.engagedBy),
    liftedBy: rawNullableString(raw.lifted_by ?? raw.liftedBy),
    onChainTimestamp: raw.on_chain_timestamp ?? raw.onChainTimestamp ?? null,
    indexerUpdatedAt: raw.indexer_updated_at ?? raw.indexerUpdatedAt ?? null,
  };
}

export async function loadCuratorWhitelistEvents(
  input: {
    vault?: string;
    owner?: string;
    eventType?: string;
    limit?: number;
    offset?: number;
  } = {}
): Promise<CuratorWhitelistEventsResponse> {
  await loadPublicCuratorRuntimeConfig();

  const params = new URLSearchParams();
  if (input.vault) params.set('vault', input.vault);
  if (input.owner) params.set('owner', input.owner);
  if (input.eventType) params.set('eventType', input.eventType);
  params.set('limit', String(input.limit ?? 10));
  params.set('offset', String(input.offset ?? 0));

  const response = await fetch(curatorBackendPath(`/api/curator/whitelist-events?${params.toString()}`), {
    headers: { Accept: 'application/json' },
  });
  const payload = (await response.json().catch(() => null)) as RawPaginatedResponse<RawWhitelistEvent> | { error?: string } | null;

  if (!response.ok) {
    const message = payload && 'error' in payload && payload.error ? payload.error : `Whitelist events unavailable (${response.status})`;
    throw new Error(message);
  }

  const page = payload as RawPaginatedResponse<RawWhitelistEvent> | null;
  return {
    total: typeof page?.total === 'number' ? page.total : 0,
    limit: typeof page?.limit === 'number' ? page.limit : (input.limit ?? 10),
    offset: typeof page?.offset === 'number' ? page.offset : (input.offset ?? 0),
    items: (page?.items ?? []).map((event) => ({
      id: String(event.id ?? ''),
      signature: String(event.signature ?? ''),
      slot: Number(event.slot ?? 0),
      vault: String(event.vault ?? ''),
      owner: String(event.owner ?? ''),
      eventType: String(event.event_type ?? event.eventType ?? ''),
      onChainTimestamp: event.on_chain_timestamp ?? event.onChainTimestamp ?? null,
      indexerUpdatedAt: event.indexer_updated_at ?? event.indexerUpdatedAt ?? null,
    })),
  };
}

export async function loadCuratorInvestorSummary(
  input: {
    limit?: number;
    offset?: number;
  } = {}
): Promise<CuratorInvestorSummaryResponse> {
  await loadPublicCuratorRuntimeConfig();

  const params = new URLSearchParams();
  params.set('limit', String(input.limit ?? 100));
  params.set('offset', String(input.offset ?? 0));

  const response = await fetch(curatorBackendPath(`/api/curator/investors/summary?${params.toString()}`), {
    headers: { Accept: 'application/json' },
  });
  const payload = (await response.json().catch(() => null)) as RawCountedItemsResponse<RawInvestorSummary> | { error?: string } | null;

  if (!response.ok) {
    throw new Error(indexerErrorMessage(payload, `Investor summary unavailable (${response.status})`));
  }

  const page = payload as RawCountedItemsResponse<RawInvestorSummary> | null;
  const items = (page?.items ?? []).map(normalizeInvestorSummary);
  return {
    count: typeof page?.count === 'number' ? page.count : items.length,
    items,
  };
}

export async function loadCuratorVTokenPriceEvents(
  input: {
    mint?: string;
    limit?: number;
    offset?: number;
  } = {}
): Promise<CuratorVTokenPriceEventsResponse> {
  await loadPublicCuratorRuntimeConfig();

  const params = new URLSearchParams();
  if (input.mint) params.set('mint', input.mint);
  params.set('limit', String(input.limit ?? 20));
  params.set('offset', String(input.offset ?? 0));

  const response = await fetch(curatorBackendPath(`/api/curator/vtoken/prices?${params.toString()}`), {
    headers: { Accept: 'application/json' },
  });
  const payload = (await response.json().catch(() => null)) as RawPaginatedResponse<RawVTokenPriceEvent> | { error?: string } | null;

  if (!response.ok) {
    throw new Error(indexerErrorMessage(payload, `EPIC token prices unavailable (${response.status})`));
  }

  const page = payload as RawPaginatedResponse<RawVTokenPriceEvent> | null;
  return {
    total: typeof page?.total === 'number' ? page.total : 0,
    limit: typeof page?.limit === 'number' ? page.limit : (input.limit ?? 20),
    offset: typeof page?.offset === 'number' ? page.offset : (input.offset ?? 0),
    items: (page?.items ?? []).map(normalizeVTokenPriceEvent),
  };
}

/** The vToken's official NAV per UTC day, newest first (the indexer serves it oldest first). */
export async function loadCuratorVTokenDailyNav(input: { mint: string }): Promise<CuratorVTokenDailyNavResponse> {
  await loadPublicCuratorRuntimeConfig();

  const params = new URLSearchParams();
  params.set('mint', input.mint);

  const response = await fetch(curatorBackendPath(`/api/curator/vtoken/nav?${params.toString()}`), {
    headers: { Accept: 'application/json' },
  });
  const payload = (await response.json().catch(() => null)) as { mint?: unknown; items?: RawVTokenDailyNav[] } | { error?: string } | null;

  if (!response.ok) {
    throw new Error(indexerErrorMessage(payload, `EPIC token daily NAV unavailable (${response.status})`));
  }

  const body = payload as { mint?: unknown; items?: RawVTokenDailyNav[] } | null;
  return {
    mint: rawString(body?.mint ?? input.mint),
    items: (body?.items ?? []).map(normalizeVTokenDailyNav).reverse(),
  };
}

export async function loadCuratorVTokenBalances(input: {
  mint: string;
  limit?: number;
  offset?: number;
  orderBy?: 'id' | 'balance_asc' | 'balance_desc' | 'updated_asc' | 'updated_desc';
}): Promise<CuratorVTokenBalancesResponse> {
  await loadPublicCuratorRuntimeConfig();

  const params = new URLSearchParams();
  params.set('mint', input.mint);
  params.set('limit', String(input.limit ?? 100));
  params.set('offset', String(input.offset ?? 0));
  if (input.orderBy) params.set('orderBy', input.orderBy);

  const response = await fetch(curatorBackendPath(`/api/curator/vtoken/balances?${params.toString()}`), {
    headers: { Accept: 'application/json' },
  });
  const payload = (await response.json().catch(() => null)) as RawPaginatedResponse<RawVTokenBalance> | { error?: string } | null;

  if (!response.ok) {
    throw new Error(indexerErrorMessage(payload, `EPIC token balances unavailable (${response.status})`));
  }

  const page = payload as RawPaginatedResponse<RawVTokenBalance> | null;
  return {
    total: typeof page?.total === 'number' ? page.total : 0,
    limit: typeof page?.limit === 'number' ? page.limit : (input.limit ?? 100),
    offset: typeof page?.offset === 'number' ? page.offset : (input.offset ?? 0),
    items: (page?.items ?? []).map(normalizeVTokenBalance),
  };
}

export async function loadCuratorVTokenTotalSupply(input: { mint: string }): Promise<CuratorVTokenTotalSupply> {
  await loadPublicCuratorRuntimeConfig();

  const params = new URLSearchParams();
  params.set('mint', input.mint);

  const response = await fetch(curatorBackendPath(`/api/curator/vtoken/total-supply?${params.toString()}`), {
    headers: { Accept: 'application/json' },
  });
  const payload = (await response.json().catch(() => null)) as RawVTokenTotalSupply | { error?: string } | null;

  if (!response.ok) {
    throw new Error(indexerErrorMessage(payload, `EPIC token total supply unavailable (${response.status})`));
  }

  return normalizeVTokenTotalSupply((payload ?? {}) as RawVTokenTotalSupply, new Date().toISOString());
}

export async function loadCuratorEmergencyEvents(
  input: {
    vault?: string;
    eventType?: string;
    limit?: number;
    offset?: number;
  } = {}
): Promise<CuratorEmergencyEventsResponse> {
  await loadPublicCuratorRuntimeConfig();

  const params = new URLSearchParams();
  if (input.vault) params.set('vault', input.vault);
  if (input.eventType) params.set('eventType', input.eventType);
  params.set('limit', String(input.limit ?? 20));
  params.set('offset', String(input.offset ?? 0));

  let response: Response;
  try {
    response = await fetch(curatorBackendPath(`/api/curator/vault/emergency-events?${params.toString()}`), {
      headers: { Accept: 'application/json' },
    });
  } catch (error) {
    // Emergency history is informational. A local validator/indexer can be
    // started independently of the curator UI, so do not block the whole
    // management screen when that optional read is temporarily unavailable.
    if (getCuratorNetwork() === 'localnet') {
      return {
        total: 0,
        limit: input.limit ?? 20,
        offset: input.offset ?? 0,
        items: [],
      };
    }
    throw error;
  }
  const payload = (await response.json().catch(() => null)) as RawPaginatedResponse<RawEmergencyEvent> | { error?: string } | null;

  if (!response.ok) {
    if (getCuratorNetwork() === 'localnet' && (response.status === 404 || response.status >= 500)) {
      return {
        total: 0,
        limit: input.limit ?? 20,
        offset: input.offset ?? 0,
        items: [],
      };
    }
    throw new Error(indexerErrorMessage(payload, `Emergency events unavailable (${response.status})`));
  }

  const page = payload as RawPaginatedResponse<RawEmergencyEvent> | null;
  return {
    total: typeof page?.total === 'number' ? page.total : 0,
    limit: typeof page?.limit === 'number' ? page.limit : (input.limit ?? 20),
    offset: typeof page?.offset === 'number' ? page.offset : (input.offset ?? 0),
    items: (page?.items ?? []).map(normalizeEmergencyEvent),
  };
}
