// Merge indexed proposal history with current on-chain lifecycle state.
import { rawNullableString, type RawPaginatedResponse } from './indexer';
import { deriveSnapshotPda, getCuratorVaultAddress } from './addresses';
import { curatorBackendPath, getCuratorNetwork, getConfiguredVaultProgramId, getCuratorRpcUrl, loadPublicCuratorRuntimeConfig } from './runtime';
import type { CuratorProposalState } from '../../app/types';
import { Connection, PublicKey } from '@solana/web3.js';
import type { BN } from '@anchor-lang/core';
import { Buffer } from 'buffer';
import { decodeVaultAccount, isVaultAccount, vaultAccountFilters } from './accounts';

export interface CuratorProposalsResponse {
  total: number;
  limit: number;
  offset: number;
  items: CuratorProposalState[];
}

/** Fields consumed from the indexer's CuratorProposalStateDto in QueryDtos.kt.
 * The curator backend proxies this snake_case JSON without renaming its fields.
 */
interface IndexedCuratorProposal {
  id: string;
  vault: string;
  proposal_type: CuratorProposalState['proposalType'];
  proposal_account: string;
  proposal_id: number;
  investor: string | null;
  status: string;
  batch_snapshot_id: number | null;
  batch_snapshot_account: string | null;
  created_signature: string | null;
  offramped_signature: string | null;
  settled_signature: string | null;
  cancelled_signature: string | null;
  usdc_tx_signature: string | null;
  deposit_usdc_amount_raw: number | null;
  redemption_vtoken_amount_raw: number | null;
  redemption_expected_usdc_raw: number | null;
  offramped_usdc_raw: number | null;
  settled_usdc_raw: number | null;
  settled_vtokens_minted_raw: number | null;
  settled_vtokens_burned_raw: number | null;
  settled_vtoken_price_raw: number | null;
  netted_usdc_raw: number;
  matched_usdc_raw: number;
  on_chain_created_timestamp: string | null;
  on_chain_offramped_timestamp: string | null;
  on_chain_settlement_timestamp: string | null;
  on_chain_cancelled_timestamp: string | null;
  snapshot_sealed_timestamp: string | null;
  snapshot_finalized_timestamp: string | null;
  indexer_created_at: string | null;
  indexer_offramped_at: string | null;
  indexer_settled_at: string | null;
  indexer_cancelled_at: string | null;
  indexer_updated_at: string | null;
}

function proposalFromIndexer(raw: IndexedCuratorProposal): CuratorProposalState {
  if (raw.proposal_type !== 'DEPOSIT' && raw.proposal_type !== 'REDEMPTION') {
    throw new Error(`Unexpected indexed proposal type: ${raw.proposal_type}`);
  }
  if (!raw.proposal_account || !Number.isSafeInteger(raw.proposal_id)) {
    throw new Error('Indexed proposal is missing a valid proposal_account or proposal_id.');
  }
  return {
    id: raw.id,
    vault: raw.vault,
    proposalType: raw.proposal_type,
    proposalAccount: raw.proposal_account,
    proposalId: raw.proposal_id,
    investor: raw.investor ?? '',
    status: raw.status,
    batchSnapshotId: raw.batch_snapshot_id,
    batchSnapshotAccount: raw.batch_snapshot_account,
    createdSignature: raw.created_signature,
    offrampedSignature: raw.offramped_signature,
    settledSignature: raw.settled_signature,
    cancelledSignature: raw.cancelled_signature,
    usdcTxSignature: raw.usdc_tx_signature,
    depositUsdcAmountRaw: rawNullableString(raw.deposit_usdc_amount_raw),
    redemptionVtokenAmountRaw: rawNullableString(raw.redemption_vtoken_amount_raw),
    // Offset vTokens and snapshot existence/sealed flags are read from RPC below.
    redemptionOffsetVtokensRaw: null,
    redemptionExpectedUsdcRaw: rawNullableString(raw.redemption_expected_usdc_raw),
    offrampedUsdcRaw: rawNullableString(raw.offramped_usdc_raw),
    settledUsdcRaw: rawNullableString(raw.settled_usdc_raw),
    settledVtokensMintedRaw: rawNullableString(raw.settled_vtokens_minted_raw),
    settledVtokensBurnedRaw: rawNullableString(raw.settled_vtokens_burned_raw),
    settledVtokenPriceRaw: rawNullableString(raw.settled_vtoken_price_raw),
    nettedUsdcRaw: String(raw.netted_usdc_raw),
    matchedUsdcRaw: String(raw.matched_usdc_raw),
    onChainCreatedTimestamp: raw.on_chain_created_timestamp,
    onChainOfframpedTimestamp: raw.on_chain_offramped_timestamp,
    onChainSettlementTimestamp: raw.on_chain_settlement_timestamp,
    onChainCancelledTimestamp: raw.on_chain_cancelled_timestamp,
    snapshotSealedTimestamp: raw.snapshot_sealed_timestamp,
    snapshotSealed: raw.snapshot_sealed_timestamp ? true : undefined,
    snapshotFinalizedTimestamp: raw.snapshot_finalized_timestamp,
    indexerCreatedAt: raw.indexer_created_at,
    indexerOfframpedAt: raw.indexer_offramped_at,
    indexerSettledAt: raw.indexer_settled_at,
    indexerCancelledAt: raw.indexer_cancelled_at,
    indexerUpdatedAt: raw.indexer_updated_at,
  };
}

