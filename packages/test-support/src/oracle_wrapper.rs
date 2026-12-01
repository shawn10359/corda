//! Oracle-wrapper program bindings plus PDA helpers.

use anchor_lang::prelude::Pubkey;

pub use program_clients::oracle_wrapper::*;

pub fn oracle_wrapper_pda(oracle_id: u64) -> Pubkey {
    program_clients::oracle_wrapper::oracle_wrapper_pda(ID, oracle_id)
}

pub fn price_feed_pda(oracle_id: u64) -> Pubkey {
    program_clients::oracle_wrapper::price_feed_pda(ID, oracle_id)
}
