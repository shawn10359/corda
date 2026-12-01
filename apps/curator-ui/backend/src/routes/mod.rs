use axum::{
    http::{
        header::{AUTHORIZATION, CONTENT_TYPE},
        HeaderName, Method,
    },
    routing::{get, post},
    Router,
};
use tower_http::{
    cors::{AllowOrigin, CorsLayer},
    set_header::SetResponseHeaderLayer,
    trace::TraceLayer,
};
use tower_sessions::{cookie::SameSite, MemoryStore, SessionManagerLayer};

use investor_records::InvestorRecords;

use crate::{
    config::{CorsAllowedOrigins, CuratorBackendSettings},
    constants::CURATOR_ADDRESS_HEADER,
    state::AppState,
};

mod api;
mod types;
mod webhooks;

pub fn build_router(settings: CuratorBackendSettings, records: InvestorRecords) -> Router {
    router_with_state(AppState::new(settings, records))
}

#[cfg(test)]
pub(crate) fn test_router(settings: CuratorBackendSettings) -> Router {
    router_with_state(AppState::for_tests(settings))
}

/// The router over an already-built state. Split out so a test can hold the same
/// [`AppState`] the router serves from — the session store lives there, and a test
/// covering authorization has to be able to put a session in it.
/// Sessions, owned by `tower-sessions`. The store is in-memory, which is sound at
/// `replicaCount: 1`; a second replica needs a backed store swapped in here.
fn session_layer(state: &AppState) -> SessionManagerLayer<MemoryStore> {
    let secure = state
        .settings
        .entra
        .as_ref()
        .is_none_or(|entra| entra.redirect_uri.starts_with("https://"));
    SessionManagerLayer::new(state.session_store.clone())
        .with_name(crate::auth::session::SESSION_COOKIE)
        .with_http_only(true)
        .with_same_site(SameSite::Lax)
        .with_secure(secure)
        .with_path("/".to_string())
}

