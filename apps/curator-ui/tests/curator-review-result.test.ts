import { describe, expect, it } from 'vitest';

import { resultForThisReview } from '../src/curator/components/reviewResult';
import type { CuratorContractSimulation } from '../src/app/types';

function simulation(overrides: Partial<CuratorContractSimulation> = {}): CuratorContractSimulation {
  return {
    id: 'sim-pause-1',
    createdAt: '2026-10-07T09:00:00.000Z',
    operation: 'pause-vault',
    instructionName: 'pause',
    label: 'Pause investor flows',
    status: 'ready',
    network: 'devnet',
    rpcUrl: 'https://rpc.test',
    programId: 'Vau1t11111111111111111111111111111111111111',
    vaultId: '1',
    vaultPda: 'Pda11111111111111111111111111111111111111111',
    discriminator: [3],
    accounts: [],
    args: [],
    authorization: {
      mode: 'rbac-pda',
      authority: 'Auth1111111111111111111111111111111111111111',
      executor: 'Exec1111111111111111111111111111111111111111',
      threshold: '1',
      timelock: 'none',
      approvals: [],
      notes: [],
    },
    steps: [],
    warnings: [],
    backendStatus: 'error',
    backendMessage: 'Curator service rejected the operation check (404)',
    ...overrides,
  };
}

const PAUSE = { instructionName: 'pause', operation: 'pause-vault' };

describe('resultForThisReview', () => {
  it('shows a result produced by this review', () => {
    const last = simulation();

    expect(resultForThisReview(last, PAUSE, true)).toBe(last);
  });

  /**
   * AC: reopening a review starts clean. `lastSimulation` is persisted, so without this
   * an abandoned attempt's error reads as the current state of a fresh action.
   */
  it('hides a persisted result from a review that has not been checked', () => {
    expect(resultForThisReview(simulation(), PAUSE, false)).toBeUndefined();
  });

  it('hides a result belonging to another instruction', () => {
    const last = simulation({ instructionName: 'resume', operation: 'resume-vault' });

    expect(resultForThisReview(last, PAUSE, true)).toBeUndefined();
  });

  /**
   * The guided create/add/seal action and the standalone create action share an
   * instruction name, so the operation has to match too.
   */
  it('hides a result from another operation on the same instruction', () => {
    const last = simulation({
      instructionName: 'create_deposit_snapshot',
      operation: 'create-and-add-deposit-snapshot',
    });

    expect(
      resultForThisReview(
        last,
        {
          instructionName: 'create_deposit_snapshot',
          operation: 'create-deposit-snapshot',
        },
        true
      )
    ).toBeUndefined();
  });

  it('has nothing to show when no check has ever run', () => {
    expect(resultForThisReview(undefined, PAUSE, true)).toBeUndefined();
  });
});
