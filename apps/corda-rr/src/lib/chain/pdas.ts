/* ══════════════════════════════════════════════════════════════
   PDA DERIVATIONS
   ------------------------------------------------------------
   Mirrors the on-chain seed constants. If a seed changes in the
   vault program, it must change here too — there is no runtime
   link between the two repos, only this contract.

     vault                : [b"vault", vault_id_le_u64]
     investment_proposal  : [b"investment_proposal", vault, investor, id_le_u64]
     redemption_proposal  : [b"redemption_proposal", vault, investor, id_le_u64]
     vault_whitelist_entry: [b"vault_whitelist_entry", vtoken_mint, owner]
   ══════════════════════════════════════════════════════════════ */

import { PublicKey } from '@solana/web3.js';
import { getVaultProgramId, getVaultId } from '@/lib/chain/program-ids';

function u64le(value: bigint): Uint8Array {
  const buf = new Uint8Array(8);
  new DataView(buf.buffer).setBigUint64(0, value, true);
  return buf;
}

/** Derive the vault PDA for the configured vault_id. */
export function deriveVaultPda(vaultId: bigint = getVaultId(), programId: PublicKey = getVaultProgramId()): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('vault'), u64le(vaultId)], programId)[0];
}

export function deriveInvestmentProposalPda(vault: PublicKey, investor: PublicKey, proposalId: bigint, programId: PublicKey = getVaultProgramId()): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('investment_proposal'), vault.toBuffer(), investor.toBuffer(), u64le(proposalId)], programId)[0];
}

export function deriveRedemptionProposalPda(vault: PublicKey, investor: PublicKey, proposalId: bigint, programId: PublicKey = getVaultProgramId()): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('redemption_proposal'), vault.toBuffer(), investor.toBuffer(), u64le(proposalId)], programId)[0];
}

export function deriveVtokenWhitelistEntryPda(vtokenMint: PublicKey, owner: PublicKey, programId: PublicKey = getVaultProgramId()): PublicKey {
  return PublicKey.findProgramAddressSync([Buffer.from('vault_whitelist_entry'), vtokenMint.toBuffer(), owner.toBuffer()], programId)[0];
}
