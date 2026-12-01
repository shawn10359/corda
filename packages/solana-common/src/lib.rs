//! Solana helpers shared across the workspace.

#[cfg(feature = "cli-config")]
pub mod cli_config;
pub mod funding;
pub mod json;
pub mod nonce;
pub mod program;

pub use tx_sender::SendTxParams;

use anchor_lang::prelude::Pubkey;
use solana_account::Account;
use solana_rpc_client::api::config::RpcSimulateTransactionConfig;
use solana_rpc_client::rpc_client::RpcClient;
use solana_transaction::{Message, Transaction};
use std::fmt::Display;
use std::result;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    /// A request that failed and may succeed if retried. URLs are already redacted.
    #[error("{0}")]
    Rpc(String),
    /// The chain answered, but the account isn't what the caller expected.
    #[error("{0}")]
    Invalid(String),
}

impl Error {
    pub(crate) fn rpc(context: impl Display, error: impl Display) -> Self {
        Error::Rpc(format!("{context}: {}", tx_sender::redact_urls(error)))
    }

    pub(crate) fn invalid(message: impl Into<String>) -> Self {
        Error::Invalid(message.into())
    }
}

pub type Result<T> = result::Result<T, Error>;

pub fn account_exists(client: &RpcClient, address: Pubkey) -> Result<bool> {
    read_account(client, &address).map(|account| account.is_some())
}

pub fn read_account(client: &RpcClient, address: &Pubkey) -> Result<Option<Account>> {
    client
        .get_account_with_commitment(address, client.commitment())
        .map(|response| response.value)
        .map_err(|e| Error::rpc(format!("read {address}"), e))
}

/// Lamports as a SOL amount to all nine decimal places, e.g. `4.499035960`.
pub fn format_sol(lamports: u64) -> String {
    format!(
        "{}.{:09}",
        lamports / 1_000_000_000,
        lamports % 1_000_000_000
    )
}

pub fn balance(client: &RpcClient, address: &Pubkey) -> Result<u64> {
    client
        .get_balance(address)
        .map_err(|e| Error::rpc(format!("read the balance of {address}"), e))
}

/// Simulate `message` without signatures, to catch a transaction that would fail before anyone
/// signs it.
pub fn simulate(client: &RpcClient, message: &Message) -> Result<()> {
    let result = client
        .simulate_transaction_with_config(
            &Transaction::new_unsigned(message.clone()),
            RpcSimulateTransactionConfig {
                sig_verify: false,
                replace_recent_blockhash: true,
                commitment: Some(client.commitment()),
                ..RpcSimulateTransactionConfig::default()
            },
        )
        .map_err(|e| Error::rpc("simulate the transaction", e))?
        .value;
    match result.err {
        None => Ok(()),
        Some(e) => Err(Error::invalid(format!(
            "simulation failed with {e}; logs: {}",
            result.logs.unwrap_or_default().join(" | ")
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_sol_prints_every_lamport() {
        assert_eq!(format_sol(4_499_035_960), "4.499035960");
        assert_eq!(format_sol(0), "0.000000000");
    }
}
