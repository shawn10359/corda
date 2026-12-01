// Operator-facing labels and policies for the supported curator actions.
import type { ContractPolicyKind } from './roles';

export type ContractOperationKind =
  | 'pause-vault'
  | 'resume-vault'
  | 'update-vault-config'
  | 'create-deposit-snapshot'
  | 'create-and-add-deposit-snapshot'
  | 'add-to-deposit-snapshot'
  | 'seal-deposit-snapshot'
  | 'price-deposit-snapshot'
  | 'settle-deposit-snapshot'
  | 'reject-investment'
  | 'settle-investment'
  | 'match-deposit-redemption'
  | 'finalize-deposit-snapshot'
  | 'discard-deposit-snapshot'
  | 'create-redemption-snapshot'
  | 'create-and-add-redemption-snapshot'
  | 'add-to-redemption-snapshot'
  | 'seal-redemption-snapshot'
  | 'price-redemption-snapshot'
  | 'settle-redemption-snapshot'
  | 'settle-redemption'
  | 'cancel-redemption-proposal'
  | 'finalize-redemption-snapshot'
  | 'discard-redemption-snapshot'
  | 'add-whitelist'
  | 'remove-whitelist'
  | 'freeze-vtoken-account'
  | 'thaw-vtoken-account'
  | 'transfer-to-tokenizer'
  | 'transfer-to-tokenizer-batch'
  | 'engage-emergency-stop'
  | 'lift-emergency-stop'
  | 'generic-idl';

export interface ContractOperationTemplate {
  id: ContractOperationKind;
  label: string;
  instructionName: string;
  category: 'Config' | 'Deposits' | 'Redemptions' | 'Access';
  operatorAction: string;
  businessResult: string;
  policy: ContractPolicyKind;
}

