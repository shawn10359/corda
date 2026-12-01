// Vault, RBAC, snapshot, and whitelist address derivation.
import { configuredValue, envValue, getConfiguredVaultProgramId, getCuratorVaultId, getRbacProgramId } from './runtime';
import { PublicKey } from '@solana/web3.js';
import { Buffer } from 'buffer';

export const ZERO_PUBKEY = PublicKey.default.toBase58();

function u64le(value: bigint): Uint8Array {
  const buf = new Uint8Array(8);
  new DataView(buf.buffer).setBigUint64(0, value, true);
  return buf;
}

function derivePda(seeds: Uint8Array[], programId = getConfiguredVaultProgramId()): string {
  const publicKey = new PublicKey(programId);
  return PublicKey.findProgramAddressSync(seeds, publicKey)[0].toBase58();
}

export function deriveCuratorVaultPda(vaultId = getCuratorVaultId(), programId = getConfiguredVaultProgramId()): string {
  return derivePda([Buffer.from('vault'), u64le(vaultId)], programId);
}

export function configuredVaultAddress(): string {
  return configuredValue('VITE_VAULT_ADDRESS', envValue('PUBLIC_VAULT_ADDRESS'));
}

export function getCuratorVaultAddress(): string {
  return new PublicKey(configuredVaultAddress() || deriveCuratorVaultPda()).toBase58();
}

export function deriveSnapshotPda(kind: 'deposit' | 'redemption', snapshotId: bigint): string {
  const seed = kind === 'deposit' ? 'deposit_snapshot' : 'redemption_snapshot';
  return derivePda([Buffer.from(seed), new PublicKey(getCuratorVaultAddress()).toBuffer(), u64le(snapshotId)]);
}

export function deriveFeeEscrowPda(): string {
  return derivePda([Buffer.from('fee_escrow'), new PublicKey(getCuratorVaultAddress()).toBuffer()]);
}

export function deriveWhitelistPda(owner: string, vtokenMint?: string): string {
  return derivePda([
    Buffer.from('vault_whitelist_entry'),
    new PublicKey(vtokenMint || configuredValue('VITE_VTOKEN_MINT')).toBuffer(),
    new PublicKey(owner).toBuffer(),
  ]);
}

export function deriveRbacVaultAuthorityPda(vaultPda = getCuratorVaultAddress()): string {
  return derivePda([Buffer.from('vault_authority'), new PublicKey(vaultPda).toBuffer()], getRbacProgramId());
}

export function rbacVaultAuthorityAddress(fallback: string): string {
  return configuredValue('VITE_RBAC_AUTHORITY_PDA', deriveRbacVaultAuthorityPda() || fallback);
}
