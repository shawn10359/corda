//! Inbound webhook signature verification.
//!
//! Both webhooks authenticate the *raw request body* with an HMAC before the
//! payload is parsed or acted on, so a forged body can never reach the
//! whitelisting path. Verification is constant-time (via `verify_slice` / a
//! constant-time byte compare) to avoid timing oracles on the tag.

use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use hmac::{Hmac, Mac};
use sha2::{Sha256, Sha512};

type HmacSha256 = Hmac<Sha256>;
type HmacSha512 = Hmac<Sha512>;

/// Verify a Sumsub webhook `X-Payload-Digest` over the raw body.
///
/// `alg` is the `X-Payload-Digest-Alg` header. Sumsub's legacy default is
/// `HMAC_SHA1_HEX`, which we deliberately reject — configure the webhook to use
/// `HMAC_SHA256_HEX` (or `HMAC_SHA512_HEX`) so we don't pull in SHA-1.
pub(crate) fn verify_sumsub_digest(
    secret: &str,
    alg: &str,
    provided_hex: &str,
    body: &[u8],
) -> Result<(), String> {
    let provided =
        hex::decode(provided_hex.trim()).map_err(|_| "digest is not valid hex".to_string())?;
    match alg {
        "HMAC_SHA256_HEX" => verify_sha256(secret.as_bytes(), body, &provided),
        "HMAC_SHA512_HEX" => verify_sha512(secret.as_bytes(), body, &provided),
        other => Err(format!(
            "unsupported Sumsub digest algorithm {other}; configure the webhook to use \
             HMAC_SHA256_HEX"
        )),
    }
}

fn verify_sha256(key: &[u8], body: &[u8], tag: &[u8]) -> Result<(), String> {
    let mut mac = HmacSha256::new_from_slice(key).map_err(|_| "invalid hmac key".to_string())?;
    mac.update(body);
    mac.verify_slice(tag)
        .map_err(|_| "signature mismatch".to_string())
}

fn verify_sha512(key: &[u8], body: &[u8], tag: &[u8]) -> Result<(), String> {
    let mut mac = HmacSha512::new_from_slice(key).map_err(|_| "invalid hmac key".to_string())?;
    mac.update(body);
    mac.verify_slice(tag)
        .map_err(|_| "signature mismatch".to_string())
}

/// Verify a Privy webhook signature. Privy signs via Svix: the secret is
/// `whsec_<base64 key>`, the signed content is `{id}.{timestamp}.{body}`, and
/// the `svix-signature` header is a space-separated list of `v1,<base64 tag>`
/// entries (a secret can be rotated, so several may be present — any match is
/// sufficient).
pub(crate) fn verify_svix_signature(
    secret: &str,
    msg_id: &str,
    timestamp: &str,
    signature_header: &str,
    body: &[u8],
    now_unix: i64,
) -> Result<(), String> {
    // Replay protection: reject timestamps outside the tolerance window before
    // doing any signature work. The timestamp is part of the signed content, so
    // an attacker can't forge a fresh one without the secret.
    let ts: i64 = timestamp
        .parse()
        .map_err(|_| "svix-timestamp is not an integer".to_string())?;
    if (now_unix - ts).abs() > SVIX_TIMESTAMP_TOLERANCE_SECS {
        return Err(format!(
            "svix-timestamp {ts} is outside ±{SVIX_TIMESTAMP_TOLERANCE_SECS}s of now ({now_unix})"
        ));
    }

    let key_b64 = secret.strip_prefix("whsec_").unwrap_or(secret);
    let key = BASE64
        .decode(key_b64)
        .map_err(|_| "webhook secret is not valid base64".to_string())?;

    let mut mac = HmacSha256::new_from_slice(&key).map_err(|_| "invalid hmac key".to_string())?;
    mac.update(msg_id.as_bytes());
    mac.update(b".");
    mac.update(timestamp.as_bytes());
    mac.update(b".");
    mac.update(body);
    let expected = mac.finalize().into_bytes();

    for entry in signature_header.split_whitespace() {
        // Each entry is `version,base64tag`; unversioned entries are compared verbatim.
        let candidate_b64 = entry.split_once(',').map(|(_, tag)| tag).unwrap_or(entry);
        if let Ok(candidate) = BASE64.decode(candidate_b64) {
            if constant_time_eq(&candidate, &expected) {
                return Ok(());
            }
        }
    }
    Err("no matching svix signature".to_string())
}

/// Svix timestamp tolerance for replay protection (matches Svix's default 5 min).
const SVIX_TIMESTAMP_TOLERANCE_SECS: i64 = 300;

