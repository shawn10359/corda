// Prepare transactions and refresh execution prerequisites through the curator backend.
import type { LiveRbacState } from './rbacState';
import { backendPrepareRequest } from './transactionRequests';
import { toProposalStage, type BackendSquadsProposal, type SquadsProposalRef, type SquadsProposalStage } from './squadsProposal';
import { getCuratorBackendUrl, getSquadsConfig } from './contracts/runtime';
import type { CuratorContractSimulation } from '../app/types';

// RBAC admin operations (permission grants, admin rotation, rent destination) are
// out-of-band: they are signed by the admin key from the deployment scripts, never
// from this UI or the curator backend.
export type RealCuratorActionKind = 'execute-proxy';

export interface PreparedCuratorTransaction {
  action: RealCuratorActionKind;
  label: string;
  description: string;
  transaction: Uint8Array;
  steps?: PreparedCuratorTransactionStep[];
  /**
   * The vault reads the oracle while executing this transaction, so the price
   * feed has to be refreshed before it is submitted — not when it was prepared.
   * Decided by the backend from the instruction, not by this client.
   */
  priceSensitive: boolean;
  /**
   * Where the proposal this transaction opens can be found, when the operation is
   * routed through a multisig. Absent for every directly-signed operation.
   */
  squadsProposal?: SquadsProposalRef;
  /**
   * When this transaction stops being landable, in unix seconds on the chain's clock.
   * A durable-nonce transaction has no blockhash expiry, so this is the only thing
   * that distinguishes one that is merely slow from one that can never arrive.
   */
  expiresAt: number | null;
}

/**
 * The proposal's stage, or null while the indexer has yet to see it.
 *
 * Null is expected right after submitting: the transaction has landed but the
 * indexer has not caught up, which is a wait rather than a failure. So is a
 * proposal this deployment never opened.
 */
export async function fetchSquadsProposalStage(multisig: string, transactionIndex: string): Promise<SquadsProposalStage | null> {
  const query = new URLSearchParams({ multisig, transaction_index: transactionIndex });
  const response = await fetch(`${getCuratorBackendUrl()}/api/curator/squads/proposal?${query}`, {
    headers: { Accept: 'application/json' },
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`Could not read the proposal's status (${response.status}).`);
  }
  return toProposalStage((await response.json()) as BackendSquadsProposal);
}

export interface PreparedCuratorTransactionStep {
  label: string;
  description: string;
  transaction: Uint8Array;
}

export async function prepareRealCuratorTransaction(
  walletAddress: string,
  simulation: CuratorContractSimulation,
  liveState: LiveRbacState
): Promise<PreparedCuratorTransaction> {
  if (liveState.nextAction === 'unavailable') {
    throw new Error(liveState.reason);
  }

  // Under a multisig the grant is held by the vault PDA, which nobody connects a
  // wallet as — the connected wallet is the proposer, and it signs the proposal rather
  // than the operation. Comparing the two here would refuse every Squads-routed
  // operation before it was built.
  const squads = getSquadsConfig(simulation.instructionName);
  if (squads) {
    // Config says this instruction is proposed; chain says who may execute it. They
    // disagreeing is a misconfigured deployment, and falling through to direct
    // signing would ask for a signature from a PDA instead of saying so.
    if (liveState.vaultAuthority.permission !== squads.vault) {
      throw new Error(
        `This operation is configured to be proposed to multisig ${squads.multisig}, but it is granted ` +
          `to ${liveState.vaultAuthority.permission} rather than that multisig's vault ${squads.vault}.`
      );
    }
    if (walletAddress !== squads.proposer) {
      throw new Error(`This operation is proposed to the multisig and requires the proposer ${squads.proposer}.`);
    }
  } else if (liveState.vaultAuthority.permission !== walletAddress) {
    throw new Error(`This operation requires the granted signer ${liveState.vaultAuthority.permission}.`);
  }

  const prepared = await requestBackendPreparedTransaction(walletAddress, simulation);
  return {
    action: prepared.action,
    label: prepared.label,
    description: prepared.description,
    transaction: base64ToBytes(prepared.transaction),
    steps: prepared.steps?.map((step) => ({
      label: step.label,
      description: step.description,
      transaction: base64ToBytes(step.transaction),
    })),
    // Absent from an older backend: treat that as price-sensitive so a deployment
    // mismatch costs a redundant refresh rather than a stale price.
    priceSensitive: prepared.priceSensitive ?? true,
    squadsProposal: prepared.squadsProposal,
    expiresAt: prepared.expiresAt ?? null,
  };
}

