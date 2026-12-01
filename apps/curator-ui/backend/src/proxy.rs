use axum::{
    body::Body,
    http::{
        header::{self, CONTENT_TYPE},
        HeaderMap, HeaderValue, StatusCode, Uri,
    },
    response::{IntoResponse, Response},
};
use bff_core::{join_url, ForwardedResponse};

use crate::{
    error::{bad_gateway, ApiError},
    state::AppState,
};

pub(crate) async fn proxy_get(
    state: &AppState,
    base_url: &str,
    path: &str,
    headers: &HeaderMap,
) -> Result<Response, ApiError> {
    let target_url = join_url(base_url, path);
    state
        .forwarder
        .forward_get(&target_url, headers, &[])
        .await
        .map(forwarded_into_response)
        .map_err(|error| bad_gateway("failed to fetch upstream curator data").cause(error))
}

pub(crate) async fn proxy_post_to_url(
    state: &AppState,
    target_url: &str,
    raw_body: String,
    headers: &HeaderMap,
    extra_headers: &[(&str, &str)],
) -> Result<Response, ApiError> {
    let content_type = headers
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok());
    state
        .forwarder
        .forward_post(target_url, raw_body, content_type, headers, extra_headers)
        .await
        .map(forwarded_into_response)
        .map_err(|error| bad_gateway("failed to forward curator request").cause(error))
}

pub(crate) fn append_original_query(path: &str, uri: &Uri) -> String {
    match uri.query() {
        Some(query) if path.contains('?') => format!("{path}&{query}"),
        Some(query) => format!("{path}?{query}"),
        None => path.to_string(),
    }
}

/// Turns an upstream reply into ours.
///
/// A success body passes through untouched. A failure body is the upstream describing itself, so
/// it is dropped — but the status survives, since flattening 404 into 502 makes a worse proxy.
pub(crate) fn forwarded_into_response(forwarded: ForwardedResponse) -> Response {
    let status = StatusCode::from_u16(forwarded.status).unwrap_or(StatusCode::BAD_GATEWAY);
    if !status.is_success() {
        return bad_gateway("upstream curator request failed")
            .cause(format!("http {status}: {}", forwarded.body))
            .with_status(status)
            .into_response();
    }

    let mut response = Response::new(Body::from(forwarded.body));
    *response.status_mut() = status;
    let content_type = forwarded
        .content_type_header
        .as_deref()
        .unwrap_or("application/json");
    if let Ok(value) = HeaderValue::from_str(content_type) {
        response.headers_mut().insert(header::CONTENT_TYPE, value);
    }
    response
}
