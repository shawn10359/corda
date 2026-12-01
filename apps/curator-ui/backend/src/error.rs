//! The one place a failure becomes a response.
//!
//! [`IntoResponse`] here is the only code in the crate that writes an error body. These two look
//! alike and are not:
//!
//! ```ignore
//! bad_request("invalid vault config").detail("at least one field must be provided")  // to the caller
//! bad_request("invalid request JSON").cause(serde_error)                             // to the log
//! ```

use std::fmt::Display;

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use bff_core::{ApiErrorResponse, ErrorId};

/// A failed request, and everything known about why. `Debug` is for tests, never for a response.
#[derive(Debug)]
pub(crate) struct ApiError {
    status: StatusCode,
    /// `&'static str` so no runtime value can reach it — the compiler rejects the `format!` that
    /// would otherwise creep in here over time.
    message: &'static str,
    /// Author-written, for the caller to act on. Never an error's `Display`.
    detail: Option<String>,
    /// What actually went wrong. Logged, never serialized.
    cause: Option<String>,
    id: ErrorId,
}

impl ApiError {
    fn new(status: StatusCode, message: &'static str) -> Self {
        Self {
            status,
            message,
            detail: None,
            cause: None,
            id: ErrorId::new(),
        }
    }

    /// Adds text the caller is meant to read. Passing an error through here defeats the module;
    /// that is what [`cause`](Self::cause) is for.
    pub(crate) fn detail(mut self, detail: impl Into<String>) -> Self {
        self.detail = Some(detail.into());
        self
    }

    /// Attaches the real failure. Reaches the log and stops there, so it can hold anything.
    pub(crate) fn cause(mut self, cause: impl Display) -> Self {
        self.cause = Some(cause.to_string());
        self
    }

    /// Relays an upstream's status while its body is dropped — a 404 still has to read as one.
    pub(crate) fn with_status(mut self, status: StatusCode) -> Self {
        self.status = status;
        self
    }
}

/// The enumerable code a caller branches on. Derived from the status so it cannot drift.
fn code_for(status: StatusCode) -> &'static str {
    match status {
        StatusCode::BAD_REQUEST => "bad_request",
        // The extractors relay axum's status, which distinguishes these three.
        StatusCode::UNPROCESSABLE_ENTITY => "unprocessable_entity",
        StatusCode::UNSUPPORTED_MEDIA_TYPE => "unsupported_media_type",
        StatusCode::PAYLOAD_TOO_LARGE => "payload_too_large",
        StatusCode::UNAUTHORIZED => "unauthorized",
        StatusCode::FORBIDDEN => "forbidden",
        StatusCode::BAD_GATEWAY => "bad_gateway",
        StatusCode::SERVICE_UNAVAILABLE => "service_unavailable",
        StatusCode::NOT_FOUND => "not_found",
        StatusCode::CONFLICT => "conflict",
        StatusCode::TOO_MANY_REQUESTS => "too_many_requests",
        // `with_status` relays an upstream's status, so this arm sees codes no call site names.
        // Reporting one of those as `internal_error` would tell a caller the server faulted when
        // the upstream simply refused them, so fall back by class instead.
        other if other.is_client_error() => "bad_request",
        _ => "internal_error",
    }
}

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        // `warn` not `error`: routine 4xx should not reach the alert path.
        tracing::warn!(
            error_id = %self.id,
            status = %self.status,
            message = self.message,
            detail = self.detail.as_deref().unwrap_or("-"),
            cause = self.cause.as_deref().unwrap_or("-"),
            "request failed"
        );

        let body = ApiErrorResponse {
            status: "error".to_string(),
            code: code_for(self.status).to_string(),
            message: self.message.to_string(),
            detail: self.detail,
            error_id: self.id.to_string(),
        };
        (self.status, Json(body)).into_response()
    }
}

pub(crate) fn bad_request(message: &'static str) -> ApiError {
    ApiError::new(StatusCode::BAD_REQUEST, message)
}

pub(crate) fn bad_gateway(message: &'static str) -> ApiError {
    ApiError::new(StatusCode::BAD_GATEWAY, message)
}

pub(crate) fn conflict(message: &'static str) -> ApiError {
    ApiError::new(StatusCode::CONFLICT, message)
}

pub(crate) fn unauthorized(message: &'static str) -> ApiError {
    ApiError::new(StatusCode::UNAUTHORIZED, message)
}

/// Authenticated, but not allowed. Distinct from [`unauthorized`] so the SPA can tell "sign in"
/// apart from "your role does not cover this".
pub(crate) fn forbidden(message: &'static str) -> ApiError {
    ApiError::new(StatusCode::FORBIDDEN, message)
}

pub(crate) fn service_unavailable(message: &'static str) -> ApiError {
    ApiError::new(StatusCode::SERVICE_UNAVAILABLE, message)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::to_bytes;
    use serde_json::Value;

    async fn body_of(error: ApiError) -> Value {
        let response = error.into_response();
        let bytes = to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("body");
        serde_json::from_slice(&bytes).expect("json")
    }

    /// The whole point of the module.
    #[tokio::test]
    async fn cause_never_reaches_the_body() {
        let body = body_of(
            bad_gateway("failed to fetch upstream curator data")
                .cause("error sending request for url (http://indexer.internal:8080/api/deposits)"),
        )
        .await;

        let rendered = body.to_string();
        assert!(!rendered.contains("indexer.internal"), "{rendered}");
        assert!(!rendered.contains("error sending request"), "{rendered}");
        assert_eq!(body["message"], "failed to fetch upstream curator data");
        assert_eq!(body["detail"], Value::Null);
    }

    #[tokio::test]
    async fn detail_reaches_the_body() {
        let body = body_of(bad_request("invalid vault config").detail("at least one field")).await;
        assert_eq!(body["detail"], "at least one field");
    }

    #[tokio::test]
    async fn every_error_carries_an_id_and_a_code() {
        let body = body_of(forbidden("not permitted")).await;
        assert_eq!(body["code"], "forbidden");
        assert_eq!(body["status"], "error");
        assert_eq!(
            body["errorId"].as_str().expect("errorId").len(),
            16,
            "{body}"
        );
    }

    /// Two failures sharing an id would point at the wrong log line.
    #[tokio::test]
    async fn ids_differ_between_errors() {
        let first = body_of(bad_request("invalid request JSON")).await;
        let second = body_of(bad_request("invalid request JSON")).await;
        assert_ne!(first["errorId"], second["errorId"]);
    }
}
