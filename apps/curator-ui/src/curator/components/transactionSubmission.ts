import type { CuratorContractSimulation } from '../../app/types';
import { transactionContextKey } from './transactionFeedback';

export function transactionSubmissionKeys(simulation: CuratorContractSimulation, wallet: string): string[] {
  const proposals = simulation.batchProposalAddresses?.length
    ? simulation.batchProposalAddresses
    : simulation.accounts.filter((account) => account.name === 'proposal' && account.address).map((account) => account.address);
  if (!proposals.length) return [transactionContextKey(simulation, wallet)];
  // A changed amount or overlapping off-ramp selection must not submit the
  // same proposal again while its first approval is still pending.
  return [...new Set(proposals)].map((proposal) => JSON.stringify([simulation.rpcUrl, simulation.programId, simulation.vaultPda, proposal]));
}

export function createSubmissionGuard() {
  const pending = new Set<string>();
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  return {
    isPending: (keys: string[]) => keys.some((key) => pending.has(key)),
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    acquire(keys: string[]): (() => void) | null {
      if (keys.some((key) => pending.has(key))) return null;
      keys.forEach((key) => pending.add(key));
      notify();
      let released = false;
      return () => {
        if (released) return;
        released = true;
        keys.forEach((key) => pending.delete(key));
        notify();
      };
    },
  };
}

// Outlives individual panels, which can unmount while a custody request waits.
export const curatorSubmissions = createSubmissionGuard();
