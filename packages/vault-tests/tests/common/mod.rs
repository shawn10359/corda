//! Shared fixtures and helpers for the vault program's LiteSVM tests.

// Each `tests/*.rs` binary is its own crate and only sees the helpers it
// references — anything a sibling binary uses looks dead from here. Suppress
// en masse rather than per-item.
#![allow(dead_code, unused_imports)]

pub use test_support::svm::{Keypair, Program, Pubkey, Signer, TransactionResult};
pub use test_support::vault::{self, protocol_config_pda, vault_pda, ProtocolConfig};

mod vault_test_context;

pub use vault_test_context::*;
