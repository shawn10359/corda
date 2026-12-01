// Read the current RBAC binding and the permission required by an operation.
import type { RealCuratorActionKind } from './transactionClient';
import { supportsCuratorOperation } from './transactionRequests';
import { getIdlInstruction, rbacIdl } from './contracts/schema';
import { decodeVaultAccount, decodeVaultAuthority } from './contracts/accounts';
import { Buffer } from 'buffer';
import { Connection, PublicKey } from '@solana/web3.js';
import type { CuratorContractSimulation } from '../app/types';
import { ZERO_PUBKEY, deriveRbacVaultAuthorityPda } from './contracts/addresses';

export interface LiveVaultState {
  exists: boolean;
  vault: string;
  authority: string;
  authorityIsRbac: boolean;
  depositsPaused: boolean;
  redemptionsPaused: boolean;
  emergencyStop: boolean;
  entryFeeBps: number;
  exitFeeBps: number;
  priceToleranceBps: number;
  minInvestment: string;
  vtokenMint: string;
}

export interface LiveVaultAuthorityState {
  exists: boolean;
  address: string;
  admin: string;
  vault: string;
  permission: string;
  permissionSet: boolean;
}

export interface LiveRbacState {
  vault: LiveVaultState;
  vaultAuthority: LiveVaultAuthorityState;
  selectedVaultDiscriminator: number | null;
  selectedProxyInstruction: string | null;
  nextAction: RealCuratorActionKind | 'unavailable';
  nextActionLabel: string;
  canReview: boolean;
  reason: string;
}

export async function loadLiveRbacState(connection: Connection, simulation: CuratorContractSimulation): Promise<LiveRbacState> {
  const vault = simulation.vaultPda;
  const vaultAuthorityAddress = deriveRbacVaultAuthorityPda(vault);
  const [vaultInfo, vaultAuthorityInfo] = await Promise.all([
    connection.getAccountInfo(new PublicKey(vault), 'confirmed'),
    connection.getAccountInfo(new PublicKey(vaultAuthorityAddress), 'confirmed'),
  ]);
  const instruction = getIdlInstruction(simulation.instructionName);
  const selectedDiscriminator = instruction?.discriminator.length === 1 ? instruction.discriminator[0] : null;
  const selectedProxy = rbacIdl.instructions.find((proxy) => proxy.name === instruction?.name)?.name ?? null;

  const vaultData = vaultInfo ? decodeVaultAccount('vault', Buffer.from(vaultInfo.data)) : null;
  const authority = vaultData?.authority.toBase58() ?? '';
  const liveVault: LiveVaultState = {
    exists: vaultData !== null,
    vault,
    authority,
    authorityIsRbac: authority === vaultAuthorityAddress,
    depositsPaused: (vaultData?.depositsPaused ?? 0) !== 0,
    redemptionsPaused: (vaultData?.redemptionsPaused ?? 0) !== 0,
    emergencyStop: (vaultData?.emergencyStop ?? 0) !== 0,
    entryFeeBps: vaultData?.entryFeeBps ?? 0,
    exitFeeBps: vaultData?.exitFeeBps ?? 0,
    priceToleranceBps: vaultData?.priceToleranceBps ?? 0,
    minInvestment: vaultData?.minInvestment.toString() ?? '0',
    vtokenMint: vaultData?.vtokenMint.toBase58() ?? '',
  };

  const authorityData = vaultAuthorityInfo ? decodeVaultAuthority(Buffer.from(vaultAuthorityInfo.data)) : null;
  const permission = selectedDiscriminator === null ? '' : (authorityData?.permissions[selectedDiscriminator]?.toBase58() ?? '');
  const liveVaultAuthority: LiveVaultAuthorityState = {
    exists: authorityData !== null,
    address: vaultAuthorityAddress,
    admin: authorityData?.admin.toBase58() ?? '',
    vault: authorityData?.vault.toBase58() ?? '',
    permission,
    permissionSet: Boolean(permission && permission !== ZERO_PUBKEY),
  };

  const state = {
    vault: liveVault,
    vaultAuthority: liveVaultAuthority,
    selectedVaultDiscriminator: selectedDiscriminator,
    selectedProxyInstruction: selectedProxy,
  };

  if (!liveVault.exists) {
    return {
      ...state,
      nextAction: 'unavailable',
      nextActionLabel: 'Existing vault required',
      canReview: false,
      reason: 'No live vault account exists for this target. Run the deployment/bootstrap scripts before preparing curator operations.',
    };
  }

  if (!liveVault.authorityIsRbac) {
    return {
      ...state,
      nextAction: 'unavailable',
      nextActionLabel: 'RBAC binding required',
      canReview: false,
      reason: 'Vault authority is still the bootstrap signer. Bind the vault to RBAC outside this UI before preparing curator operations.',
    };
  }

  if (!liveVaultAuthority.exists) {
    return {
      ...state,
      nextAction: 'unavailable',
      nextActionLabel: 'RBAC missing',
      canReview: false,
      reason: 'The vault points at the RBAC PDA, but the VaultAuthority account was not found.',
    };
  }

  if (!selectedProxy || selectedDiscriminator === null || !supportsCuratorOperation(simulation.instructionName)) {
    return {
      ...state,
      nextAction: 'unavailable',
      nextActionLabel: 'Needs runtime accounts',
      canReview: false,
      reason: 'This operation is not yet supported by the backend transaction builder.',
    };
  }

  if (!liveVaultAuthority.permissionSet) {
    return {
      ...state,
      nextAction: 'unavailable',
      nextActionLabel: 'Permission grant required',
      canReview: false,
      reason: 'No signer is granted this instruction. The RBAC admin must grant it out-of-band before the operation can be submitted here.',
    };
  }

  return {
    ...state,
    nextAction: 'execute-proxy',
    nextActionLabel: 'Submit operation',
    canReview: true,
    reason: 'RBAC is bound and the selected permission slot is granted.',
  };
}
