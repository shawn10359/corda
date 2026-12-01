use anchor_lang::prelude::Pubkey;
use anchor_lang::{self, declare_program};

declare_program!(oracle_wrapper);

/// The IDL the bindings above were generated from, verbatim. Compare it
/// against what a deployment actually has to catch a client built for a
/// different interface than the one deployed.
pub const IDL: &str = include_str!("../idls/oracle_wrapper.json");

pub use oracle_wrapper::*;

pub fn oracle_wrapper_pda(program_id: Pubkey, vault_id: u64) -> Pubkey {
    Pubkey::find_program_address(
        &[b"oracle_wrapper", vault_id.to_le_bytes().as_ref()],
        &program_id,
    )
    .0
}

pub fn price_feed_pda(program_id: Pubkey, vault_id: u64) -> Pubkey {
    Pubkey::find_program_address(&[b"price", vault_id.to_le_bytes().as_ref()], &program_id).0
}
