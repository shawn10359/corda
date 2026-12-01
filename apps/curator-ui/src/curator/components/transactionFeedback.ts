import type { CuratorContractSimulation } from '../../app/types';

export type TransactionStepStatus =
  'pending' | 'awaiting-approval' | 'signed' | 'refreshing-prices' | 'submitting' | 'confirming' | 'confirmed' | 'failed' | 'unknown';
export type TransactionOutcome = 'notice' | 'confirmed' | 'failed' | 'unknown';

export interface TransactionStepState {
  label: string;
  description: string;
  status: TransactionStepStatus;
  signature?: string;
  updatedAt?: string;
}

export function approvalProviderName(walletName?: string): string {
  // DFNS's WalletConnect adapter can report the transport name instead of DFNS.
  return !walletName || /dfns|walletconnect/i.test(walletName) ? 'DFNS' : walletName;
}

export function transactionStepStatusLabel(status: TransactionStepStatus, provider = 'DFNS'): string {
  switch (status) {
    case 'awaiting-approval':
      return `Awaiting ${provider} approval`;
    case 'signed':
      return 'Validating signature';
    case 'refreshing-prices':
      return 'Updating prices';
    case 'submitting':
      return 'Submitting to Solana';
    case 'confirming':
      return 'Confirming on Solana';
    case 'confirmed':
      return 'Confirmed';
    case 'failed':
      return 'Failed';
    case 'unknown':
      return 'Confirmation unknown';
    default:
      return 'Ready';
  }
}

export function transactionStepIsActive(step: TransactionStepState): boolean {
  return !['pending', 'confirmed', 'failed', 'unknown'].includes(step.status);
}

export function transactionOutcome(steps: TransactionStepState[] | null): TransactionOutcome {
  if (steps?.some((step) => step.status === 'unknown')) return 'unknown';
  if (steps?.some((step) => step.status === 'failed')) return 'failed';
  if (steps?.length && steps.every((step) => step.status === 'confirmed')) return 'confirmed';
  return 'notice';
}

// Loader refreshes recreate simulations, including timestamps and presentation
// metadata. Only changes to the transaction's actual inputs invalidate feedback.
export function transactionContextKey(simulation: CuratorContractSimulation, wallet: string): string {
  return JSON.stringify([
    wallet,
    simulation.rpcUrl,
    simulation.programId,
    simulation.vaultPda,
    simulation.operation,
    simulation.instructionName,
    simulation.accounts.map(({ name, address, signer, writable }) => [name, address, signer, writable]),
    simulation.args.map(({ name, value }) => [name, value]),
    simulation.batchProposalAddresses ?? [],
  ]);
}
