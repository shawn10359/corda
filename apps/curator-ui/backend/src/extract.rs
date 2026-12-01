//! Request extractors whose rejections go through [`crate::error`] like everything else.
//!
//! An axum extractor answers a malformed request itself, before any handler runs, and its
//! plain-text body names the struct field it choked on. No care inside a handler reaches that.
//!
//! These reuse the names `Json` and `Query` so the leaky ones are not the ones in scope. Wrap any
//! new extractor the same way.

use axum::{
    extract::{FromRequest, FromRequestParts, Request},
    http::request::Parts,
    response::{IntoResponse, Response},
};
use serde::de::DeserializeOwned;

use crate::error::{bad_request, ApiError};

pub(crate) struct Json<T>(pub(crate) T);

impl<T, S> FromRequest<S> for Json<T>
where
    T: DeserializeOwned,
    S: Send + Sync,
{
    type Rejection = ApiError;

    async fn from_request(request: Request, state: &S) -> Result<Self, Self::Rejection> {
        axum::Json::<T>::from_request(request, state)
            .await
            .map(|axum::Json(value)| Self(value))
            .map_err(|rejection| {
                // Keep axum's status: it separates malformed JSON (400) from the wrong shape (422)
                // and an absent content-type (415), which says nothing about our structs.
                bad_request("invalid request body")
                    .detail("body must be JSON matching this endpoint's schema")
                    .cause(rejection.body_text())
                    .with_status(rejection.status())
            })
    }
}

/// So a handler can return `Json(..)` as well as take it.
impl<T: serde::Serialize> IntoResponse for Json<T> {
    fn into_response(self) -> Response {
        axum::Json(self.0).into_response()
    }
}

pub(crate) struct Query<T>(pub(crate) T);

impl<T, S> FromRequestParts<S> for Query<T>
where
    T: DeserializeOwned,
    S: Send + Sync,
{
    type Rejection = ApiError;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        axum::extract::Query::<T>::from_request_parts(parts, state)
            .await
            .map(|axum::extract::Query(value)| Self(value))
            .map_err(|rejection| {
                bad_request("invalid query string")
                    .cause(rejection.body_text())
                    .with_status(rejection.status())
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::to_bytes, http::StatusCode, routing::post, Router};
    use serde::Deserialize;
    use serde_json::Value;
    use tower::ServiceExt;

    #[derive(Deserialize)]
    struct Body {
        #[allow(dead_code)]
        wallet_address: String,
    }

    async fn handler(Json(_): Json<Body>) -> StatusCode {
        StatusCode::OK
    }

    /// The field name is the shape of an internal struct, and axum prints it by default.
    #[tokio::test]
    async fn a_rejected_body_names_no_field() {
        let response = Router::new()
            .route("/", post(handler))
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/")
                    .header("content-type", "application/json")
                    .body(axum::body::Body::from("{}"))
                    .expect("request"),
            )
            .await
            .expect("response");

        // A body that parses but does not fit the struct is axum's `JsonDataError`, i.e. 422.
        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
        let bytes = to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("body");
        let rendered = String::from_utf8(bytes.to_vec()).expect("utf-8");
        assert!(!rendered.contains("wallet_address"), "{rendered}");
        assert!(!rendered.contains("line 1 column"), "{rendered}");

        let payload: Value = serde_json::from_str(&rendered).expect("json");
        assert_eq!(payload["code"], "unprocessable_entity");
        assert_eq!(payload["errorId"].as_str().expect("errorId").len(), 16);
    }
}