function localTimestamp(value: BN): string | null {
  const seconds = Number(value.toString());
  if (seconds <= 0) return null;
  const milliseconds = seconds * 1_000;
  return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : null;
}

function localSnapshotSealed(account: { data: Buffer }, proposalType: CuratorProposalState['proposalType']): boolean | undefined {
  try {
    const name = proposalType === 'DEPOSIT' ? 'depositSnapshot' : 'redemptionSnapshot';
    return decodeVaultAccount(name, Buffer.from(account.data)).sealed;
  } catch {
    return undefined;
  }
}

function localProposalFromAccount(account: { pubkey: PublicKey; account: { data: Buffer } }, vault: string): CuratorProposalState | null {
  const data = Buffer.from(account.account.data);

  const deposit = isVaultAccount('investmentProposal', data) ? decodeVaultAccount('investmentProposal', data) : null;
  const redemption = isVaultAccount('redemptionProposal', data) ? decodeVaultAccount('redemptionProposal', data) : null;
  const proposal = deposit ?? redemption;
  if (!proposal || proposal.vault.toBase58() !== vault) return null;

  const isDeposit = deposit !== null;
  const investor = proposal.investor.toBase58();
  const proposalId = Number(proposal.proposalId.toString());
  // Accepted means the subscription was off-ramped and awaits settlement.
  const status = 'accepted' in proposal.status ? 'OFFRAMPED' : Object.keys(proposal.status)[0].toUpperCase();
  const createdAt = localTimestamp(proposal.createdAt);
  const updatedAt = localTimestamp(proposal.updatedAt);
  const depositUsdcAmountRaw = deposit?.stablecoinAmount.toString() ?? null;
  const redemptionVtokenAmountRaw = redemption?.vtokenAmount.toString() ?? null;
  const redemptionOffsetVtokensRaw = redemption?.offsetVtokens.toString() ?? null;
  const redemptionExpectedUsdcRaw = redemption?.expectedStablecoinAmount.toString() ?? null;
  const nettedUsdcRaw = deposit?.nettedStablecoin.toString() ?? '0';
  // Matched USDC needs indexed history; the account only tracks offset vTokens.
  const matchedUsdcRaw = '0';
  const snapshotId = proposal.snapshotId === null ? null : Number(proposal.snapshotId.toString());

  const snapshotAccount = snapshotId === null ? null : deriveSnapshotPda(isDeposit ? 'deposit' : 'redemption', BigInt(snapshotId));

  return {
    id: `local:${account.pubkey.toBase58()}`,
    vault,
    proposalType: isDeposit ? 'DEPOSIT' : 'REDEMPTION',
    proposalAccount: account.pubkey.toBase58(),
    proposalId,
    investor,
    status,
    batchSnapshotId: snapshotId,
    batchSnapshotAccount: snapshotAccount,
    createdSignature: null,
    offrampedSignature: null,
    settledSignature: null,
    cancelledSignature: null,
    usdcTxSignature: null,
    depositUsdcAmountRaw,
    redemptionVtokenAmountRaw,
    redemptionOffsetVtokensRaw,
    redemptionExpectedUsdcRaw,
    offrampedUsdcRaw: null,
    settledUsdcRaw: null,
    settledVtokensMintedRaw: null,
    settledVtokensBurnedRaw: null,
    settledVtokenPriceRaw: null,
    nettedUsdcRaw,
    matchedUsdcRaw,
    onChainCreatedTimestamp: createdAt,
    onChainOfframpedTimestamp: status === 'OFFRAMPED' ? updatedAt : null,
    onChainSettlementTimestamp: status === 'SETTLED' ? updatedAt : null,
    onChainCancelledTimestamp: status === 'CANCELLED' ? updatedAt : null,
    snapshotSealedTimestamp: null,
    snapshotSealed: undefined,
    snapshotFinalizedTimestamp: null,
    indexerCreatedAt: null,
    indexerOfframpedAt: null,
    indexerSettledAt: null,
    indexerCancelledAt: null,
    indexerUpdatedAt: null,
  };
}

