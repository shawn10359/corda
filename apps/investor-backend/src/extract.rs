//! Request extractors whose rejections go through [`crate::error`] like everything else.
//!
//! axum answers a malformed request itself, before any handler runs, and its plain-text body names
//! the struct field it choked on. These replace that body and keep its status, which separates
//! malformed JSON from JSON of the wrong shape.
//!
//! They reuse the names `Json` and `Query` so the leaky ones are not the ones in scope. Wrap any
//! new extractor the same way.

use axum::{
    extract::{FromRequest, FromRequestParts, Request},
    http::request::Parts,
    response::{IntoResponse, Response},
};
use serde::de::DeserializeOwned;

use crate::error::rejection_response;

pub struct Json<T>(pub T);

impl<T, S> FromRequest<S> for Json<T>
where
    T: DeserializeOwned,
    S: Send + Sync,
{
    type Rejection = Response;

    async fn from_request(request: Request, state: &S) -> Result<Self, Self::Rejection> {
        axum::Json::<T>::from_request(request, state)
            .await
            .map(|axum::Json(value)| Self(value))
            .map_err(|rejection| {
                rejection_response(
                    rejection.status(),
                    "request body is not valid for this endpoint",
                    &rejection.body_text(),
                )
            })
    }
}

/// So a handler can return `Json(..)` as well as take it.
impl<T: serde::Serialize> IntoResponse for Json<T> {
    fn into_response(self) -> Response {
        axum::Json(self.0).into_response()
    }
}

pub struct Query<T>(pub T);

impl<T, S> FromRequestParts<S> for Query<T>
where
    T: DeserializeOwned,
    S: Send + Sync,
{
    type Rejection = Response;

    async fn from_request_parts(parts: &mut Parts, state: &S) -> Result<Self, Self::Rejection> {
        axum::extract::Query::<T>::from_request_parts(parts, state)
            .await
            .map(|axum::extract::Query(value)| Self(value))
            .map_err(|rejection| {
                rejection_response(
                    rejection.status(),
                    "query string is not valid for this endpoint",
                    &rejection.body_text(),
                )
            })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{body::to_bytes, http::StatusCode, routing::get, Router};
    use serde::Deserialize;
    use serde_json::Value;
    use tower::ServiceExt;

    #[derive(Deserialize)]
    struct Paging {
        #[allow(dead_code)]
        page: u32,
    }

    async fn handler(Query(_): Query<Paging>) -> StatusCode {
        StatusCode::OK
    }

    /// corda-rr relays this body to a browser, so it must not name a struct field.
    #[tokio::test]
    async fn a_rejected_query_names_no_field() {
        let response = Router::new()
            .route("/", get(handler))
            .oneshot(
                Request::builder()
                    .uri("/?page=x")
                    .body(axum::body::Body::empty())
                    .expect("request"),
            )
            .await
            .expect("response");

        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        let bytes = to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("body");
        let rendered = String::from_utf8(bytes.to_vec()).expect("utf-8");
        assert!(!rendered.contains("page"), "{rendered}");
        assert!(!rendered.contains("invalid digit"), "{rendered}");

        let payload: Value = serde_json::from_str(&rendered).expect("json");
        assert_eq!(payload["error"], "bad_request");
        assert_eq!(payload["errorId"].as_str().expect("errorId").len(), 16);
    }
}
