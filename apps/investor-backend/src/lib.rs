//! Library half of the investor-backend.
//!
//! Why both `lib.rs` and `main.rs`: the binary just loads config and runs the
//! server; everything testable (config parsing, app composition, route
//! handlers, the attestation/vault decode logic) lives here so unit and
//! integration tests can call into it without spawning a subprocess.

#![deny(rust_2018_idioms)]

use std::sync::Arc;

use crate::config::Config;
use crate::error::InvestorBackendError;
use crate::state::AppState;

pub mod config;
pub mod error;
pub mod extract;
pub mod nonce;
pub mod observability;
pub mod routes;
pub mod state;

/// Build the full router bound to a freshly-constructed [`AppState`].
///
/// Tests should prefer [`app_with_state`] — that lets them inject a custom
/// state (e.g. an in-memory signer) without needing a config or an RPC URL
/// at all. This wrapper exists for the binary's "load env → serve" path.
pub async fn app(config: Config) -> Result<axum::Router, InvestorBackendError> {
    let state = Arc::new(AppState::from_config(config).await?);
    Ok(app_with_state(state))
}

/// Build the router from a pre-constructed [`AppState`]. Test seam.
pub fn app_with_state(state: Arc<AppState>) -> axum::Router {
    routes::router(state)
}