export const CURATOR_OPERATION_TEMPLATES: ContractOperationTemplate[] = [
  {
    id: 'pause-vault',
    label: 'Pause deposits/redemptions',
    instructionName: 'pause',
    category: 'Config',
    operatorAction: 'Curator authority approves a pause for deposits, redemptions, or both.',
    businessResult: 'Deposits and/or redemptions are blocked without engaging the emergency stop.',
    policy: 'vault-config',
  },
  {
    id: 'resume-vault',
    label: 'Resume deposits/redemptions',
    instructionName: 'resume',
    category: 'Config',
    operatorAction: 'Curator authority approves reopening deposits, redemptions, or both.',
    businessResult: 'Previously paused investor flows reopen.',
    policy: 'vault-config',
  },
  {
    id: 'update-vault-config',
    label: 'Update vault config',
    instructionName: 'update_vault_config',
    category: 'Config',
    operatorAction: 'Curator authority updates allowed config fields such as fees, compliance authority, and destinations.',
    businessResult: 'The vault’s operational parameters change without changing vault identity.',
    policy: 'vault-config',
  },
  {
    id: 'create-deposit-snapshot',
    label: 'Create deposit snapshot',
    instructionName: 'create_deposit_snapshot',
    category: 'Deposits',
    operatorAction: 'Curator authority and rent payer open a batch deposit snapshot.',
    businessResult: 'Ready subscription proposals can be collected into one price-locked settlement cycle.',
    policy: 'batch-operations',
  },
  {
    id: 'create-and-add-deposit-snapshot',
    label: 'Create, add, and seal subscriptions',
    instructionName: 'create_deposit_snapshot',
    category: 'Deposits',
    operatorAction: 'Curator authority opens a deposit snapshot, adds the selected investment proposals, and seals the batch in one transaction.',
    businessResult: 'The selected subscriptions are collected into one immutable settlement snapshot in a single approval.',
    policy: 'batch-operations',
  },
  {
    id: 'add-to-deposit-snapshot',
    label: 'Add subscriptions to snapshot',
    instructionName: 'add_to_deposit_snapshot',
    category: 'Deposits',
    operatorAction: 'Curator authority adds selected investment proposal PDAs to an open deposit snapshot.',
    businessResult: 'The snapshot total USDC and proposal count include the selected subscription proposals.',
    policy: 'batch-operations',
  },
  {
    id: 'seal-deposit-snapshot',
    label: 'Seal deposit snapshot',
    instructionName: 'seal_deposit_snapshot',
    category: 'Deposits',
    operatorAction: 'Curator authority seals the deposit snapshot before settlement.',
    businessResult: 'The batch is no longer mutable and can be settled proposal by proposal.',
    policy: 'batch-operations',
  },
  {
    id: 'price-deposit-snapshot',
    label: 'Price deposit snapshot',
    instructionName: 'set_deposit_snapshot_totals',
    category: 'Deposits',
    operatorAction: 'Curator authority sets the total EPIC tokens to mint for a sealed deposit snapshot.',
    businessResult: 'The batch mint amount is oracle-checked and pinned before proposal settlement.',
    policy: 'batch-operations',
  },
  {
    id: 'settle-deposit-snapshot',
    label: 'Settle deposit from snapshot',
    instructionName: 'settle_from_deposit_snapshot',
    category: 'Deposits',
    operatorAction: 'Curator authority settles one investment proposal against a sealed deposit snapshot.',
    businessResult: 'Investor receives EPIC tokens, vault USDC and fee recipient balances update.',
    policy: 'settlement',
  },
  {
    id: 'reject-investment',
    label: 'Reject subscription',
    instructionName: 'reject_investment',
    category: 'Deposits',
    operatorAction: 'Curator authority rejects one pending investment proposal.',
    businessResult: 'Investor USDC is refunded from the EPIC token account and the proposal closes.',
    policy: 'settlement',
  },
  {
    id: 'settle-investment',
    label: 'Settle subscription',
    instructionName: 'settle_investment',
    category: 'Deposits',
    operatorAction: 'Curator authority settles one investment proposal outside or alongside a deposit snapshot.',
    businessResult: 'Investor receives EPIC tokens and vault/fee recipient USDC accounting updates.',
    policy: 'settlement',
  },
  {
    id: 'match-deposit-redemption',
    label: 'Match deposit/redemption',
    instructionName: 'offset_deposit_redemption',
    category: 'Deposits',
    operatorAction: 'Curator authority nets one subscription proposal against one redemption proposal.',
    businessResult: 'Redeemer receives matched USDC and depositor receives escrowed EPIC tokens without separate mint/burn settlement.',
    policy: 'settlement',
  },
  {
    id: 'finalize-deposit-snapshot',
    label: 'Finalize deposit snapshot',
    instructionName: 'finalize_deposit_snapshot',
    category: 'Deposits',
    operatorAction: 'Curator authority closes a fully settled deposit snapshot.',
    businessResult: 'Snapshot rent is returned through RBAC after all proposals in the batch are settled.',
    policy: 'batch-operations',
  },
  {
    id: 'discard-deposit-snapshot',
    label: 'Discard deposit snapshot',
    instructionName: 'discard_deposit_snapshot',
    category: 'Deposits',
    operatorAction: 'Curator authority closes an audit-only or abandoned deposit snapshot.',
    businessResult: 'Snapshot state is closed without mutating settled vault counters.',
    policy: 'batch-operations',
  },
  {
    id: 'create-redemption-snapshot',
    label: 'Create redemption snapshot',
    instructionName: 'create_redemption_snapshot',
    category: 'Redemptions',
    operatorAction: 'Curator authority and rent payer open a batch redemption snapshot.',
    businessResult: 'Ready redemption proposals can be collected into one price-locked payout cycle.',
    policy: 'batch-operations',
  },
  {
    id: 'create-and-add-redemption-snapshot',
    label: 'Create, add, and seal redemptions',
    instructionName: 'create_redemption_snapshot',
    category: 'Redemptions',
    operatorAction: 'Curator authority opens a redemption snapshot, adds the selected redemption proposals, and seals the batch in one transaction.',
    businessResult: 'The selected redemptions are collected into one immutable settlement snapshot in a single approval.',
    policy: 'batch-operations',
  },
  {
    id: 'add-to-redemption-snapshot',
    label: 'Add redemptions to snapshot',
    instructionName: 'add_to_redemption_snapshot',
    category: 'Redemptions',
    operatorAction: 'Curator authority adds selected redemption proposal PDAs to an open redemption snapshot.',
    businessResult: 'The snapshot total EPIC tokens and proposal count include the selected redemption proposals.',
    policy: 'batch-operations',
  },
  {
    id: 'seal-redemption-snapshot',
    label: 'Seal redemption snapshot',
    instructionName: 'seal_snapshot',
    category: 'Redemptions',
    operatorAction: 'Curator authority seals redemption prices and batch totals.',
    businessResult: 'The redemption batch can be paid out using fixed values.',
    policy: 'batch-operations',
  },
  {
    id: 'price-redemption-snapshot',
    label: 'Price redemption snapshot',
    instructionName: 'set_redemption_snapshot_totals',
    category: 'Redemptions',
    operatorAction: 'Curator authority sets the total gross USDC payout for a sealed redemption snapshot.',
    businessResult: 'The batch payout amount is oracle-checked and pinned before proposal settlement.',
    policy: 'batch-operations',
  },
  {
    id: 'settle-redemption-snapshot',
    label: 'Settle redemption from snapshot',
    instructionName: 'settle_from_snapshot',
    category: 'Redemptions',
    operatorAction: 'Curator authority settles one redemption proposal against a sealed redemption snapshot.',
    businessResult: 'Investor receives USDC and escrowed EPIC tokens are burned from the vault account.',
    policy: 'settlement',
  },
  {
    id: 'settle-redemption',
    label: 'Settle redemption',
    instructionName: 'settle_redemption',
    category: 'Redemptions',
    operatorAction: 'Curator authority settles one redemption proposal outside or alongside a redemption snapshot.',
    businessResult: 'Investor receives USDC and escrowed EPIC tokens are burned from the vault account.',
    policy: 'settlement',
  },
  {
    id: 'cancel-redemption-proposal',
    label: 'Cancel redemption',
    instructionName: 'cancel_redemption_proposal',
    category: 'Redemptions',
    operatorAction: 'Curator authority cancels one unmatched redemption proposal.',
    businessResult: 'Escrowed EPIC tokens are returned to the investor and the proposal closes.',
    policy: 'settlement',
  },
  {
    id: 'finalize-redemption-snapshot',
    label: 'Finalize redemption snapshot',
    instructionName: 'finalize_redemption_snapshot',
    category: 'Redemptions',
    operatorAction: 'Curator authority closes a fully settled redemption snapshot.',
    businessResult: 'Snapshot rent is returned through RBAC after all proposals in the batch are settled.',
    policy: 'batch-operations',
  },
  {
    id: 'discard-redemption-snapshot',
    label: 'Discard redemption snapshot',
    instructionName: 'discard_redemption_snapshot',
    category: 'Redemptions',
    operatorAction: 'Curator authority closes an audit-only or abandoned redemption snapshot.',
    businessResult: 'Snapshot state is closed without mutating settled vault counters.',
    policy: 'batch-operations',
  },
  {
    id: 'add-whitelist',
    label: 'Whitelist EPIC token holder',
    instructionName: 'add_to_vtoken_whitelist',
    category: 'Access',
    operatorAction: 'Curator authority adds an owner to the EPIC token whitelist PDA set.',
    businessResult: 'The owner can create deposit and redemption proposals for this vault.',
    policy: 'access-review',
  },
  {
    id: 'remove-whitelist',
    label: 'Remove whitelist entry',
    instructionName: 'remove_from_vtoken_whitelist',
    category: 'Access',
    operatorAction: 'Curator authority removes an owner from the EPIC token whitelist PDA set.',
    businessResult: 'The owner can no longer receive or hold EPIC tokens for this vault.',
    policy: 'access-review',
  },
  {
    id: 'freeze-vtoken-account',
    label: 'Freeze EPIC token account',
    instructionName: 'freeze_vtoken_account',
    category: 'Access',
    operatorAction: 'Curator authority freezes a selected EPIC token account.',
    businessResult: 'The target EPIC token account cannot transfer tokens until thawed.',
    policy: 'access-review',
  },
  {
    id: 'thaw-vtoken-account',
    label: 'Thaw EPIC token account',
    instructionName: 'thaw_vtoken_account',
    category: 'Access',
    operatorAction: 'Curator authority thaws a previously frozen EPIC token account.',
    businessResult: 'The target EPIC token account can transfer tokens again.',
    policy: 'access-review',
  },
  {
    id: 'transfer-to-tokenizer',
    label: 'Off-ramp vault funds',
    instructionName: 'transfer_to_tokenizer',
    category: 'Config',
    operatorAction: 'Curator authority moves vault USDC to the pinned off-ramp destination.',
    businessResult: 'Vault USDC leaves the EPIC token account only for the destination stored in vault config.',
    policy: 'vault-config',
  },
  {
    id: 'transfer-to-tokenizer-batch',
    label: 'Offboard sealed batch',
    instructionName: 'transfer_to_tokenizer',
    category: 'Config',
    operatorAction: 'Curator authority moves every selected proposal in the sealed batch to the pinned off-ramp destination in one transaction.',
    businessResult: 'The sealed batch is offboarded together and can then be reopened as one settlement batch.',
    policy: 'vault-config',
  },
  {
    id: 'engage-emergency-stop',
    label: 'Engage emergency stop',
    instructionName: 'engage_emergency_stop',
    category: 'Config',
    operatorAction: 'Curator authority freezes vault activity during an incident.',
    businessResult: 'Investor flows and curator settlement operations stop until governance lifts the stop.',
    policy: 'emergency',
  },
  {
    id: 'lift-emergency-stop',
    label: 'Lift emergency stop',
    instructionName: 'lift_emergency_stop',
    category: 'Config',
    operatorAction: 'Curator authority reopens the vault after incident response.',
    businessResult: 'Vault operations can continue after the emergency stop is lifted.',
    policy: 'emergency',
  },
];

export const OPERATION_REVIEW_NOTES: Record<string, string[]> = {
  set_authority: ['Production RBAC handoff should use rbac::bind_vault, which creates the VaultAuthority PDA and CPI-calls vault::set_authority.'],
};

export function getTemplateByOperation(operation?: string): ContractOperationTemplate | undefined {
  return CURATOR_OPERATION_TEMPLATES.find((template) => template.id === operation || template.instructionName === operation);
}

export function getTemplateForInstruction(instructionName: string): ContractOperationTemplate | undefined {
  return CURATOR_OPERATION_TEMPLATES.find((template) => template.instructionName === instructionName);
}

export function getInstructionWarnings(instructionName: string): string[] {
  return OPERATION_REVIEW_NOTES[instructionName] ?? [];
}