async function loadOnChainProposals(
  input: {
    status?: string;
    proposalType?: 'DEPOSIT' | 'REDEMPTION';
    vault?: string;
    investor?: string;
    limit?: number;
    offset?: number;
  } = {}
): Promise<CuratorProposalsResponse> {
  const rpcUrl = getCuratorRpcUrl();
  const programId = getConfiguredVaultProgramId();
  const vault = input.vault || getCuratorVaultAddress();
  const connection = new Connection(rpcUrl, 'confirmed');
  const accountTypes =
    input.proposalType === 'DEPOSIT'
      ? (['investmentProposal'] as const)
      : input.proposalType === 'REDEMPTION'
        ? (['redemptionProposal'] as const)
        : (['investmentProposal', 'redemptionProposal'] as const);
  const accounts = (
    await Promise.all(
      accountTypes.map((name) =>
        connection.getProgramAccounts(new PublicKey(programId), {
          commitment: 'confirmed',
          filters: vaultAccountFilters(name, vault),
        })
      )
    )
  ).flat();
  const normalizedStatus = input.status?.trim().toUpperCase();
  const normalizedInvestor = input.investor?.trim();
  const proposals = accounts
    .map((account) => localProposalFromAccount(account, vault))
    .filter((proposal): proposal is CuratorProposalState => Boolean(proposal))
    .filter((proposal) => !input.proposalType || proposal.proposalType === input.proposalType)
    .filter((proposal) => !normalizedInvestor || proposal.investor === normalizedInvestor);

  const snapshotAddresses = [...new Set(proposals.map((proposal) => proposal.batchSnapshotAccount).filter((address): address is string => Boolean(address)))];
  const snapshotAccounts = snapshotAddresses.length
    ? await connection.getMultipleAccountsInfo(
        snapshotAddresses.map((address) => new PublicKey(address)),
        'confirmed'
      )
    : [];
  const snapshotSealedByAddress = new Map<string, boolean>();
  const snapshotExistsByAddress = new Map<string, boolean>();
  snapshotAddresses.forEach((address, index) => {
    snapshotExistsByAddress.set(address, Boolean(snapshotAccounts[index]));
    const proposal = proposals.find((candidate) => candidate.batchSnapshotAccount === address);
    const sealed = proposal && snapshotAccounts[index] ? localSnapshotSealed(snapshotAccounts[index], proposal.proposalType) : undefined;
    if (sealed !== undefined) snapshotSealedByAddress.set(address, sealed);
  });

  const items = proposals
    .map((proposal) => ({
      ...proposal,
      snapshotExists: proposal.batchSnapshotAccount ? snapshotExistsByAddress.get(proposal.batchSnapshotAccount) : undefined,
      snapshotSealed: proposal.batchSnapshotAccount
        ? (snapshotSealedByAddress.get(proposal.batchSnapshotAccount) ?? proposal.snapshotSealed)
        : proposal.snapshotSealed,
    }))
    .filter((proposal) => !normalizedStatus || proposal.status === normalizedStatus)
    .sort((left, right) => right.proposalId - left.proposalId);
  const offset = input.offset ?? 0;
  const limit = input.limit ?? 100;

  return {
    total: items.length,
    limit,
    offset,
    items: items.slice(offset, offset + limit),
  };
}

