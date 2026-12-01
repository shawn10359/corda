// Build the operation review submitted to the transaction preparation flow.
import { configuredValue, curatorBackendPath, getCuratorNetwork, getConfiguredVaultProgramId, getCuratorRpcUrl, getCuratorVaultId } from './runtime';
import { definedTypeFields, displayType, getIdlInstruction, type IdlAccount, type IdlArg, type IdlInstruction } from './schema';
import { deriveFeeEscrowPda, deriveSnapshotPda, deriveWhitelistPda, getCuratorVaultAddress, rbacVaultAuthorityAddress } from './addresses';
import { OPERATION_REVIEW_NOTES, getTemplateByOperation, getTemplateForInstruction } from './catalog';
import { buildAuthorization } from './roles';
import type { CuratorContractAccount, CuratorContractArg, CuratorContractSimulation, CuratorVaultConfigState } from '../../app/types';
import { snakeCase } from '../../lib/strings';

export interface BuildSimulationInput {
  operation?: string;
  instructionName?: string;
  curatorAddress?: string;
  investorAddress?: string;
  proposalId?: string;
  snapshotId?: string;
  amountAtomic?: string;
  vaultConfig?: CuratorVaultConfigState;
  argOverrides?: Record<string, string>;
  accountOverrides?: Record<string, string>;
  batchProposalAddresses?: string[];
}

interface ReviewContext extends BuildSimulationInput {
  curatorAddress: string;
  investorAddress: string;
  proposalId: string;
  snapshotId: string;
  amountAtomic: string;
  vaultValues: Map<string, string>;
  argumentValues: Map<string, string>;
}

interface ResolvedAccount {
  address: string;
  source: string;
}

export function buildCuratorOperationSimulation(input: BuildSimulationInput = {}): CuratorContractSimulation {
  const template = getTemplateByOperation(input.operation) ?? (input.instructionName ? getTemplateForInstruction(input.instructionName) : undefined);
  const instructionName = input.instructionName || template?.instructionName || 'update_vault_config';
  const instruction = getIdlInstruction(instructionName);
  const context = createReviewContext(input);
  const authorization = buildAuthorization(template?.policy ?? 'vault-config', context.curatorAddress);
  const baseReview = {
    id: makeOperationId(instructionName),
    createdAt: new Date().toISOString(),
    instructionName,
    network: getCuratorNetwork(),
    rpcUrl: getCuratorRpcUrl(),
    programId: getConfiguredVaultProgramId(),
    vaultId: getCuratorVaultId().toString(),
    vaultPda: getCuratorVaultAddress(),
    authorization,
  };

  if (!instruction) {
    return {
      ...baseReview,
      operation: input.operation || 'generic-idl',
      label: instructionName.replace(/_/g, ' '),
      status: 'blocked',
      discriminator: [],
      accounts: [],
      args: [],
      steps: ['This operation is missing from the current contract interface file, so it cannot be prepared for signing yet.'],
      warnings: [`${instructionName} is not present in the generated vault interface.`],
    };
  }

  const label = template?.label ?? instruction.name.replace(/_/g, ' ');
  const accounts = buildAccounts(instruction, context);
  const args = buildArguments(instruction, context);
  const batchProposalAddresses = resolveBatchProposals(input);
  const warnings = buildReviewWarnings(instructionName, accounts, input.operation, batchProposalAddresses);

  return {
    ...baseReview,
    operation: template?.id ?? input.operation ?? 'generic-idl',
    label,
    status: warnings.length ? 'warning' : 'ready',
    discriminator: instruction.discriminator,
    accounts,
    args,
    batchProposalAddresses,
    steps: [
      `Prepare ${label} from the current vault interface.`,
      `Check ${accounts.length} required accounts and ${args.length} operation inputs.`,
      `Collect ${authorization.threshold} approval: ${authorization.approvals.map((approval) => approval.role).join(', ')}.`,
      'Review the prepared transaction before submission.',
    ],
    warnings,
  };
}

