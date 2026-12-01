import { describe, expect, it } from 'vitest';
import type { CuratorContractSimulation } from '../src/app/types';
import {
  approvalProviderName,
  transactionContextKey,
  transactionOutcome,
  transactionStepIsActive,
  transactionStepStatusLabel,
  type TransactionStepState,
} from '../src/curator/components/transactionFeedback';

function simulation(overrides: Partial<CuratorContractSimulation> = {}): CuratorContractSimulation {
  return {
    id: 'review-1',
    createdAt: '2026-09-10T10:00:00Z',
    operation: 'settle-investment',
    instructionName: 'settle_investment',
    label: 'Mint EPIC',
    status: 'ready',
    network: 'devnet',
    rpcUrl: 'https://api.devnet.solana.com',
    programId: 'program',
    vaultId: '1',
    vaultPda: 'vault',
    discriminator: [1],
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

function step(status: TransactionStepState['status']): TransactionStepState {
  return { label: 'Mint EPIC', description: '', status };
}

describe('custodial approval feedback', () => {
  it('identifies DFNS approval without presenting the on-chain signer threshold as an approval count', () => {
    const review = simulation();
    expect(review.authorization.threshold).toBe('1 of 1');
    expect(transactionStepStatusLabel('awaiting-approval', approvalProviderName('WalletConnect'))).toBe('Awaiting DFNS approval');
    expect(transactionStepIsActive(step('awaiting-approval'))).toBe(true);
    expect(transactionOutcome([step('awaiting-approval')])).toBe('notice');
  });

  it('uses the connected wallet name for other signing providers', () => {
    expect(transactionStepStatusLabel('awaiting-approval', approvalProviderName('Phantom'))).toBe('Awaiting Phantom approval');
  });

  it.each(['signed', 'refreshing-prices', 'submitting', 'confirming'] as const)('does not report %s as a confirmed transaction', (status) => {
    expect(transactionOutcome([step(status)])).toBe('notice');
    expect(transactionStepIsActive(step(status))).toBe(true);
  });

  it('requires every transaction to confirm before reporting batch success', () => {
    expect(transactionOutcome(null)).toBe('notice');
    expect(transactionOutcome([])).toBe('notice');
    expect(transactionOutcome([step('confirmed'), step('pending')])).toBe('notice');
    expect(transactionOutcome([step('confirmed'), step('confirmed')])).toBe('confirmed');
  });

  it('keeps partial failure and uncertain submission distinct from success', () => {
    expect(transactionOutcome([step('confirmed'), step('failed')])).toBe('failed');
    expect(transactionOutcome([step('confirmed'), step('unknown')])).toBe('unknown');
    expect(transactionStepIsActive(step('unknown'))).toBe(false);
    expect(transactionStepIsActive(step('failed'))).toBe(false);
  });
});

describe('transaction feedback across refreshes', () => {
  it('keeps the same context when loaders recreate review metadata or permission status', () => {
    const before = simulation();
    const refreshed = simulation({
      id: 'review-2',
      createdAt: '2026-09-10T10:05:00Z',
      label: 'Updated label',
      warnings: ['Updated permission check'],
      status: 'warning',
      backendStatus: 'accepted',
      authorization: { ...before.authorization, notes: ['Refreshed'], threshold: '2 of 2' },
    });
    expect(transactionContextKey(refreshed, 'wallet')).toBe(transactionContextKey(before, 'wallet'));
  });

  it.each([
    ['amount', { args: [{ name: 'investor_vtokens', type: 'u64', value: '2000000', source: 'input' }] }],
    ['batch', { batchProposalAddresses: ['proposal-2'] }],
    ['vault', { vaultPda: 'other-vault' }],
    ['program', { programId: 'other-program' }],
    ['RPC endpoint', { rpcUrl: 'http://localhost:8899' }],
    ['operation', { operation: 'transfer-to-tokenizer' }],
    ['instruction', { instructionName: 'transfer_to_tokenizer' }],
    ['proposal', { accounts: [{ ...simulation().accounts[0], address: 'proposal-2' }] }],
  ] satisfies Array<[string, Partial<CuratorContractSimulation>]>)('invalidates old feedback when the %s changes', (_label, overrides) => {
    expect(transactionContextKey(simulation(overrides), 'wallet')).not.toBe(transactionContextKey(simulation(), 'wallet'));
  });

  it('invalidates feedback when the signing wallet changes', () => {
    expect(transactionContextKey(simulation(), 'other-wallet')).not.toBe(transactionContextKey(simulation(), 'wallet'));
  });
});