interface BackendPreparedTransaction {
  action: RealCuratorActionKind;
  label: string;
  description: string;
  transaction: string;
  priceSensitive?: boolean;
  squadsProposal?: SquadsProposalRef;
  expiresAt?: number;
  steps?: Array<{
    label: string;
    description: string;
    transaction: string;
  }>;
}

/**
 * One feed the backend tried to refresh. `alreadyFresh` means the wrapper held a
 * report at least as new as the one pulled and rejected the push — the cached
 * price is current, so it counts the same as `refreshed` to a caller about to
 * submit.
 */
export interface FeedRefresh {
  status: 'refreshed' | 'alreadyFresh' | 'skipped';
  feed: string;
  wrapperConfig: string;
  signature?: string;
  reason?: string;
}

/**
 * Pull a current Chainlink report into the vault's price feeds.
 *
 * Called between a custody wallet returning its signature and the signed
 * transaction being submitted: the vault prices through a CPI at execution time
 * and rejects a feed older than its staleness threshold, so an approval that took
 * hours would otherwise leave the transaction unlandable.
 */
export async function refreshOraclePrices(): Promise<FeedRefresh[] | null> {
  const response = await fetch(`${getCuratorBackendUrl()}/api/curator/oracle/refresh`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
  });

  // 503 is the backend saying this deployment has no Chainlink credentials, which
  // is every environment whose wrappers are not stream caches. That is not a
  // failed refresh, and treating it as one would block the operations this exists
  // to help — they submitted fine before the endpoint existed and still should.
  // `null` says "there was nothing to refresh" so the caller can carry on.
  //
  // Anything else is a refresh that was configured and did not work: the report
  // could not be fetched, or the push did not land. That stays fatal, because
  // submitting anyway is exactly the stale-price case the refresh prevents.
  if (response.status === 503) return null;

  const payload = (await response.json().catch(() => null)) as { feeds?: FeedRefresh[]; message?: string; detail?: string } | null;
  if (!response.ok) {
    throw new Error(backendErrorMessage(payload, `Curator backend could not refresh the oracle prices (${response.status}).`));
  }
  return payload?.feeds ?? [];
}

/**
 * Keeps `message` ahead of `detail`, and both. PrivyTransactionPanel picks the red failure banner
 * by matching keywords against this string, and only `message` is guaranteed to carry one —
 * returning `detail` alone renders a failed transaction as a green success.
 */
function backendErrorMessage(payload: { message?: string; detail?: string } | null, fallback: string): string {
  const message = payload?.message?.trim();
  const detail = payload?.detail?.trim();
  if (message && detail) return `${message}: ${detail}`;
  return message || detail || fallback;
}

function base64ToBytes(value: string) {
  const binary = window.atob(value);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) {
    bytes[index] = binary.charCodeAt(index);
  }
  return bytes;
}

async function requestBackendPreparedTransaction(walletAddress: string, simulation: CuratorContractSimulation): Promise<BackendPreparedTransaction> {
  const prepareRequest = backendPrepareRequest(walletAddress, simulation);
  const response = await fetch(`${getCuratorBackendUrl()}/api/curator/transactions/${prepareRequest.endpoint}/prepare`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-curator-address': walletAddress,
    },
    body: JSON.stringify(prepareRequest.body),
  });
  const payload = (await response.json().catch(() => null)) as BackendPreparedTransaction | { message?: string; detail?: string } | null;
  if (!response.ok) {
    throw new Error(
      backendErrorMessage(payload as { message?: string; detail?: string } | null, `Curator backend could not prepare the transaction (${response.status}).`)
    );
  }
  if (!payload || !('transaction' in payload)) {
    throw new Error('Curator backend returned an invalid transaction payload.');
  }
  return payload;
}
