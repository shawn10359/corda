// Describe the actual prepared transaction using program schemas and Solana SDK metadata.
import type { PreparedCuratorTransaction } from './transactionClient';
import { Buffer } from 'buffer';
import { rbacIdl as rbac, type IdlInstruction, type ProgramIdl, vaultIdl as vault, oracleWrapperIdl } from './contracts/schema';
import { SystemProgram, SystemInstruction, Transaction, TransactionInstruction } from '@solana/web3.js';
import { getConfiguredVaultProgramId, getOracleWrapperProgramId, getRbacProgramId } from './contracts/runtime';
import { TOKEN_PROGRAM_ADDRESS, TokenInstruction } from '@solana-program/token';
import { snakeCase } from '../lib/strings';

export interface TransactionAccountPreview {
  index: number;
  name: string;
  address: string;
  signer: boolean;
  writable: boolean;
  description: string;
}

export interface TransactionInstructionPreview {
  index: number;
  program: string;
  instruction: string;
  source: 'Vault IDL' | 'RBAC IDL' | 'Oracle wrapper' | 'SPL Token' | 'System Program' | 'Unknown';
  accounts: number;
  signers: number;
  writable: number;
  discriminator: string;
  details: string[];
  accountDetails: TransactionAccountPreview[];
}

export interface PreparedTransactionPreview {
  index: number;
  label: string;
  description: string;
  instructionCount: number;
  requiredSigners: number;
  writableAccounts: number;
  instructions: TransactionInstructionPreview[];
}

function shortProgramAddress(value: string) {
  return value.length > 18 ? `${value.slice(0, 8)}...${value.slice(-8)}` : value;
}

function compactDocs(docs?: string[]) {
  return (docs ?? []).join(' ').replace(/\s+/g, ' ').trim();
}

function formatDiscriminator(data: Buffer) {
  if (!data.length) return 'none';
  return data.subarray(0, Math.min(data.length, 8)).toString('hex');
}

function matchIdlInstruction(programIdl: ProgramIdl, data: Buffer) {
  return programIdl.instructions.find((instruction) => {
    const discriminator = instruction.discriminator ?? [];
    if (!discriminator.length || data.length < discriminator.length) return false;
    return Buffer.from(discriminator).equals(data.subarray(0, discriminator.length));
  });
}

function systemInstructionName(instruction: TransactionInstruction): string {
  try {
    return snakeCase(SystemInstruction.decodeInstructionType(instruction));
  } catch {
    return 'unknown';
  }
}

function tokenInstructionName(data: Buffer): string {
  const name = data.length ? TokenInstruction[data[0]] : undefined;
  return name ? snakeCase(name) : 'unknown';
}

function accountPreview(instruction: TransactionInstruction, idlInstruction?: IdlInstruction): TransactionAccountPreview[] {
  return instruction.keys.map((key, index) => {
    const metadata = idlInstruction?.accounts?.[index];
    return {
      index,
      name: metadata?.name ?? `account_${index}`,
      address: key.pubkey.toBase58(),
      signer: key.isSigner,
      writable: key.isWritable,
      description: compactDocs(metadata?.docs) || 'Account passed to this instruction.',
    };
  });
}

function byAccountName(accounts: TransactionAccountPreview[]) {
  return new Map(accounts.map((account) => [account.name, account]));
}

function rbacInstructionDetails(instructionName: string, accounts: TransactionAccountPreview[], idlInstruction?: IdlInstruction) {
  const named = byAccountName(accounts);

  if (vault.instructions.some((instruction) => instruction.name === instructionName)) {
    const signer = named.get('signer');
    const vaultAuthority = named.get('vault_authority');
    return [
      `RBAC checks the permission table before the vault CPI.`,
      `Signer ${shortProgramAddress(signer?.address ?? '')} must match the granted permission slot.`,
      `VaultAuthority ${shortProgramAddress(vaultAuthority?.address ?? '')} signs the proxied vault instruction.`,
    ];
  }

  return compactDocs(idlInstruction?.docs) ? [compactDocs(idlInstruction?.docs)] : [];
}

