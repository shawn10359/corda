import { describe, expect, it, vi } from 'vitest';
import type { CuratorContractSimulation } from '../src/app/types';
import { createSubmissionGuard, transactionSubmissionKeys } from '../src/curator/components/transactionSubmission';

function simulation(overrides: Partial<CuratorContractSimulation> = {}): CuratorContractSimulation {
  return {
    id: '1',
    createdAt: '',
    operation: 'settle-investment',
    instructionName: 'settle_investment',
    label: 'Mint',
    status: 'ready',
    network: 'devnet',
    rpcUrl: 'https://api.devnet.solana.com',
    programId: 'program',
    vaultId: '1',
    vaultPda: 'vault',
    discriminator: [12],
    steps: [],
    warnings: [],
    accounts: [
      { index: 0, name: 'proposal', address: 'proposal-1', signer: false, writable: true, optional: false, source: 'indexer', actor: 'investor', notes: [] },
    ],
    args: [{ name: 'investor_vtokens', type: 'u64', value: '1000000', source: 'input' }],
    authorization: { mode: 'rbac-pda', authority: 'authority', executor: 'wallet', threshold: '1 of 1', timelock: 'none', approvals: [], notes: [] },
    ...overrides,
  };
}

describe('pending curator submissions', () => {
  it('blocks double clicks and a second panel for the same request', () => {
    const guard = createSubmissionGuard();
    const keys = transactionSubmissionKeys(simulation(), 'wallet');
    const release = guard.acquire(keys);
    expect(release).not.toBeNull();
    expect(guard.isPending(keys)).toBe(true);
    expect(guard.acquire([...keys])).toBeNull();
    release!();
    expect(guard.isPending(keys)).toBe(false);
    expect(guard.acquire(keys)).not.toBeNull();
  });

  it('keeps a pending proposal locked across amount, signer and action changes', () => {
    const keys = transactionSubmissionKeys(simulation(), 'wallet');
    const changed = simulation({
      instructionName: 'transfer_to_tokenizer',
      args: [{ name: 'investor_vtokens', type: 'u64', value: '2000000', source: 'input' }],
    });
    expect(transactionSubmissionKeys(changed, 'other-wallet')).toEqual(keys);
  });

  it('blocks overlapping batch selections without locking unrelated requests', () => {
    const guard = createSubmissionGuard();
    const keys = (proposals: string[]) => transactionSubmissionKeys(simulation({ batchProposalAddresses: proposals }), 'wallet');
    guard.acquire(keys(['proposal-1', 'proposal-2']));
    expect(guard.acquire(keys(['proposal-2', 'proposal-3']))).toBeNull();
    expect(guard.isPending(keys(['proposal-3']))).toBe(false);
    expect(guard.acquire(keys(['proposal-3']))).not.toBeNull();
  });

  it('separates vaults and networks', () => {
    const base = transactionSubmissionKeys(simulation(), 'wallet');
    expect(transactionSubmissionKeys(simulation({ vaultPda: 'other-vault' }), 'wallet')).not.toEqual(base);
    expect(transactionSubmissionKeys(simulation({ rpcUrl: 'http://localhost:8899' }), 'wallet')).not.toEqual(base);
  });

  it('still protects actions with no proposal account', () => {
    const guard = createSubmissionGuard();
    const keys = transactionSubmissionKeys(simulation({ accounts: [] }), 'wallet');
    expect(keys).toHaveLength(1);
    guard.acquire(keys);
    expect(guard.acquire(keys)).toBeNull();
  });

  it('makes release idempotent so a stale callback cannot unlock a newer attempt', () => {
    const guard = createSubmissionGuard();
    const firstRelease = guard.acquire(['proposal'])!;
    firstRelease();
    const nextRelease = guard.acquire(['proposal'])!;
    firstRelease();
    expect(guard.isPending(['proposal'])).toBe(true);
    nextRelease();
    expect(guard.isPending(['proposal'])).toBe(false);
  });

  it('notifies mounted panels and stops notifying unmounted subscribers', () => {
    const guard = createSubmissionGuard();
    const listener = vi.fn();
    const unsubscribe = guard.subscribe(listener);
    const release = guard.acquire(['proposal'])!;
    expect(listener).toHaveBeenCalledTimes(1);
    guard.acquire(['proposal']);
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    release();
    expect(listener).toHaveBeenCalledTimes(1);
  });
});
