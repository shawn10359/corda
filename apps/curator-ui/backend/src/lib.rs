//! Library half of the curator backend.
//!
//! The binary owns process setup. The library owns config parsing, router
//! composition, request validation, and route handlers so tests can exercise
//! the BFF without spawning a subprocess.

#![deny(rust_2018_idioms)]

mod analytics;
pub mod auth;
mod chainlink;
pub mod config;
mod constants;
mod contract;
mod error;
mod extract;
mod instructions;
pub mod observability;
mod privy;
mod proxy;
pub mod routes;
mod screening;
pub mod state;
mod sumsub;
mod validation;
mod webhook_sig;

pub use config::CuratorBackendSettings;
pub use routes::build_router;
#[cfg(test)]
pub(crate) use routes::test_router;

/// Lives here rather than in [`config`] so config parsing stays free of RPC and
/// the config tests keep running without a validator.
pub fn validate_signing_against_chain(settings: &CuratorBackendSettings) -> Result<(), String> {
    let rpc = solana_rpc_client::rpc_client::RpcClient::new(
        settings.contract.internal_rpc_url.reveal().to_string(),
    );
    settings
        .backend_signing
        .validate_against_chain(&rpc, &settings.contract)
}

#[cfg(test)]
mod tests;
