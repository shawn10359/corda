//! `POST /v1/auth/accept-agreement` — record the authenticated Privy user's acceptance of the
//! current terms in the investor records database. The DID comes from the verified access
//! token, never from the body. Re-accepting adds a row, so a retry is harmless.

use std::sync::Arc;

use crate::extract::Json;
use axum::{
    extract::State,
    http::{header::AUTHORIZATION, HeaderMap},
    routing::post,
    Router,
};
use investor_records::{Did, TermsAcceptance};
use jsonwebtoken::{decode, decode_header, Algorithm, Validation};
use serde::{Deserialize, Serialize};
use time::OffsetDateTime;

use crate::error::InvestorBackendError;
use crate::state::{AppState, PrivyClient};

pub fn router() -> Router<Arc<AppState>> {
    Router::new().route("/auth/accept-agreement", post(accept_handler))
}

/// Bump to force every user to re-sign. Kept in lockstep with corda-rr's
/// `src/lib/agreements.ts`.
const TERMS_VERSION: &str = "2.0";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Agreement {
    Terms,
}

impl Agreement {
    fn from_wire(s: &str) -> Option<Self> {
        match s {
            "terms" => Some(Self::Terms),
            _ => None,
        }
    }

    fn version(self) -> &'static str {
        match self {
            Self::Terms => TERMS_VERSION,
        }
    }
}

#[derive(Debug, Deserialize)]
pub struct AcceptRequest {
    pub agreement: String,
}

#[derive(Debug, Serialize)]
pub struct AcceptResponse {
    pub ok: bool,
    pub terms: TermsResponse,
}

/// Lockstep with corda-rr's `InvestorTerms` (src/lib/investor-records.ts).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TermsResponse {
    pub version: String,
    #[serde(with = "time::serde::rfc3339")]
    pub accepted_at: OffsetDateTime,
}

impl From<TermsAcceptance> for TermsResponse {
    fn from(a: TermsAcceptance) -> Self {
        Self {
            version: a.terms_version,
            accepted_at: a.accepted_at,
        }
    }
}

/// Subset of the Privy access-token claims we rely on.
#[derive(Debug, Deserialize)]
struct AccessTokenClaims {
    sub: Did,
}

/// Subset of the Privy user object we read back.
#[derive(Debug, Deserialize)]
pub(super) struct PrivyUser {
    #[serde(default)]
    pub(super) linked_accounts: Vec<LinkedAccount>,
}

#[derive(Debug, Deserialize)]
pub(super) struct LinkedAccount {
    #[serde(rename = "type")]
    pub(super) account_type: String,
    pub(super) chain_type: Option<String>,
    pub(super) address: Option<String>,
}

async fn accept_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(req): Json<AcceptRequest>,
) -> Result<Json<AcceptResponse>, InvestorBackendError> {
    let privy = state
        .privy
        .as_ref()
        .ok_or(InvestorBackendError::AgreementsUnconfigured)?;

    // Naming the closed set beats echoing an unbounded request string back.
    let agreement = Agreement::from_wire(&req.agreement)
        .ok_or_else(|| InvestorBackendError::BadRequest("agreement must be `terms`".into()))?;

    let did = authenticate(privy, &headers).await?;
    let terms = state
        .records
        .record_terms_acceptance(&did, agreement.version())
        .await?;

    Ok(Json(AcceptResponse {
        ok: true,
        terms: terms.into(),
    }))
}

pub(super) fn bearer_token(headers: &HeaderMap) -> Option<&str> {
    let raw = headers.get(AUTHORIZATION)?.to_str().ok()?;
    let (scheme, token) = raw.split_once(' ')?;
    if scheme.eq_ignore_ascii_case("bearer") && !token.is_empty() {
        Some(token.trim())
    } else {
        None
    }
}

/// Verify the ES256 access token against the app's JWKS and return the
/// caller's DID. Selects the verification key by the token's `kid` (Privy
/// publishes several), then validates issuer (`privy.io`), audience (the app
/// id) and expiry — a token for another app, or an expired one, is rejected.
pub(super) async fn verify_access_token(
    privy: &PrivyClient,
    token: &str,
) -> Result<Did, InvestorBackendError> {
    let kid = decode_header(token)
        .map_err(|e| InvestorBackendError::Unauthorized(format!("malformed token header: {e}")))?
        .kid
        .ok_or_else(|| InvestorBackendError::Unauthorized("token missing kid".into()))?;
    let key = privy.decoding_key_for_kid(&kid).await?;

    let mut validation = Validation::new(Algorithm::ES256);
    validation.set_issuer(&["privy.io"]);
    validation.set_audience(&[privy.config.app_id.as_str()]);

    let data = decode::<AccessTokenClaims>(token, &key, &validation)
        .map_err(|e| InvestorBackendError::Unauthorized(format!("invalid access token: {e}")))?;
    Ok(data.claims.sub)
}

pub(super) async fn authenticate(
    privy: &PrivyClient,
    headers: &HeaderMap,
) -> Result<Did, InvestorBackendError> {
    let token = bearer_token(headers)
        .ok_or_else(|| InvestorBackendError::Unauthorized("missing bearer token".into()))?;
    verify_access_token(privy, token).await
}

pub(super) async fn fetch_user(
    privy: &PrivyClient,
    user_id: &str,
) -> Result<PrivyUser, InvestorBackendError> {
    let url = format!("{}/api/v1/users/{}", privy.config.base_url, user_id);
    let res = privy
        .http
        .get(&url)
        .basic_auth(&privy.config.app_id, Some(privy.config.app_secret.reveal()))
        .header("privy-app-id", &privy.config.app_id)
        .send()
        .await
        .map_err(|e| InvestorBackendError::PrivyUpstream(format!("get user send: {e}")))?;

    if !res.status().is_success() {
        let status = res.status();
        return Err(InvestorBackendError::PrivyUpstream(format!(
            "get user http {status}"
        )));
    }

    res.json::<PrivyUser>()
        .await
        .map_err(|e| InvestorBackendError::PrivyUpstream(format!("get user decode: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agreement_parses_known_wire_values() {
        assert_eq!(Agreement::from_wire("terms"), Some(Agreement::Terms));
        assert_eq!(Agreement::from_wire("bogus"), None);
    }

    /// PROT-3246 retired the Master Loan Agreement / SLA. The wire value must no
    /// longer be accepted, so a stale client cannot write keys nothing reads.
    #[test]
    fn retired_sla_agreement_is_rejected() {
        assert_eq!(Agreement::from_wire("sla"), None);
    }

    #[test]
    fn terms_version_is_pinned() {
        assert_eq!(Agreement::Terms.version(), "2.0");
    }

    #[test]
    fn bearer_token_extracts_case_insensitively() {
        let mut headers = HeaderMap::new();
        headers.insert(AUTHORIZATION, "Bearer abc.def.ghi".parse().unwrap());
        assert_eq!(bearer_token(&headers), Some("abc.def.ghi"));

        headers.insert(AUTHORIZATION, "bearer xyz".parse().unwrap());
        assert_eq!(bearer_token(&headers), Some("xyz"));

        headers.insert(AUTHORIZATION, "Basic abc".parse().unwrap());
        assert_eq!(bearer_token(&headers), None);
    }
}
