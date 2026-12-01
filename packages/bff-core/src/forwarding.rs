use http::{header, HeaderMap};
use thiserror::Error;

const FORWARDED_HEADER_BLOCKLIST: &[&str] =
    &["host", "content-length", "connection", "transfer-encoding"];

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ForwardedResponse {
    pub status: u16,
    pub content_type_header: Option<String>,
    pub body: String,
}

#[derive(Debug, Error)]
pub enum ForwardingError {
    #[error("failed to send upstream request to {url}: {source}")]
    Request {
        url: String,
        #[source]
        source: reqwest::Error,
    },
    #[error("failed to read upstream response body from {url}: {source}")]
    ResponseBody {
        url: String,
        #[source]
        source: reqwest::Error,
    },
}

#[derive(Clone)]
pub struct HttpForwarder {
    client: reqwest::Client,
}

impl HttpForwarder {
    pub fn new(client: reqwest::Client) -> Self {
        Self { client }
    }

    pub async fn forward_get(
        &self,
        target_url: &str,
        incoming_headers: &HeaderMap,
        extra_headers: &[(&str, &str)],
    ) -> Result<ForwardedResponse, ForwardingError> {
        let mut request = self.client.get(target_url);
        request = apply_forwarded_headers(request, incoming_headers, extra_headers);

        let response = request
            .send()
            .await
            .map_err(|source| ForwardingError::Request {
                url: target_url.to_string(),
                source,
            })?;
        response_to_forwarded(target_url, response).await
    }

    pub async fn forward_post(
        &self,
        target_url: &str,
        raw_body: String,
        incoming_content_type_header: Option<&str>,
        incoming_headers: &HeaderMap,
        extra_headers: &[(&str, &str)],
    ) -> Result<ForwardedResponse, ForwardingError> {
        let mut request = self.client.post(target_url);
        request = apply_forwarded_headers(request, incoming_headers, extra_headers);
        if let Some(content_type) =
            incoming_content_type_header.filter(|value| !value.trim().is_empty())
        {
            request = request.header(header::CONTENT_TYPE.as_str(), content_type);
        }

        let response =
            request
                .body(raw_body)
                .send()
                .await
                .map_err(|source| ForwardingError::Request {
                    url: target_url.to_string(),
                    source,
                })?;
        response_to_forwarded(target_url, response).await
    }
}

impl Default for HttpForwarder {
    fn default() -> Self {
        Self::new(reqwest::Client::new())
    }
}

pub fn join_url(base_url: &str, path: &str) -> String {
    format!(
        "{}/{}",
        base_url.trim_end_matches('/'),
        path.trim_start_matches('/')
    )
}

fn apply_forwarded_headers(
    mut request: reqwest::RequestBuilder,
    incoming_headers: &HeaderMap,
    extra_headers: &[(&str, &str)],
) -> reqwest::RequestBuilder {
    for (name, value) in incoming_headers {
        let lower_name = name.as_str().to_ascii_lowercase();
        if lower_name == header::CONTENT_TYPE.as_str() {
            continue;
        }
        if FORWARDED_HEADER_BLOCKLIST.contains(&lower_name.as_str()) {
            continue;
        }
        request = request.header(name, value);
    }

    for (name, value) in extra_headers {
        request = request.header(*name, *value);
    }

    request
}

async fn response_to_forwarded(
    target_url: &str,
    response: reqwest::Response,
) -> Result<ForwardedResponse, ForwardingError> {
    let status = response.status().as_u16();
    let content_type_header = response
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .map(ToOwned::to_owned);
    let body = response
        .text()
        .await
        .map_err(|source| ForwardingError::ResponseBody {
            url: target_url.to_string(),
            source,
        })?;

    Ok(ForwardedResponse {
        status,
        content_type_header,
        body,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn joins_base_and_path() {
        assert_eq!(
            join_url("http://127.0.0.1:8281/", "/_local/curator/actions"),
            "http://127.0.0.1:8281/_local/curator/actions"
        );
    }
}
