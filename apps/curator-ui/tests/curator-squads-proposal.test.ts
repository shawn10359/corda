import { describe, expect, it } from 'vitest';

import { toProposalStage, type BackendSquadsProposal, type SquadsProposalRef } from '../src/chain/squadsProposal';
import { stageStates, statusChipLabel } from '../src/curator/components/squadsProposalView';

/**
 * What a curator sees for a multisig-routed operation, at each stage a proposal passes through.
 *
 * Every case starts from what the API returns after reading the accounts and asks what the page
 * would render. Signing opens a proposal; the operation runs later, when other people approve and
 * execute it, and these are the states in between.
 */

const proposal: SquadsProposalRef = {
  multisig: 'Mu1tisig',
  vaultIndex: 0,
  transactionIndex: '7',
  proposal: 'Propos41',
  threshold: 2,
};

function payload(
  state: Partial<NonNullable<BackendSquadsProposal['state']>> | null = {},
  overrides: Partial<BackendSquadsProposal> = {}
): BackendSquadsProposal {
  return {
    multisig: 'Mu1tisig',
    transactionIndex: '7',
    proposal: 'Propos41',
    threshold: 2,
    state: state === null ? undefined : { status: 'ACTIVE', approvals: 0, rejections: 0, ...state },
    ...overrides,
  };
}

const labels = (stage: ReturnType<typeof toProposalStage> | null) => stageStates(proposal, stage).map((entry) => [entry.label, entry.state]);

describe("a proposal's stages as the page renders them", () => {
  it('shows the operation as proposed, not done, once the transaction lands', () => {
    // The whole point: the transaction landed, but the curator operation has not run.
    const stage = toProposalStage(payload());

    expect(labels(stage)).toEqual([
      ['Proposed', 'done'],
      ['Approved', 'active'],
      ['Executed', 'pending'],
    ]);
    expect(statusChipLabel(stage, false)).toBe('0 of 2 approvals');
  });

  it('waits while approvals are short of the threshold', () => {
    const stage = toProposalStage(payload({ approvals: 1 }));

    expect(labels(stage)).toEqual([
      ['Proposed', 'done'],
      ['Approved', 'active'],
      ['Executed', 'pending'],
    ]);
    expect(statusChipLabel(stage, false)).toBe('1 of 2 approvals');
  });

  it('reports ready to execute once the multisig says APPROVED', () => {
    // APPROVED exists only on the proposal account — no instruction announces a threshold
    // being met — so this is the state that only a chain read can produce.
    const stage = toProposalStage(payload({ status: 'APPROVED', approvals: 2 }));

    expect(labels(stage)).toEqual([
      ['Proposed', 'done'],
      ['Approved', 'done'],
      ['Executed', 'active'],
    ]);
    expect(statusChipLabel(stage, false)).toBe('Ready to execute');
  });

  it('shows the operation as executed only once it has been', () => {
    const stage = toProposalStage(payload({ status: 'EXECUTED', approvals: 2 }));

    expect(labels(stage)).toEqual([
      ['Proposed', 'done'],
      ['Approved', 'done'],
      ['Executed', 'done'],
    ]);
    expect(statusChipLabel(stage, false)).toBe('Executed');
  });

  it('stops a dead proposal rather than leaving it waiting for ever', () => {
    for (const [status, chip] of [
      ['REJECTED', 'Rejected'],
      ['CANCELLED', 'Cancelled'],
    ] as const) {
      const stage = toProposalStage(payload({ status, approvals: 1 }));

      expect(labels(stage)).toEqual([
        ['Proposed', 'done'],
        ['Approved', 'abandoned'],
        ['Executed', 'abandoned'],
      ]);
      expect(stageStates(proposal, stage)[2].detail).toBe('Will not execute.');
      expect(statusChipLabel(stage, false)).toBe(chip);
    }
  });
});

describe('states that would mislead if they were rendered as success', () => {
  it('reads an unknown status as still open, never as executed', () => {
    // A status this build does not know must not be shown as a finished operation:
    // reporting a curator operation as complete when it has not run is what loses one.
    const stage = toProposalStage(payload({ status: 'SOMETHING_NEW', approvals: 2 }));

    expect(stage.status).toBe('ACTIVE');
    expect(labels(stage)[2]).toEqual(['Executed', 'active']);
  });

  it('says nothing is on chain when no proposal account was found', () => {
    // Either the transaction has not landed, or the account was closed after execution.
    // Neither is a state, so the page must not render one.
    const stage = toProposalStage(payload(null));

    expect(stage.onChain).toBe(false);
    expect(stage.status).toBe('ACTIVE');
    expect(labels(stage)[0]).toEqual(['Proposed', 'active']);
  });

  it('marks the threshold met from the count alone', () => {
    // The account is authoritative when it says APPROVED, but a count that has reached the
    // threshold means the same thing and must read the same way.
    const stage = toProposalStage(payload({ status: 'ACTIVE', approvals: 2 }));

    expect(labels(stage)).toEqual([
      ['Proposed', 'done'],
      ['Approved', 'done'],
      ['Executed', 'active'],
    ]);
  });

  it('says it is loading before the first read comes back', () => {
    expect(statusChipLabel(null, true)).toBe('Indexing');
    expect(labels(null)).toEqual([
      ['Proposed', 'active'],
      ['Approved', 'pending'],
      ['Executed', 'pending'],
    ]);
  });

  it('shows a count without inventing a total it was never told', () => {
    const stage = toProposalStage(payload({ approvals: 1 }, { threshold: undefined }));

    expect(statusChipLabel(stage, false)).toBe('1 of ? approvals');
  });
});

describe('the payload the API returns', () => {
  it("maps the backend's response onto what the page reads", () => {
    const stage = toProposalStage(payload({ status: 'EXECUTING', approvals: 2 }));

    expect(stage).toEqual({
      multisig: 'Mu1tisig',
      transactionIndex: '7',
      proposalAccount: 'Propos41',
      status: 'EXECUTING',
      onChain: true,
      approvals: 2,
      threshold: 2,
    });
  });

  it('treats a u64 transaction index as a string', () => {
    // Larger than Number.MAX_SAFE_INTEGER: rounded here, the page would ask the API about a
    // proposal that does not exist.
    const index = '18446744073709551615';
    const stage = toProposalStage(payload({}, { transactionIndex: index }));

    expect(stage.transactionIndex).toBe(index);
  });
});
