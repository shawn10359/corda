//! Stands a freshly deployed vault stack up to the point where the services can
//! use it: protocol config, oracle instances, vault, fee escrow, rbac binding
//! and the permission table.
//!
//! The vault it leaves behind is closed to investors, because `initialize_vault`
//! creates it paused and nothing here opens it. Opening it is a `resume` through
//! the rbac proxy by a key the admin has granted that permission to, which is
//! deliberately outside this sequence: it happens after the binding above.
//!
//! Every step is idempotent — each one checks for the account it would create
//! and returns without sending when it is already there — so a run that fails
//! part way can be repeated. Program ids are parameters throughout, because a
//! fresh deploy mints new ones and the same sequence has to work against any of
//! them.
//!
//! The public surface deals in `Instruction`, `Pubkey` and `Keypair` rather than
//! Anchor-generated types, so callers holding their own `declare_program!`
//! bindings can mix these calls with their own.

use anchor_lang::prelude::Pubkey;
use program_clients::{oracle_wrapper, rbac as rbac_client, vault as vault_client};

pub mod oracle;
pub mod program;
pub mod protocol_config;
pub mod proxies;
pub mod rbac;
pub mod rpc;
pub mod token;
pub mod vault;

pub use rpc::{send, send_once, SEND_PARAMS};

/// Where the three programs are deployed. Nothing here can be a constant: a
/// fresh deploy mints new program ids and the localnet ids in the source are
/// only one deployment among several.
#[derive(Clone, Debug)]
pub struct ProgramIds {
    pub vault: Pubkey,
    pub rbac: Pubkey,
    pub oracle_wrapper: Pubkey,
}

impl ProgramIds {
    pub const fn new(vault: Pubkey, rbac: Pubkey, oracle_wrapper: Pubkey) -> Self {
        ProgramIds {
            vault,
            rbac,
            oracle_wrapper,
        }
    }

    pub fn vault_pda(&self, vault_id: u64) -> Pubkey {
        vault_client::vault_pda(self.vault, vault_id)
    }

    pub fn vault_authority_pda(&self, vault: Pubkey) -> Pubkey {
        rbac_client::vault_authority_pda(self.rbac, vault)
    }

    pub fn protocol_config_pda(&self) -> Pubkey {
        vault_client::protocol_config_pda(self.vault)
    }

    pub fn fee_escrow_pda(&self, vault: Pubkey) -> Pubkey {
        vault_client::fee_escrow_pda(self.vault, vault)
    }

    /// An oracle instance's config and price-feed PDAs. The oracle_wrapper's
    /// `vault_id` seed is a misnomer — it is the wrapper instance id, unrelated
    /// to any vault id.
    pub fn oracle_pdas(&self, oracle_id: u64) -> OraclePdas {
        OraclePdas {
            config: oracle_wrapper::oracle_wrapper_pda(self.oracle_wrapper, oracle_id),
            feed: oracle_wrapper::price_feed_pda(self.oracle_wrapper, oracle_id),
        }
    }
}

#[derive(Clone, Copy, Debug)]
pub struct OraclePdas {
    pub config: Pubkey,
    pub feed: Pubkey,
}

/// The two oracle instances a vault reads: separate wrappers so vToken and stablecoin
/// carry independent prices.
#[derive(Clone, Copy, Debug)]
pub struct OracleIds {
    pub vtoken: u64,
    pub stablecoin: u64,
}

#[derive(Debug, thiserror::Error)]
pub enum SetupError {
    /// Carries the debug form of the client error, which is where the failed
    /// transaction's program logs are.
    #[error("{0}")]
    Rpc(String),
    #[error("{0}")]
    Precondition(String),
}

impl From<solana_common::Error> for SetupError {
    fn from(error: solana_common::Error) -> Self {
        match error {
            solana_common::Error::Rpc(message) => SetupError::Rpc(message),
            solana_common::Error::Invalid(message) => SetupError::Precondition(message),
        }
    }
}

pub type Result<T> = std::result::Result<T, SetupError>;