function createReviewContext(input: BuildSimulationInput): ReviewContext {
  const curatorAddress = input.curatorAddress || configuredValue('VITE_CURATOR_AUTHORITY');
  const investorAddress = input.investorAddress ?? '';
  const amountAtomic = input.amountAtomic ?? '';
  // The live vault supplies account addresses and current config values. The IDL
  // uses snake_case while the decoded UI state uses camelCase.
  const vaultConfig = input.vaultConfig?.exists && input.vaultConfig.source === 'program' ? input.vaultConfig : undefined;
  const vaultValues = new Map(Object.entries(vaultConfig ?? {}).map(([name, value]) => [snakeCase(name), String(value)]));
  // Only names that differ semantically from the vault state need an alias.
  const aliases = {
    destination: 'offboard_destination',
    offramp_destination: 'offboard_destination',
    vtoken_oracle_config: 'vtoken_oracle_wrapper_config',
    stablecoin_oracle_config: 'stablecoin_oracle_wrapper_config',
    vtoken_feed: 'vtoken_price_feed',
    stablecoin_feed: 'stablecoin_price_feed',
  };
  for (const [name, field] of Object.entries(aliases)) {
    const value = vaultValues.get(field);
    if (value !== undefined) vaultValues.set(name, value);
  }
  return {
    ...input,
    curatorAddress,
    investorAddress,
    proposalId: input.proposalId ?? '',
    snapshotId: input.snapshotId ?? '',
    amountAtomic,
    vaultConfig,
    vaultValues,
    argumentValues: new Map([
      ...vaultValues,
      ['vault_id', getCuratorVaultId().toString()],
      ['owner', investorAddress],
      ['proposal_id', input.proposalId ?? ''],
      ['snapshot_id', input.snapshotId ?? ''],
      ['deposits', 'true'],
      ['redemptions', 'true'],
      ['stablecoin_amount', amountAtomic],
      ['vtoken_amount', amountAtomic],
      ['investor_vtokens', amountAtomic],
      ['gross_stablecoin', amountAtomic],
      ['total_vtokens_to_mint', amountAtomic],
      ['total_gross_stablecoin', amountAtomic],
    ]),
  };
}

function argumentOverride(input: BuildSimulationInput, name: string): string | undefined {
  return input.argOverrides?.[name] ?? input.argOverrides?.[`params.${name}`];
}

function buildArguments(instruction: IdlInstruction, context: ReviewContext): CuratorContractArg[] {
  // The backend takes proposal addresses as remaining accounts, not serialized arguments.
  if (instruction.name === 'add_to_deposit_snapshot' || instruction.name === 'add_to_redemption_snapshot') {
    const value = argumentOverride(context, 'proposal_addresses') ?? '';
    return [
      {
        name: 'proposal_addresses',
        type: 'pubkey[]',
        value,
        source: value ? 'override' : 'operator input',
      },
    ];
  }

  function expandArg(arg: IdlArg, path: string): CuratorContractArg[] {
    const fields = definedTypeFields(arg.type);
    if (fields) {
      return fields.flatMap((field) => expandArg(field, `${path}.${field.name}`));
    }
    const name = path.replace(/^params\./, '');
    const override = argumentOverride(context, name);
    return [
      {
        name: path,
        type: displayType(arg.type),
        value: override ?? context.argumentValues.get(name) ?? '',
        source: override === undefined ? 'operation context' : 'override',
      },
    ];
  }
  return instruction.args.flatMap((arg) => expandArg(arg, arg.name));
}

function resolveAccount(account: IdlAccount, instructionName: string, context: ReviewContext): ResolvedAccount {
  // Explicit overrides win, including empty values that still need operator input.
  const override = context.accountOverrides?.[account.name];
  if (override !== undefined) return { address: override, source: 'override' };

  // Anchor represents an omitted optional account with the program address.
  if (instructionName === 'update_vault_config' && account.optional) {
    return { address: getConfiguredVaultProgramId(), source: 'omitted optional account' };
  }

  // Program IDs come from this deployment, even when the generated IDL pins one.
  if (account.name === 'program' || account.name === 'vault_program') {
    return { address: getConfiguredVaultProgramId(), source: 'deployment configuration' };
  }
  if (account.address) return { address: account.address, source: 'idl static address' };

  const { curatorAddress, investorAddress, vaultValues } = context;
  switch (account.name) {
    case 'vault':
      return { address: getCuratorVaultAddress(), source: 'configured vault' };
    case 'authority':
      if (instructionName === 'initialize_vault' || instructionName === 'set_authority') {
        return { address: curatorAddress, source: 'bootstrap curator signer' };
      }
      return { address: rbacVaultAuthorityAddress(curatorAddress), source: 'RBAC vault authority PDA' };
    case 'new_authority':
      return { address: rbacVaultAuthorityAddress(curatorAddress), source: 'RBAC vault authority PDA' };
    case 'payer':
      return { address: curatorAddress, source: 'operator/rent payer signer' };
    case 'investor':
      return { address: investorAddress, source: 'proposal investor' };
    case 'snapshot':
      return resolveSnapshotAccount(instructionName, context.snapshotId);
    case 'whitelist_entry': {
      const mint = vaultValues.get('vtoken_mint');
      if (!investorAddress || !mint) break;
      return {
        address: deriveWhitelistPda(investorAddress, mint),
        source: 'PDA: [vault_whitelist_entry, mint, owner]',
      };
    }
    case 'fee_escrow':
      return { address: deriveFeeEscrowPda(), source: 'PDA: [fee_escrow, vault]' };
  }

  const vaultValue = vaultValues.get(account.name);
  return vaultValue === undefined ? { address: '', source: 'operator input' } : { address: vaultValue, source: 'vault state' };
}

