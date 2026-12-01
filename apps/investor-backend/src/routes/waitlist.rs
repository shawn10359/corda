//! `POST /v1/waitlist`: a signed-in investor who is not eligible yet asks to hear when Corda
//! reaches them. The DID comes from the verified access token and the email from Privy, never
//! from the body, so a caller can only sign up themselves.

use std::sync::Arc;

use axum::extract::{DefaultBodyLimit, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::post;
use axum::Router;
use investor_records::{ConsentVersion, RecordsError, WaitlistSource};
use serde::Deserialize;
use serde_json::{json, Value};

use super::agreements::{authenticate, fetch_user};
use super::wallets::privy_email;
use crate::error::InvestorBackendError;
use crate::extract::Json;
use crate::state::AppState;

/// Bump when the wording beside the button changes. Kept in lockstep with corda-rr.
pub const WAITLIST_CONSENT_VERSION: ConsentVersion = ConsentVersion::new("waitlist-v1-2026-11");

const MAX_BODY_BYTES: usize = 1024;

pub fn router() -> Router<Arc<AppState>> {
    Router::new().route(
        "/waitlist",
        post(handler).layer(DefaultBodyLimit::max(MAX_BODY_BYTES)),
    )
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SignupRequest {
    source: String,
    consent_version: String,
}

async fn handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(request): Json<SignupRequest>,
) -> Result<(StatusCode, Json<Value>), InvestorBackendError> {
    let privy = state
        .privy
        .as_ref()
        .ok_or(InvestorBackendError::PrivyUnconfigured)?;
    // Checked before the Privy calls, so a stale client costs nothing upstream.
    let source = WaitlistSource::parse(&request.source)
        .map_err(|_| InvestorBackendError::BadRequest("that waitlist is not open".into()))?;
    if request.consent_version != WAITLIST_CONSENT_VERSION.as_str() {
        return Err(InvestorBackendError::BadRequest(
            "the consent wording has changed; reload and try again".into(),
        ));
    }

    let did = authenticate(privy, &headers).await?;
    let user = fetch_user(privy, did.as_str()).await?;
    let email = privy_email(&user.linked_accounts).ok_or_else(|| {
        InvestorBackendError::BadRequest("your account has no email address".into())
    })?;

    state
        .records
        .record_waitlist_signup(&did, &email, source, WAITLIST_CONSENT_VERSION)
        .await
        .map_err(|error| match error {
            RecordsError::InvalidWaitlistSignup => InvestorBackendError::BadRequest(
                "your account's email address can't be used for the waitlist".into(),
            ),
            other => other.into(),
        })?;
    Ok((StatusCode::ACCEPTED, Json(json!({"ok": true}))))
}