async function mergeOnChainProposals(
  indexedItems: CuratorProposalState[],
  input: {
    status?: string;
    proposalType?: 'DEPOSIT' | 'REDEMPTION';
    vault?: string;
    investor?: string;
    limit?: number;
    offset?: number;
  }
): Promise<CuratorProposalsResponse> {
  try {
    // The indexer carries signatures and derived timestamps, while RPC is the
    // authoritative source for current proposal status, snapshot membership,
    // and whether a snapshot is sealed. Merge both so a deployed UI remains
    // usable while the indexer catches up with a confirmed transaction.
    const onChain = await loadOnChainProposals({
      ...input,
      // Read every on-chain lifecycle state before applying the requested
      // queue filter. Otherwise a stale indexer row whose proposal is already
      // processed cannot be matched and incorrectly reappears as pending.
      status: undefined,
      limit: 10_000,
      offset: 0,
    });
    const merged = new Map<string, CuratorProposalState>();
    for (const proposal of onChain.items) merged.set(proposal.proposalAccount, proposal);
    for (const proposal of indexedItems) {
      const existing = merged.get(proposal.proposalAccount);
      if (!existing && getCuratorNetwork() === 'localnet') continue;
      merged.set(
        proposal.proposalAccount,
        existing
          ? {
              ...existing,
              ...proposal,
              // RPC is authoritative for mutable lifecycle fields. Preserve
              // indexer-only signatures, amounts, and timestamps when present.
              status: existing.status || proposal.status,
              batchSnapshotId: existing.batchSnapshotId ?? proposal.batchSnapshotId,
              batchSnapshotAccount: existing.batchSnapshotAccount ?? proposal.batchSnapshotAccount,
              redemptionOffsetVtokensRaw: existing.redemptionOffsetVtokensRaw ?? proposal.redemptionOffsetVtokensRaw,
              snapshotSealed: existing.snapshotSealed ?? proposal.snapshotSealed,
              snapshotExists: existing.snapshotExists ?? proposal.snapshotExists,
              snapshotSealedTimestamp: existing.snapshotSealedTimestamp ?? proposal.snapshotSealedTimestamp,
              snapshotFinalizedTimestamp: existing.snapshotFinalizedTimestamp ?? proposal.snapshotFinalizedTimestamp,
              onChainCreatedTimestamp: existing.onChainCreatedTimestamp ?? proposal.onChainCreatedTimestamp,
              onChainOfframpedTimestamp: existing.onChainOfframpedTimestamp ?? proposal.onChainOfframpedTimestamp,
              onChainSettlementTimestamp: existing.onChainSettlementTimestamp ?? proposal.onChainSettlementTimestamp,
              onChainCancelledTimestamp: existing.onChainCancelledTimestamp ?? proposal.onChainCancelledTimestamp,
            }
          : proposal
      );
    }

    const items = [...merged.values()].sort((left, right) => right.proposalId - left.proposalId);
    const offset = input.offset ?? 0;
    const limit = input.limit ?? 100;
    return {
      total: items.length,
      limit,
      offset,
      items: items.slice(offset, offset + limit),
    };
  } catch {
    return {
      total: indexedItems.length,
      limit: input.limit ?? 100,
      offset: input.offset ?? 0,
      items: indexedItems,
    };
  }
}

export async function loadCuratorProposals(
  input: {
    status?: string;
    proposalType?: 'DEPOSIT' | 'REDEMPTION';
    vault?: string;
    investor?: string;
    limit?: number;
    offset?: number;
  } = {}
): Promise<CuratorProposalsResponse> {
  await loadPublicCuratorRuntimeConfig();

  const params = new URLSearchParams();
  if (input.status) params.set('status', input.status);
  if (input.proposalType) params.set('proposalType', input.proposalType);
  if (input.vault) params.set('vault', input.vault);
  if (input.investor) params.set('investor', input.investor);
  params.set('limit', String(input.limit ?? 100));
  params.set('offset', String(input.offset ?? 0));

  try {
    const response = await fetch(curatorBackendPath(`/api/curator/proposals?${params.toString()}`), {
      headers: { Accept: 'application/json' },
    });
    const payload = (await response.json().catch(() => null)) as RawPaginatedResponse<IndexedCuratorProposal> | { error?: string } | null;

    if (!response.ok) {
      const message = payload && 'error' in payload && payload.error ? payload.error : `Curator proposals unavailable (${response.status})`;
      throw new Error(message);
    }

    const page = payload as RawPaginatedResponse<IndexedCuratorProposal> | null;
    const indexedItems = (page?.items ?? []).map(proposalFromIndexer);
    return mergeOnChainProposals(indexedItems, input);
  } catch (error) {
    try {
      return await loadOnChainProposals(input);
    } catch {
      throw error;
    }
  }
}