pub(crate) fn router_with_state(state: AppState) -> Router {
    let allowed_origins = match &state.settings.allowed_origins {
        CorsAllowedOrigins::Any => AllowOrigin::any(),
        CorsAllowedOrigins::List(origins) => AllowOrigin::list(origins.clone()),
    };
    let cors = CorsLayer::new()
        .allow_origin(allowed_origins)
        .allow_methods([Method::GET, Method::POST, Method::OPTIONS])
        .allow_headers([
            AUTHORIZATION,
            CONTENT_TYPE,
            HeaderName::from_static(CURATOR_ADDRESS_HEADER),
        ]);

    let mut app = Router::new()
        .route("/", get(api::root))
        .route("/healthz", get(api::healthz))
        // Reachable without a session, by definition — this is how one is got.
        .route("/api/auth/login", get(crate::auth::routes::login))
        .route("/api/auth/callback", get(crate::auth::routes::callback))
        .route("/api/auth/logout", get(crate::auth::routes::logout))
        .route("/api/auth/me", get(crate::auth::routes::me))
        .route("/api/curator/config", get(api::public_config))
        .route("/api/curator/state", get(api::proxy_curator_state))
        .route("/api/curator/proposals", get(api::proxy_curator_proposals))
        .route(
            "/api/curator/batch-snapshot-members",
            get(api::proxy_curator_batch_snapshot_members),
        )
        .route(
            "/api/curator/whitelist-events",
            get(api::proxy_whitelist_events),
        )
        .route(
            "/api/curator/investors/summary",
            get(api::proxy_investors_summary),
        )
        .route("/api/curator/vtoken/prices", get(api::proxy_vtoken_prices))
        .route("/api/curator/vtoken/nav", get(api::proxy_vtoken_nav))
        .route(
            "/api/curator/vtoken/balances",
            get(api::proxy_vtoken_balances),
        )
        .route(
            "/api/curator/vtoken/total-supply",
            get(api::proxy_vtoken_total_supply),
        )
        .route(
            "/api/curator/vault/emergency-events",
            get(api::proxy_emergency_events),
        )
        .route(
            "/api/curator/squads/proposal",
            get(api::squads_proposal_state),
        )
        .route("/api/curator/actions", post(api::forward_curator_action))
        .route(
            "/api/curator/oracle/refresh",
            post(api::refresh_oracle_prices),
        )
        .route(
            "/api/curator/local/oracle-price",
            post(api::update_local_oracle_price),
        )
        .route("/api/webhooks/sumsub", post(webhooks::sumsub_webhook))
        .route("/api/webhooks/privy", post(webhooks::privy_webhook))
        .route(
            "/api/curator/transactions/proxy/pause/prepare",
            post(api::prepare_pause),
        )
        .route(
            "/api/curator/transactions/proxy/resume/prepare",
            post(api::prepare_resume),
        )
        .route(
            "/api/curator/transactions/proxy/update-vault-config/prepare",
            post(api::prepare_update_vault_config),
        )
        .route(
            "/api/curator/transactions/proxy/create-deposit-snapshot/prepare",
            post(api::prepare_create_deposit_snapshot),
        )
        .route(
            "/api/curator/transactions/proxy/create-redemption-snapshot/prepare",
            post(api::prepare_create_redemption_snapshot),
        )
        .route(
            "/api/curator/transactions/proxy/seal-deposit-snapshot/prepare",
            post(api::prepare_seal_deposit_snapshot),
        )
        .route(
            "/api/curator/transactions/proxy/add-to-deposit-snapshot/prepare",
            post(api::prepare_add_to_deposit_snapshot),
        )
        .route(
            "/api/curator/transactions/proxy/price-deposit-snapshot/prepare",
            post(api::prepare_set_deposit_snapshot_totals),
        )
        .route(
            "/api/curator/transactions/proxy/finalize-deposit-snapshot/prepare",
            post(api::prepare_finalize_deposit_snapshot),
        )
        .route(
            "/api/curator/transactions/proxy/discard-deposit-snapshot/prepare",
            post(api::prepare_discard_deposit_snapshot),
        )
        .route(
            "/api/curator/transactions/proxy/seal-redemption-snapshot/prepare",
            post(api::prepare_seal_redemption_snapshot),
        )
        .route(
            "/api/curator/transactions/proxy/add-to-redemption-snapshot/prepare",
            post(api::prepare_add_to_redemption_snapshot),
        )
        .route(
            "/api/curator/transactions/proxy/price-redemption-snapshot/prepare",
            post(api::prepare_set_redemption_snapshot_totals),
        )
        .route(
            "/api/curator/transactions/proxy/finalize-redemption-snapshot/prepare",
            post(api::prepare_finalize_redemption_snapshot),
        )
        .route(
            "/api/curator/transactions/proxy/discard-redemption-snapshot/prepare",
            post(api::prepare_discard_redemption_snapshot),
        )
        .route(
            "/api/curator/transactions/proxy/settle-deposit-snapshot/prepare",
            post(api::prepare_settle_deposit_snapshot),
        )
        .route(
            "/api/curator/transactions/proxy/settle-redemption-snapshot/prepare",
            post(api::prepare_settle_redemption_snapshot),
        )
        .route(
            "/api/curator/transactions/proxy/reject-investment/prepare",
            post(api::prepare_reject_investment),
        )
        .route(
            "/api/curator/transactions/proxy/settle-investment/prepare",
            post(api::prepare_settle_investment),
        )
        .route(
            "/api/curator/transactions/proxy/settle-redemption/prepare",
            post(api::prepare_settle_redemption),
        )
        .route(
            "/api/curator/transactions/proxy/cancel-redemption-proposal/prepare",
            post(api::prepare_cancel_redemption_proposal),
        )
        .route(
            "/api/curator/transactions/proxy/match-deposit-redemption/prepare",
            post(api::prepare_offset_deposit_redemption),
        )
        .route(
            "/api/curator/transactions/proxy/freeze-vtoken-account/prepare",
            post(api::prepare_freeze_vtoken_account),
        )
        .route(
            "/api/curator/transactions/proxy/thaw-vtoken-account/prepare",
            post(api::prepare_thaw_vtoken_account),
        )
        .route(
            "/api/curator/transactions/proxy/engage-emergency-stop/prepare",
            post(api::prepare_engage_emergency_stop),
        )
        .route(
            "/api/curator/transactions/proxy/lift-emergency-stop/prepare",
            post(api::prepare_lift_emergency_stop),
        )
        .route(
            "/api/curator/transactions/proxy/transfer-to-tokenizer/prepare",
            post(api::prepare_transfer_to_tokenizer),
        )
        .route(
            "/api/curator/transactions/proxy/transfer-to-tokenizer-batch/prepare",
            post(api::prepare_transfer_to_tokenizer_batch),
        )
        // Applied to every route above. Layers run outermost-last, so this sits
        // inside CORS and tracing: a refusal is still traced and still carries the
        // CORS headers the browser needs to read the status.
        .layer(axum::middleware::from_fn_with_state(
            state.clone(),
            crate::auth::authorize::authorize,
        ))
        // Outside the authorization layer, so the session is in the request's
        // extensions by the time that layer looks for it. `Secure` follows the
        // scheme the app is served on, so a local http deployment can still sign in.
        .layer(session_layer(&state))
        .with_state(state)
        .layer(cors)
        .layer(TraceLayer::new_for_http());

    // Outermost, so pre-handler responses carry them too.
    for (name, value) in bff_core::security_headers() {
        app = app.layer(SetResponseHeaderLayer::overriding(name, value));
    }
    app
}
