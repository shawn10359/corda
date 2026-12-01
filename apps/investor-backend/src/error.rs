//! Single error type for the whole service.
//!
//! Each variant maps to a stable HTTP status + machine-readable `error` tag
//! that the UI (or any caller) can switch on without parsing free-form
//! messages.
//!
//! The variant's own `Display` is for the log. What reaches the caller is
//! [`InvestorBackendError::public_message`], fixed text per variant.

use axum::http::{header, HeaderValue, StatusCode};
use axum::response::{IntoResponse, Response};
use bff_core::ErrorId;
use serde::Serialize;
use thiserror::Error;

#[derive(Debug, Error)]
pub enum InvestorBackendError {
    #[error(transparent)]
    Config(#[from] crate::config::ConfigError),

    #[error("failed to load attestation signer: {0}")]
    SignerLoad(String),

    #[error("vault not found at {0}")]
    VaultNotFound(String),

    #[error("vault account is malformed: {0}")]
    VaultMalformed(String),

    #[error("oracle price feed not found")]
    OraclePriceFeedNotFound,

    #[error("oracle price feed is malformed: {0}")]
    OracleMalformed(String),

    #[error("solana rpc error: {0}")]
    Rpc(String),

    #[error("invalid request: {0}")]
    BadRequest(String),

    #[error("attestation signing failed: {0}")]
    AttestationSign(String),

    #[error("attestation blocked by screening: {0}")]
    ScreeningBlocked(String),

    #[error("attestation gateway error: {0}")]
    GatewayUpstream(String),

    #[error("rewards integration not configured")]
    RewardsUnconfigured,

    #[error("rewards upstream error: {0}")]
    RewardsUpstream(String),

    #[error("agreements integration not configured")]
    AgreementsUnconfigured,

    #[error("privy integration not configured")]
    PrivyUnconfigured,

    #[error("unauthorized: {0}")]
    Unauthorized(String),

    #[error("privy upstream error: {0}")]
    PrivyUpstream(String),

    #[error("investor records: {0}")]
    Records(#[from] investor_records::RecordsError),

    #[error("notify signups not configured")]
    NotifyUnconfigured,

    #[error("notify signup rejected: {0:?}")]
    NotifyRejected(NotifyRejection),

    #[error("turnstile upstream error: {0}")]
    TurnstileUpstream(String),

    #[error("rate limited for {0:?}")]
    RateLimited(std::time::Duration),

    /// A server-side fault: encoding, signing or serialising something we built.
    #[error("internal error: {0}")]
    Internal(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum NotifyRejection {
    InvalidRequest,
    InvalidEmail,
    InvalidVault,
    CaptchaFailed,
}

impl NotifyRejection {
    fn code(self) -> &'static str {
        match self {
            Self::InvalidRequest => "invalid_request",
            Self::InvalidEmail => "invalid_email",
            Self::InvalidVault => "invalid_vault",
            Self::CaptchaFailed => "captcha_failed",
        }
    }

    fn message(self) -> &'static str {
        match self {
            Self::InvalidRequest => "the signup request is not valid",
            Self::InvalidEmail => "that email address is not valid",
            Self::InvalidVault => "that vault is not open for signups",
            Self::CaptchaFailed => "the human check did not pass",
        }
    }
}

#[derive(Debug, Serialize)]
struct ErrorBody {
    error: &'static str,
    message: String,
    /// Ties this response to the log line holding the real cause.
    #[serde(rename = "errorId")]
    error_id: String,
}

impl InvestorBackendError {
    /// What the caller is told. Fixed per variant, except the two whose
    /// payload is written for the caller: `BadRequest` describes their own
    /// request, and `ScreeningBlocked` says why screening refused them.
    fn public_message(&self) -> &str {
        match self {
            Self::BadRequest(message) | Self::ScreeningBlocked(message) => message,
            Self::Config(_)
            | Self::SignerLoad(_)
            | Self::AttestationSign(_)
            | Self::Internal(_) => "the request could not be completed",
            Self::GatewayUpstream(_) => "the compliance gateway is unavailable",
            Self::VaultNotFound(_) => "vault not found",
            Self::OraclePriceFeedNotFound => "oracle price feed not found",
            Self::VaultMalformed(_) | Self::OracleMalformed(_) => {
                "on-chain account could not be read"
            }
            Self::Rpc(_) => "the Solana RPC endpoint is unavailable",
            Self::RewardsUnconfigured => "rewards are not configured",
            Self::RewardsUpstream(_) => "the rewards provider is unavailable",
            Self::AgreementsUnconfigured => "agreements are not configured",
            Self::PrivyUnconfigured => "the identity provider is not configured",
            Self::Unauthorized(_) => "not authorised",
            Self::PrivyUpstream(_) => "the identity provider is unavailable",
            Self::Records(_) => "investor records are unavailable",
            Self::NotifyUnconfigured => "signups are not available",
            Self::NotifyRejected(rejection) => rejection.message(),
            Self::TurnstileUpstream(_) => "the human check is unavailable",
            Self::RateLimited(_) => "too many requests, try again later",
        }
    }
}

/// The response for a failure that happens before a handler runs, i.e. an extractor rejection,
/// which never becomes an [`InvestorBackendError`]. Minting the id here keeps the one in the body
/// and the one beside the cause the same.
pub fn rejection_response(status: StatusCode, public: &'static str, cause: &str) -> Response {
    let error_id = ErrorId::new();
    tracing::warn!(%error_id, cause, %status, "request rejected before the handler");
    let body = ErrorBody {
        error: "bad_request",
        message: public.to_string(),
        error_id: error_id.to_string(),
    };
    (status, axum::Json(body)).into_response()
}

impl IntoResponse for InvestorBackendError {
    fn into_response(self) -> Response {
        let (status, code) = match &self {
            Self::Config(_)
            | Self::SignerLoad(_)
            | Self::AttestationSign(_)
            | Self::Internal(_) => (StatusCode::INTERNAL_SERVER_ERROR, "internal"),
            // Investor failed Hypernative screening at the gateway. Distinct
            // code so the UI can show a "not permitted" state, not a generic
            // failure.
            Self::ScreeningBlocked(_) => (StatusCode::FORBIDDEN, "screening_blocked"),
            Self::GatewayUpstream(_) => (StatusCode::BAD_GATEWAY, "gateway_upstream"),
            Self::VaultNotFound(_) | Self::OraclePriceFeedNotFound => {
                (StatusCode::NOT_FOUND, "not_found")
            }
            Self::VaultMalformed(_) | Self::OracleMalformed(_) => {
                (StatusCode::BAD_GATEWAY, "upstream_decode")
            }
            Self::Rpc(_) => (StatusCode::BAD_GATEWAY, "rpc"),
            Self::BadRequest(_) => (StatusCode::BAD_REQUEST, "bad_request"),
            Self::RewardsUnconfigured => (StatusCode::SERVICE_UNAVAILABLE, "rewards_unconfigured"),
            Self::RewardsUpstream(_) => (StatusCode::BAD_GATEWAY, "rewards_upstream"),
            Self::AgreementsUnconfigured => {
                (StatusCode::SERVICE_UNAVAILABLE, "agreements_unconfigured")
            }
            Self::PrivyUnconfigured => (StatusCode::SERVICE_UNAVAILABLE, "privy_unconfigured"),
            Self::Unauthorized(_) => (StatusCode::UNAUTHORIZED, "unauthorized"),
            Self::PrivyUpstream(_) => (StatusCode::BAD_GATEWAY, "privy_upstream"),
            Self::Records(_) => (StatusCode::SERVICE_UNAVAILABLE, "records_unavailable"),
            Self::NotifyUnconfigured => (StatusCode::SERVICE_UNAVAILABLE, "notify_unconfigured"),
            Self::NotifyRejected(rejection) => (StatusCode::BAD_REQUEST, rejection.code()),
            Self::TurnstileUpstream(_) => (StatusCode::BAD_GATEWAY, "turnstile_upstream"),
            Self::RateLimited(_) => (StatusCode::TOO_MANY_REQUESTS, "rate_limited"),
        };

        // `warn` not `error`: routine 4xx should not reach the alert path.
        let error_id = ErrorId::new();
        tracing::warn!(
            %error_id,
            error = ?self,
            cause = %self,
            status = %status,
            "request failed"
        );

        let body = ErrorBody {
            error: code,
            message: self.public_message().to_string(),
            error_id: error_id.to_string(),
        };
        let mut response = (status, axum::Json(body)).into_response();
        if let Self::RateLimited(retry_after) = self {
            let seconds = retry_after.as_secs() + u64::from(retry_after.subsec_nanos() > 0);
            response
                .headers_mut()
                .insert(header::RETRY_AFTER, HeaderValue::from(seconds.max(1)));
        }
        response
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;
    use investor_records::RecordsError;
    use std::time::Duration;

    async fn body_of(err: InvestorBackendError) -> serde_json::Value {
        let bytes = to_bytes(err.into_response().into_body(), usize::MAX)
            .await
            .expect("body");
        serde_json::from_slice(&bytes).expect("json")
    }

    /// Every variant carrying an upstream's words or our own internals must answer with fixed
    /// text, or the split is decorative.
    #[tokio::test]
    async fn carried_text_never_reaches_the_body() {
        let leaky = [
            InvestorBackendError::Rpc(
                "error sending request for url (http://rpc.internal:8899)".into(),
            ),
            InvestorBackendError::PrivyUpstream(
                "get user send: https://auth.privy.io/api/v1/users/did:privy:abc123".into(),
            ),
            InvestorBackendError::RewardsUpstream("send: https://api.fuul.xyz/v1/points".into()),
            InvestorBackendError::GatewayUpstream(
                "http 500: <html>internal gateway trace</html>".into(),
            ),
            InvestorBackendError::SignerLoad("read /etc/investor-backend/payer.json".into()),
            InvestorBackendError::Internal("serialize transaction: io error".into()),
            InvestorBackendError::Unauthorized("invalid access token: ExpiredSignature".into()),
            InvestorBackendError::VaultMalformed("expected at least 320 bytes, got 8".into()),
            InvestorBackendError::Records(RecordsError::Timeout(Duration::from_secs(2))),
            InvestorBackendError::TurnstileUpstream(
                "siteverify send: https://challenges.cloudflare.com/turnstile/v0/siteverify".into(),
            ),
        ];

        for error in leaky {
            let rendered = body_of(error).await.to_string();
            for secret in [
                "rpc.internal",
                "privy.io",
                "fuul.xyz",
                "did:privy",
                "<html>",
                "/etc/investor-backend",
                "io error",
                "ExpiredSignature",
                "320 bytes",
                "2s",
                "challenges.cloudflare.com",
            ] {
                assert!(!rendered.contains(secret), "{secret} leaked in {rendered}");
            }
            assert_eq!(rendered.matches("errorId").count(), 1, "{rendered}");
        }
    }

    /// The two exceptions, whose text is written for the caller.
    #[tokio::test]
    async fn caller_facing_text_survives() {
        let body = body_of(InvestorBackendError::BadRequest(
            "vault deposits are paused".into(),
        ))
        .await;
        assert_eq!(body["message"], "vault deposits are paused");
        assert_eq!(body["error"], "bad_request");

        let body = body_of(InvestorBackendError::ScreeningBlocked(
            "investor address did not pass screening".into(),
        ))
        .await;
        assert_eq!(body["message"], "investor address did not pass screening");
    }

    /// We only assert on status codes here — the body wire format is
    /// covered by route-level integration tests that round-trip JSON via
    /// `axum::body::to_bytes`, which keeps this unit suite dependency-free.
    fn status_for(err: InvestorBackendError) -> StatusCode {
        err.into_response().status()
    }

    #[test]
    fn vault_not_found_is_404() {
        assert_eq!(
            status_for(InvestorBackendError::VaultNotFound("8WHC...".into())),
            StatusCode::NOT_FOUND
        );
    }

    #[test]
    fn oracle_not_found_is_404() {
        assert_eq!(
            status_for(InvestorBackendError::OraclePriceFeedNotFound),
            StatusCode::NOT_FOUND
        );
    }

    #[test]
    fn rpc_failure_is_502() {
        assert_eq!(
            status_for(InvestorBackendError::Rpc("timeout".into())),
            StatusCode::BAD_GATEWAY
        );
    }

    #[test]
    fn malformed_account_is_502() {
        assert_eq!(
            status_for(InvestorBackendError::VaultMalformed("size mismatch".into())),
            StatusCode::BAD_GATEWAY
        );
    }

    #[test]
    fn bad_request_is_400() {
        assert_eq!(
            status_for(InvestorBackendError::BadRequest("missing field".into())),
            StatusCode::BAD_REQUEST
        );
    }

    #[test]
    fn signer_load_is_500() {
        assert_eq!(
            status_for(InvestorBackendError::SignerLoad("bad bytes".into())),
            StatusCode::INTERNAL_SERVER_ERROR
        );
    }

    #[test]
    fn screening_blocked_is_403() {
        assert_eq!(
            status_for(InvestorBackendError::ScreeningBlocked("sanctioned".into())),
            StatusCode::FORBIDDEN
        );
    }

    #[test]
    fn gateway_upstream_is_502() {
        assert_eq!(
            status_for(InvestorBackendError::GatewayUpstream("timeout".into())),
            StatusCode::BAD_GATEWAY
        );
    }

    #[test]
    fn records_failure_is_503() {
        assert_eq!(
            status_for(InvestorBackendError::Records(RecordsError::Timeout(
                Duration::from_secs(2)
            ))),
            StatusCode::SERVICE_UNAVAILABLE
        );
    }
}
