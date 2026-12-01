//! Per-investor durable nonces, so a Dfns approval policy can take minutes instead
//! of the ~30 s a recent blockhash allows.
//!
//! One account per investor and vault: a nonce carries one in-flight transaction,
//! so a shared account would let one investor's deposit invalidate another's. A
//! rebuild for the same investor advances past the old nonce, so an abandoned
//! approval can never land after its replacement.
//!
//! The account is found and created the way curator-backend's are
//! ([`solana_common::nonce`]): at a seed over this service's tag, the nonce authority,
//! the vault and the investor, funded by the payer. A rotated authority so gets fresh
//! accounts. With no blockhash to expire, the attestation's `expires_at` is the only
//! bound on how long a signed transaction stays landable.
//!
//! The nonce's account, authority and signature push a redemption past the legacy
//! packet limit, so these transactions are v1, which allows 4096 bytes.

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::{instruction::Instruction, system_instruction};
use bff_core::redact_urls;
use solana_common::nonce;
use solana_hash::Hash;
use solana_keypair::Keypair;
use solana_rpc_client::nonblocking::rpc_client::RpcClient;

use crate::error::InvestorBackendError;

const SEED_TAG: &[u8] = b"investor-backend";

/// A nonce ready to build against: the account, the value that replaces the blockhash,
/// and a slot it holds at, which the browser's confirmation needs.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct InvestorNonce {
    pub account: Pubkey,
    pub authority: Pubkey,
    pub value: Hash,
    pub context_slot: u64,
}

impl InvestorNonce {
    /// Must be the transaction's first instruction.
    pub fn advance_ix(&self) -> Instruction {
        system_instruction::advance_nonce_account(&self.account, &self.authority)
    }
}

fn investor_seed(authority: &Pubkey, vault: &Pubkey, investor: &Pubkey) -> String {
    nonce::seed(SEED_TAG, authority, &[vault.as_ref(), investor.as_ref()])
}

/// Read the investor's nonce, creating the account on first use. A failed creation fails
/// the build, which the investor can retry.
pub async fn ensure_investor_nonce(
    rpc: &RpcClient,
    payer: &Keypair,
    authority: Pubkey,
    vault: &Pubkey,
    investor: &Pubkey,
) -> Result<InvestorNonce, InvestorBackendError> {
    let seed = investor_seed(&authority, vault, investor);
    let nonce = nonce::create_with_seed_idempotent_async(
        rpc,
        payer,
        &seed,
        authority,
        Some(solana_priority_fees::FALLBACK_MICRO_LAMPORTS_PER_CU),
    )
    .await
    .map_err(|err| match err {
        solana_common::Error::Rpc(message) => InvestorBackendError::Rpc(message),
        solana_common::Error::Invalid(message) => InvestorBackendError::Internal(message),
    })?;
    if nonce.created {
        tracing::info!(address = %nonce.address, %investor, "created durable nonce account");
    }
    // Read after the nonce, so the value holds from this slot on.
    let context_slot = rpc.get_slot().await.map_err(|err| {
        InvestorBackendError::Rpc(format!("read the slot: {}", redact_urls(&err)))
    })?;
    Ok(InvestorNonce {
        account: nonce.address,
        authority,
        value: nonce.account.value,
        context_slot,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn seed_is_per_investor_and_vault_and_apart_from_curator_backend() {
        let authority = Pubkey::new_unique();
        let vault = Pubkey::new_unique();
        let investor = Pubkey::new_unique();
        let seed = investor_seed(&authority, &vault, &investor);
        assert_ne!(
            seed,
            investor_seed(&authority, &vault, &Pubkey::new_unique())
        );
        assert_ne!(
            seed,
            investor_seed(&authority, &Pubkey::new_unique(), &investor)
        );
        assert_ne!(
            seed,
            nonce::seed(
                b"curator-backend",
                &authority,
                &[vault.as_ref(), investor.as_ref()]
            )
        );
    }
}
