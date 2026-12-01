//! HTTP routing.
//!
//! Layout is `/v1/<resource>`. The version prefix is intentional — these
//! endpoints are a stable contract between the investor-backend and corda-rr's
//! resource routes (and any future SDK consumer), not an internal API.
//! Breaking changes get a `/v2`.

use std::sync::Arc;

use axum::http::{header, HeaderName, HeaderValue, Method};
use axum::Router;
use tower_http::cors::CorsLayer;
use tower_http::set_header::SetResponseHeaderLayer;
use tower_http::trace::TraceLayer;

use crate::config::Config;
use crate::state::AppState;

pub mod agreements;
pub mod attestation;
pub mod healthz;
pub mod kyc;
pub mod me;
pub mod notify;
pub mod public_config;
pub mod rewards;
pub mod supply;
pub mod transactions;
pub mod vault;
pub mod waitlist;
pub mod wallets;

/// Compose the public router.
pub fn router(state: Arc<AppState>) -> Router {
    let mut app = Router::new()
        .nest("/v1", v1_router())
        .layer(TraceLayer::new_for_http());

    // corda-rr calls `/v1/auth/accept-agreement`, `/v1/auth/me`, `/v1/notify` and `/v1/waitlist`
    // directly from the browser, so allow its origin(s). No configured origins → no CORS layer,
    // i.e. same-origin / server-to-server only.
    if let Some(cors) = build_cors(&state.config) {
        app = app.layer(cors);
    }

    let mut app = app.with_state(state);
    // Outermost, so pre-handler responses carry them too.
    for (name, value) in bff_core::security_headers() {
        app = app.layer(SetResponseHeaderLayer::overriding(name, value));
    }
    app
}

/// Build a restrictive CORS layer from the configured origins. Returns `None`
/// when none are set so we never emit permissive headers by default.
fn build_cors(config: &Config) -> Option<CorsLayer> {
    let origins: Vec<HeaderValue> = config
        .cors_allowed_origins
        .iter()
        .filter_map(|o| o.parse().ok())
        .collect();
    if origins.is_empty() {
        return None;
    }
    Some(
        CorsLayer::new()
            .allow_origin(origins)
            .allow_methods([Method::GET, Method::POST])
            .allow_headers([
                header::AUTHORIZATION,
                header::CONTENT_TYPE,
                HeaderName::from_static("idempotency-key"),
            ]),
    )
}

fn v1_router() -> Router<Arc<AppState>> {
    Router::new()
        .merge(healthz::router())
        .merge(public_config::router())
        .merge(vault::router())
        .merge(supply::router())
        .merge(notify::router())
        .merge(waitlist::router())
        .merge(attestation::router())
        .merge(transactions::router())
        .merge(rewards::router())
        .merge(agreements::router())
        .merge(kyc::router())
        .merge(wallets::router())
        .merge(me::router())
}
