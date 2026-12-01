use anchor_lang::prelude::Pubkey;
use rstest::fixture;
use solana_hash::Hash;

use super::{DurableNonceContext, SquadsContext};

#[fixture]
pub(crate) fn nonce_context() -> DurableNonceContext {
    DurableNonceContext {
        nonce_account: Pubkey::new_unique(),
        authority: Pubkey::new_unique(),
        nonce: Hash::new_from_array([9u8; 32]),
    }
}

#[fixture]
pub(crate) fn squads_context() -> SquadsContext {
    SquadsContext {
        multisig: Pubkey::new_unique(),
        vault_index: 0,
        proposer: Pubkey::new_unique(),
        transaction_index: 7,
        threshold: 1,
    }
}
