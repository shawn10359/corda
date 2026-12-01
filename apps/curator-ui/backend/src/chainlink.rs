//! Minimal Chainlink Data Streams REST client: enough to pull the latest signed
//! report for one feed.
//!
//! Deliberately hand-rolled rather than pulling in `chainlink-data-streams-sdk`.
//! The SDK's value is its websocket streaming and report decoding; neither is
//! wanted here — the on-chain verifier decodes the report, and this backend fetches
//! on demand rather than streaming. All that is actually needed is an HMAC-signed
//! GET, and `reqwest`/`hmac`/`sha2`/`hex` are already dependencies. The report
//! *type* still comes from `chainlink-data-streams-report`, which the oracle
//! wrapper program already depends on, so the wire shape stays in one place.

use hmac::{Hmac, Mac};
use serde::Deserialize;
use sha2::{Digest, Sha256};
use std::time::{SystemTime, UNIX_EPOCH};

use chainlink_data_streams_report::report::Report;

type HmacSha256 = Hmac<Sha256>;

const REPORTS_LATEST_PATH: &str = "/api/v1/reports/latest";

#[derive(Debug, Deserialize)]
struct ReportResponse {
    report: Report,
}

/// Credentials and endpoint for the Data Streams REST API.
#[derive(Debug, Clone)]
pub struct ChainlinkSettings {
    pub rest_url: String,
    pub api_key: String,
    pub api_secret: String,
}

/// The signature Data Streams expects, hex-encoded.
///
/// It signs `"<method> <path> <sha256(body)> <client_id> <timestamp>"`, where
/// `path` includes the query string and `timestamp` is unix **milliseconds**.
/// Signing the query means the feed id is covered, so a signature cannot be
/// replayed against a different feed.
fn sign(
    method: &str,
    path: &str,
    body: &[u8],
    api_key: &str,
    timestamp_millis: u128,
    api_secret: &str,
) -> Result<String, String> {
    let body_hash = hex::encode(Sha256::digest(body));
    let message = format!("{method} {path} {body_hash} {api_key} {timestamp_millis}");
    let mut mac = HmacSha256::new_from_slice(api_secret.as_bytes())
        .map_err(|error| format!("build Chainlink HMAC: {error}"))?;
    mac.update(message.as_bytes());
    Ok(hex::encode(mac.finalize().into_bytes()))
}

fn now_millis() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system clock is after UNIX_EPOCH")
        .as_millis()
}

/// The latest signed report for `feed_id` (a `0x`-prefixed 32-byte hex string).
///
/// Returns the report as served, un-decoded: the on-chain verifier is what
/// validates it, so decoding here would only add a way to disagree.
pub async fn fetch_latest_report(
    http: &reqwest::Client,
    settings: &ChainlinkSettings,
    feed_id: &str,
) -> Result<Report, String> {
    let path = format!("{REPORTS_LATEST_PATH}?feedID={feed_id}");
    let timestamp = now_millis();
    let signature = sign(
        "GET",
        &path,
        b"",
        &settings.api_key,
        timestamp,
        &settings.api_secret,
    )?;

    let response = http
        .get(format!("{}{REPORTS_LATEST_PATH}", settings.rest_url))
        .query(&[("feedID", feed_id)])
        .header("Authorization", &settings.api_key)
        .header("X-Authorization-Timestamp", timestamp.to_string())
        .header("X-Authorization-Signature-SHA256", signature)
        .send()
        .await
        .map_err(|error| format!("call Chainlink Data Streams: {error}"))?;

    let status = response.status();
    if !status.is_success() {
        let body = response.text().await.unwrap_or_default();
        // 401 here is nearly always a clock skew or a secret mismatch rather than
        // a missing permission, so say so — the API's own message is just "Unauthorized".
        let hint = if status == reqwest::StatusCode::UNAUTHORIZED {
            " (check the API key/secret, and that this host's clock is accurate — the timestamp is signed)"
        } else {
            ""
        };
        return Err(format!(
            "Chainlink Data Streams returned {status} for feed {feed_id}{hint}: {body}"
        ));
    }

    let parsed: ReportResponse = response
        .json()
        .await
        .map_err(|error| format!("decode Chainlink report for feed {feed_id}: {error}"))?;
    Ok(parsed.report)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Vectors lifted from chainlink-data-streams-sdk's own auth tests, so this
    /// hand-rolled signer is checked against the reference implementation rather
    /// than against itself. A mismatch here means every request would 401.
    #[test]
    fn signature_matches_the_reference_implementation() {
        assert_eq!(
            sign(
                "GET",
                "/api/v1/feeds",
                b"",
                "clientId",
                1718885772,
                "userSecret"
            )
            .unwrap(),
            "e9b2aa1deb13b2abd078353a5e335b2f50307159ad28b433157d2c74dbab2072",
        );
        assert_eq!(
            sign("POST", "/api/v1/feeds", b"", "clientId1", 12000, "secret1").unwrap(),
            "31b48ebdb13802b58978cd89eca0c3c68ddccf85392e703b55942544e7203d3d",
        );
        assert_eq!(
            sign(
                "POST",
                "/api/v1/reports/bulk",
                b"{\"attr1\": \"value1\",\"attr2\": [1,2,3]}",
                "clientId2",
                1718885772,
                "secret2",
            )
            .unwrap(),
            "37190febe20b6f3662f6abbfa3a7085ad705ac64e88bde8c1a01a635859e6cf7",
        );
    }

    /// The query string is part of the signed path, so two feeds must not produce
    /// the same signature — otherwise a captured signature would be replayable
    /// against any feed.
    #[test]
    fn feed_id_is_covered_by_the_signature() {
        let a = sign(
            "GET",
            "/api/v1/reports/latest?feedID=0xaa",
            b"",
            "k",
            1,
            "s",
        )
        .unwrap();
        let b = sign(
            "GET",
            "/api/v1/reports/latest?feedID=0xbb",
            b"",
            "k",
            1,
            "s",
        )
        .unwrap();
        assert_ne!(a, b);
    }
}