function vaultInstructionDetails(instructionName: string, accounts: TransactionAccountPreview[], idlInstruction?: IdlInstruction) {
  const named = byAccountName(accounts);

  if (instructionName === 'initialize_vault') {
    return [
      `Creates the vault account ${shortProgramAddress(named.get('vault')?.address ?? '')}.`,
      `Payer ${shortProgramAddress(named.get('payer')?.address ?? '')} funds the account creation.`,
      `Connected authority ${shortProgramAddress(named.get('authority')?.address ?? '')} controls the bootstrap vault state.`,
    ];
  }

  if (instructionName === 'set_authority') {
    return [
      `Rotates vault authority on ${shortProgramAddress(named.get('vault')?.address ?? '')}.`,
      `Current authority ${shortProgramAddress(named.get('authority')?.address ?? '')} and new authority ${shortProgramAddress(named.get('new_authority')?.address ?? '')} must both sign.`,
    ];
  }

  return compactDocs(idlInstruction?.docs) ? [compactDocs(idlInstruction?.docs)] : [];
}

function describeInstruction(instruction: TransactionInstruction, index: number): TransactionInstructionPreview {
  const data = Buffer.from(instruction.data);
  const programId = instruction.programId.toBase58();
  const signerCount = instruction.keys.filter((key) => key.isSigner).length;
  const writableCount = instruction.keys.filter((key) => key.isWritable).length;
  const base = {
    index,
    accounts: instruction.keys.length,
    signers: signerCount,
    writable: writableCount,
    discriminator: formatDiscriminator(data),
  };

  if (programId === getConfiguredVaultProgramId()) {
    const idlInstruction = matchIdlInstruction(vault, data);
    const accountDetails = accountPreview(instruction, idlInstruction);
    const instructionName = idlInstruction?.name ?? 'unknown';
    return {
      ...base,
      program: 'Vault Program',
      instruction: idlInstruction ? `vault::${instructionName}` : 'vault::unknown',
      source: 'Vault IDL',
      details: vaultInstructionDetails(instructionName, accountDetails, idlInstruction),
      accountDetails,
    };
  }

  if (programId === getRbacProgramId()) {
    const idlInstruction = matchIdlInstruction(rbac, data);
    const accountDetails = accountPreview(instruction, idlInstruction);
    const instructionName = idlInstruction?.name ?? 'unknown';
    return {
      ...base,
      program: 'RBAC Program',
      instruction: idlInstruction ? `rbac::${instructionName}` : 'rbac::unknown',
      source: 'RBAC IDL',
      details: rbacInstructionDetails(instructionName, accountDetails, idlInstruction),
      accountDetails,
    };
  }

  if (programId === getOracleWrapperProgramId()) {
    const idlInstruction = matchIdlInstruction(oracleWrapperIdl, data);
    return {
      ...base,
      program: 'Oracle Wrapper',
      instruction: `oracle_wrapper::${idlInstruction?.name ?? 'unknown'}`,
      source: 'Oracle wrapper',
      details: [],
      accountDetails: accountPreview(instruction, idlInstruction),
    };
  }

  if (programId === TOKEN_PROGRAM_ADDRESS) {
    return {
      ...base,
      program: 'SPL Token',
      instruction: `spl_token::${tokenInstructionName(data)}`,
      source: 'SPL Token',
      details: [],
      accountDetails: accountPreview(instruction),
    };
  }

  if (programId === SystemProgram.programId.toBase58()) {
    return {
      ...base,
      program: 'System Program',
      instruction: `system::${systemInstructionName(instruction)}`,
      source: 'System Program',
      details: [],
      accountDetails: accountPreview(instruction),
    };
  }

  return {
    ...base,
    program: shortProgramAddress(programId),
    instruction: 'unknown',
    source: 'Unknown',
    details: [],
    accountDetails: accountPreview(instruction),
  };
}

export function describePreparedCuratorAction(action: PreparedCuratorTransaction): PreparedTransactionPreview[] {
  const steps = action.steps?.length ? action.steps : [{ label: action.label, description: action.description, transaction: action.transaction }];

  return steps.map((step, index) => {
    const transaction = Transaction.from(Buffer.from(step.transaction));
    const instructions = transaction.instructions.map((instruction, instructionIndex) => describeInstruction(instruction, instructionIndex));
    const writableAccounts = new Set(
      transaction.instructions.flatMap((instruction) => instruction.keys.filter((key) => key.isWritable).map((key) => key.pubkey.toBase58()))
    );

    return {
      index,
      label: step.label,
      description: step.description,
      instructionCount: instructions.length,
      requiredSigners: transaction.signatures.length,
      writableAccounts: writableAccounts.size,
      instructions,
    };
  });
}
