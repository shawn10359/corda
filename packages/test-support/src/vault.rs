//! Vault program bindings plus PDA helpers.

use anchor_lang::prelude::Pubkey;
use vault_core::state::{InvestmentProposal, RedemptionProposal, VaultWhitelistEntry};

pub use program_clients::vault::*;
pub use vault_core::state::{ProtocolConfig, Vault};

/// `declare_program!` regenerates `vault::types::AttestationWitness` from
/// the IDL as a nominally distinct type even though it's byte-identical to
/// the canonical [`vault_core::attestation::AttestationWitness`]. This
/// conversion lets callers stay in canonical-type land and only cross over
/// at the instruction-args boundary.
pub fn attestation_witness(
    witness: vault_core::attestation::AttestationWitness,
) -> types::AttestationWitness {
    types::AttestationWitness {
        expires_at: witness.expires_at,
        nonce: witness.nonce,
    }
}

pub fn vault_pda(vault_id: u64) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[Vault::SEED_PREFIX, &vault_id.to_le_bytes()], &ID)
}

pub fn protocol_config_pda() -> (Pubkey, u8) {
    Pubkey::find_program_address(&[ProtocolConfig::SEED_PREFIX], &ID)
}

/// The vault's fee-escrow token account PDA (`["fee_escrow", vault]`).
pub fn fee_escrow_pda(vault: Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(&[Vault::FEE_ESCROW_SEED, vault.as_ref()], &ID)
}

pub fn whitelist_entry_pda(vtoken_mint: Pubkey, owner: Pubkey) -> (Pubkey, u8) {
    Pubkey::find_program_address(
        &[
            VaultWhitelistEntry::SEED_PREFIX,
            vtoken_mint.as_ref(),
            owner.as_ref(),
        ],
        &ID,
    )
}

pub fn investment_proposal_pda(vault: Pubkey, investor: Pubkey, proposal_id: u64) -> (Pubkey, u8) {
    Pubkey::find_program_address(
        &[
            InvestmentProposal::SEED_PREFIX,
            vault.as_ref(),
            investor.as_ref(),
            &proposal_id.to_le_bytes(),
        ],
        &ID,
    )
}

pub fn redemption_proposal_pda(vault: Pubkey, investor: Pubkey, proposal_id: u64) -> (Pubkey, u8) {
    Pubkey::find_program_address(
        &[
            RedemptionProposal::SEED_PREFIX,
            vault.as_ref(),
            investor.as_ref(),
            &proposal_id.to_le_bytes(),
        ],
        &ID,
    )
}