/// Current unix time in seconds, passed into [`verify_svix_signature`] for the
/// freshness check (a parameter so tests stay deterministic).
pub(crate) fn current_unix_time() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|elapsed| elapsed.as_secs() as i64)
        .unwrap_or(0)
}

/// Length-checked constant-time byte comparison. The length branch only leaks
/// the (fixed, public) tag length, not any secret bytes.
fn constant_time_eq(a: &[u8], b: &[u8]) -> bool {
    if a.len() != b.len() {
        return false;
    }
    let mut diff = 0u8;
    for (x, y) in a.iter().zip(b) {
        diff |= x ^ y;
    }
    diff == 0
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sumsub_digest(secret: &str, body: &[u8]) -> String {
        let mut mac = HmacSha256::new_from_slice(secret.as_bytes()).unwrap();
        mac.update(body);
        hex::encode(mac.finalize().into_bytes())
    }

    #[test]
    fn sumsub_sha256_accepts_valid_and_rejects_tampered() {
        let secret = "sumsub-webhook-secret";
        let body = br#"{"type":"applicantReviewed"}"#;
        let digest = sumsub_digest(secret, body);

        assert!(verify_sumsub_digest(secret, "HMAC_SHA256_HEX", &digest, body).is_ok());
        // Wrong body.
        assert!(verify_sumsub_digest(secret, "HMAC_SHA256_HEX", &digest, b"tampered").is_err());
        // Wrong secret.
        assert!(verify_sumsub_digest("other", "HMAC_SHA256_HEX", &digest, body).is_err());
    }

    #[test]
    fn sumsub_rejects_sha1_algorithm() {
        let err = verify_sumsub_digest("s", "HMAC_SHA1_HEX", "00", b"x").unwrap_err();
        assert!(err.contains("HMAC_SHA256_HEX"), "{err}");
    }

    #[test]
    fn sumsub_rejects_non_hex_digest() {
        assert!(verify_sumsub_digest("s", "HMAC_SHA256_HEX", "not-hex!!", b"x").is_err());
    }

    fn svix_tag(key_b64: &str, id: &str, ts: &str, body: &[u8]) -> String {
        let key = BASE64.decode(key_b64).unwrap();
        let mut mac = HmacSha256::new_from_slice(&key).unwrap();
        mac.update(id.as_bytes());
        mac.update(b".");
        mac.update(ts.as_bytes());
        mac.update(b".");
        mac.update(body);
        BASE64.encode(mac.finalize().into_bytes())
    }

    #[test]
    fn svix_accepts_valid_and_rejects_tampered() {
        let key_b64 = BASE64.encode(b"a-32-byte-signing-key-for-tests!");
        let secret = format!("whsec_{key_b64}");
        let id = "msg_2abc";
        let ts = "1700000000";
        let now = 1_700_000_000; // matches ts -> passes freshness
        let body = br#"{"type":"user.wallet_created"}"#;
        let header = format!("v1,{}", svix_tag(&key_b64, id, ts, body));

        assert!(verify_svix_signature(&secret, id, ts, &header, body, now).is_ok());
        // Tampered body.
        assert!(verify_svix_signature(&secret, id, ts, &header, b"tampered", now).is_err());
        // Tampered timestamp (breaks the signature).
        assert!(verify_svix_signature(&secret, id, "1700000001", &header, body, now).is_err());
    }

    #[test]
    fn svix_rejects_stale_or_future_timestamp() {
        let key_b64 = BASE64.encode(b"a-32-byte-signing-key-for-tests!");
        let secret = format!("whsec_{key_b64}");
        let id = "msg_2abc";
        let ts = "1700000000";
        let body = br#"{"ok":true}"#;
        let header = format!("v1,{}", svix_tag(&key_b64, id, ts, body));

        // Valid signature, but the timestamp is well outside the tolerance window.
        assert!(
            verify_svix_signature(&secret, id, ts, &header, body, 1_700_000_000 + 3600).is_err()
        );
        assert!(
            verify_svix_signature(&secret, id, ts, &header, body, 1_700_000_000 - 3600).is_err()
        );
        // Within tolerance passes.
        assert!(verify_svix_signature(&secret, id, ts, &header, body, 1_700_000_000 + 60).is_ok());
    }

    #[test]
    fn svix_accepts_when_one_of_several_tags_matches() {
        let key_b64 = BASE64.encode(b"a-32-byte-signing-key-for-tests!");
        let secret = format!("whsec_{key_b64}");
        let id = "msg_2abc";
        let ts = "1700000000";
        let body = br#"{"ok":true}"#;
        let good = svix_tag(&key_b64, id, ts, body);
        let header = format!("v1,Zm9v v1,{good}");

        assert!(verify_svix_signature(&secret, id, ts, &header, body, 1_700_000_000).is_ok());
    }
}