function resolveSnapshotAccount(instructionName: string, snapshotId: string): ResolvedAccount {
  if (!snapshotId) return { address: '', source: 'operator input' };

  // These two redemption instructions omit "redemption" from their program names.
  const isRedemption = instructionName.includes('redemption') || instructionName === 'seal_snapshot' || instructionName === 'settle_from_snapshot';
  const kind = isRedemption ? 'redemption' : 'deposit';
  return {
    address: deriveSnapshotPda(kind, BigInt(snapshotId)),
    source: `PDA: [${kind}_snapshot, vault, snapshot_id]`,
  };
}

function buildAccounts(instruction: IdlInstruction, context: ReviewContext): CuratorContractAccount[] {
  return instruction.accounts.map((account, index) => {
    const { address, source } = resolveAccount(account, instruction.name, context);
    return {
      index,
      name: account.name,
      address,
      signer: Boolean(account.signer),
      writable: Boolean(account.writable),
      optional: Boolean(account.optional),
      source,
      actor: account.docs?.join(' ') || (account.signer ? 'Required signer.' : 'Account used by this instruction.'),
      notes: [...(account.docs ?? []), ...(account.relations?.length ? [`Relations: ${account.relations.join(', ')}`] : [])],
    };
  });
}

function resolveBatchProposals(input: BuildSimulationInput): string[] | undefined {
  const createsBatch = input.operation === 'create-and-add-deposit-snapshot' || input.operation === 'create-and-add-redemption-snapshot';
  if (!createsBatch) return input.batchProposalAddresses?.filter(Boolean);

  return (argumentOverride(input, 'proposal_addresses') ?? '')
    .split(/[\s,]+/)
    .map((value) => value.trim())
    .filter(Boolean);
}

function buildReviewWarnings(
  instructionName: string,
  accounts: CuratorContractAccount[],
  operation: string | undefined,
  batchProposalAddresses: string[] | undefined
): string[] {
  const warnings = (OPERATION_REVIEW_NOTES[instructionName] ?? []).filter((warning) => !/rbac/i.test(warning));
  const hasMissingAccounts = accounts.some((account) => !account.optional && !account.address);

  if (hasMissingAccounts) {
    warnings.push('Some runtime accounts still require a selected proposal/investor from the indexer before real signing.');
  }
  if (operation === 'transfer-to-tokenizer-batch' && (batchProposalAddresses?.length ?? 0) < 2) {
    warnings.push('Select at least two proposals for a batched off-ramp.');
  }
  return warnings;
}

function makeOperationId(instructionName: string): string {
  const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID().slice(0, 8) : Math.floor(Math.random() * 1_000_000).toString(36);
  return `sim-${instructionName}-${random}`;
}

export async function submitCuratorSimulation(simulation: CuratorContractSimulation, curatorAddress: string) {
  if (getCuratorNetwork() === 'localnet') {
    // Localnet has a real Solana validator and a real curator transaction
    // builder. The upstream action/audit service is optional and may not be
    // running, so do not make the local signing flow depend on port 8082.
    return {
      status: 'accepted' as const,
      message: 'Local stack ready. The transaction will be built when the required signer approves it.',
    };
  }

  const target = curatorBackendPath('/api/curator/actions');
  try {
    const response = await fetch(target, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-curator-address': curatorAddress,
      },
      body: JSON.stringify({
        actionType: 'pre_submit_simulation',
        curatorAddress,
        simulation,
      }),
    });
    const payload = (await response.json().catch(() => null)) as { message?: string; operationId?: string } | null;
    if (!response.ok) {
      return {
        status: 'error' as const,
        message: payload?.message || `Curator service rejected the operation check (${response.status})`,
      };
    }
    return {
      status: 'accepted' as const,
      message: payload?.message || 'Curator service accepted the operation check.',
      operationId: payload?.operationId,
    };
  } catch {
    return {
      status: 'offline' as const,
      message: 'Curator service is offline; saved the operation check locally.',
    };
  }
}
