use std::fmt::Display;

use url::Url;

/// Characters that end a URL in an error message. A URL can contain these too, so a URL may be cut
/// short, but that only loses detail. Stopping too late could leak part of the query string.
const TERMINATORS: [char; 5] = [')', '"', '\'', '>', '`'];

/// Renders `error` with every URL in it cut back to scheme and host.
pub fn redact_urls(error: impl Display) -> String {
    let rendered = error.to_string();
    let mut redacted = String::with_capacity(rendered.len());
    let mut rest = rendered.as_str();

    loop {
        let Some(start) = ["https://", "http://", "wss://", "ws://"]
            .iter()
            .filter_map(|scheme| rest.find(scheme))
            .min()
        else {
            redacted.push_str(rest);
            return redacted;
        };

        let end = rest[start..]
            .find(|character: char| character.is_whitespace() || TERMINATORS.contains(&character))
            .map_or(rest.len(), |offset| start + offset);

        redacted.push_str(&rest[..start]);
        match Url::parse(&rest[start..end]) {
            Ok(url) => redacted.push_str(&url.origin().ascii_serialization()),
            Err(_) => redacted.push_str(&rest[start..end]),
        }
        rest = &rest[end..];
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The easiest way to get a real `reqwest::Error` with a URL: connect to a closed local port.
    async fn transport_error() -> reqwest::Error {
        reqwest::Client::new()
            .get("http://127.0.0.1:1/?api-key=deadbeef")
            .send()
            .await
            .expect_err("a closed port cannot answer")
    }

    #[tokio::test]
    async fn redacts_a_transport_error() {
        let error = transport_error().await;
        assert!(
            error.to_string().contains("deadbeef"),
            "reqwest stopped embedding the url, so this asserts nothing: {error}"
        );

        let redacted = redact_urls(&error);
        assert!(!redacted.contains("deadbeef"), "{redacted}");
        assert!(redacted.contains("http://127.0.0.1:1"), "{redacted}");
    }

    /// As callers use it, with the URL inside a longer message.
    #[tokio::test]
    async fn redacts_a_url_in_the_middle_of_a_message() {
        let redacted = redact_urls(format!(
            "read account 8WHC: {} (retrying)",
            transport_error().await
        ));

        assert!(!redacted.contains("deadbeef"), "{redacted}");
        assert!(redacted.starts_with("read account 8WHC: "), "{redacted}");
        assert!(redacted.ends_with(" (retrying)"), "{redacted}");
    }

    #[test]
    fn redacts_an_api_key_in_a_query_string() {
        let message = "attempt 1/5 failed: RPC response error -32002 for url \
            (https://devnet.helius-rpc.com/?api-key=deadbeef): timed out";

        let redacted = redact_urls(message);

        assert!(!redacted.contains("deadbeef"), "{redacted}");
        assert_eq!(
            redacted,
            "attempt 1/5 failed: RPC response error -32002 for url \
                (https://devnet.helius-rpc.com): timed out"
        );
    }

    /// Some providers put the key in the path instead of the query string.
    #[test]
    fn redacts_a_path() {
        assert_eq!(
            redact_urls("error sending request for url (https://rpc.example/v3/deadbeef)"),
            "error sending request for url (https://rpc.example)"
        );
    }

    /// A `reqwest` error's `Debug` quotes the URL instead of using parentheses, and a message can
    /// contain more than one URL.
    #[test]
    fn redacts_every_url_in_a_message() {
        assert_eq!(
            redact_urls(
                r#"Error { url: "https://rpc.example/?api-key=deadbeef", websocket: "wss://rpc.example/?api-key=deadbeef" }"#
            ),
            r#"Error { url: "https://rpc.example", websocket: "wss://rpc.example" }"#
        );
    }

    #[test]
    fn leaves_a_message_without_a_url_alone() {
        assert_eq!(redact_urls("no endpoint here"), "no endpoint here");
    }
}
