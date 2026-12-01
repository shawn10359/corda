//! `POST /v1/notify`: a visitor asks to hear when an upcoming vault goes live.

use std::collections::HashMap;
use std::net::{IpAddr, Ipv6Addr};
use std::sync::{Arc, Mutex, PoisonError};
use std::time::{Duration, Instant};

use axum::extract::{DefaultBodyLimit, State};
use axum::http::{HeaderMap, StatusCode};
use axum::routing::post;
use axum::Router;
use investor_records::{ConsentVersion, RecordsError, UpcomingVault};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::error::{InvestorBackendError, NotifyRejection};
use crate::extract::Json;
use crate::state::{AppState, TurnstileClient};

pub const NOTIFY_CONSENT_VERSION: ConsentVersion = ConsentVersion::new("notify-v1-2026-10");

const MAX_BODY_BYTES: usize = 4 * 1024;
const MAX_TOKEN_LEN: usize = 2048;
const CLIENT_IP_HEADER: &str = "cf-connecting-ip";

const SIGNUPS_PER_WINDOW: u32 = 5;
const SIGNUP_WINDOW: Duration = Duration::from_secs(10 * 60);
const MAX_TRACKED_ADDRESSES: usize = 10_000;
const IPV6_PREFIX_MASK: u128 = u128::MAX << 64;

pub fn router() -> Router<Arc<AppState>> {
    Router::new().route(
        "/notify",
        post(handler).layer(DefaultBodyLimit::max(MAX_BODY_BYTES)),
    )
}

/// No `Debug`, so a stray `?request` cannot log the address or the token.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct SignupRequest {
    email: String,
    vault_id: String,
    captcha_token: String,
    consent_version: String,
}

async fn handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(request): Json<SignupRequest>,
) -> Result<(StatusCode, Json<Value>), InvestorBackendError> {
    let turnstile = state
        .turnstile
        .as_ref()
        .ok_or(InvestorBackendError::NotifyUnconfigured)?;
    let vault = UpcomingVault::parse(&request.vault_id)
        .map_err(|_| rejected(NotifyRejection::InvalidVault))?;
    if request.consent_version != NOTIFY_CONSENT_VERSION.as_str() {
        return Err(rejected(NotifyRejection::InvalidRequest));
    }

    let ip = client_ip(&headers);
    state
        .signup_limiter
        .check(ip)
        .map_err(InvestorBackendError::RateLimited)?;
    verify_token(turnstile, &request.captcha_token, ip).await?;

    state
        .records
        .record_notify_signup(&request.email, vault, NOTIFY_CONSENT_VERSION)
        .await
        .map_err(|error| match error {
            RecordsError::InvalidNotifySignup => rejected(NotifyRejection::InvalidEmail),
            other => other.into(),
        })?;
    Ok((StatusCode::ACCEPTED, Json(json!({"ok": true}))))
}

pub(crate) struct SignupLimiter {
    limit: u32,
    window: Duration,
    capacity: usize,
    windows: Mutex<HashMap<IpAddr, Window>>,
}

struct Window {
    started: Instant,
    count: u32,
}

impl SignupLimiter {
    pub fn new() -> Self {
        Self::with(SIGNUPS_PER_WINDOW, SIGNUP_WINDOW, MAX_TRACKED_ADDRESSES)
    }

    fn with(limit: u32, window: Duration, capacity: usize) -> Self {
        Self {
            limit,
            window,
            capacity,
            windows: Mutex::new(HashMap::new()),
        }
    }

    pub fn check(&self, ip: Option<IpAddr>) -> Result<(), Duration> {
        match ip {
            Some(ip) => self.check_at(address_block(ip), Instant::now()),
            None => Ok(()), // Fail open if no ip and rely on Turnstile check only.
        }
    }

    fn check_at(&self, key: IpAddr, now: Instant) -> Result<(), Duration> {
        let mut windows = self.windows.lock().unwrap_or_else(PoisonError::into_inner);
        if windows.len() >= self.capacity && !windows.contains_key(&key) {
            windows.retain(|_, window| now.duration_since(window.started) < self.window);
            // Fail open: refusing here would let anyone with enough addresses lock every new
            // visitor out without solving a captcha. Turnstile still checks this request; the
            // address just goes untracked until the table has room.
            if windows.len() >= self.capacity {
                return Ok(());
            }
        }
        let window = windows.entry(key).or_insert(Window {
            started: now,
            count: 0,
        });
        let elapsed = now.duration_since(window.started);
        if elapsed >= self.window {
            *window = Window {
                started: now,
                count: 0,
            };
        } else if window.count >= self.limit {
            return Err(self.window - elapsed);
        }
        window.count += 1;
        Ok(())
    }
}

fn address_block(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V4(_) => ip,
        IpAddr::V6(v6) => match v6.to_ipv4_mapped() {
            Some(v4) => IpAddr::V4(v4),
            None => IpAddr::V6(Ipv6Addr::from_bits(v6.to_bits() & IPV6_PREFIX_MASK)),
        },
    }
}

fn rejected(rejection: NotifyRejection) -> InvestorBackendError {
    InvestorBackendError::NotifyRejected(rejection)
}

fn client_ip(headers: &HeaderMap) -> Option<IpAddr> {
    headers
        .get(CLIENT_IP_HEADER)?
        .to_str()
        .ok()?
        .trim()
        .parse()
        .ok()
}

#[derive(Serialize)]
struct SiteverifyRequest<'a> {
    secret: &'a str,
    response: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    remoteip: Option<String>,
}

#[derive(Debug, Deserialize)]
struct SiteverifyResponse {
    success: bool,
    #[serde(default)]
    hostname: Option<String>,
    #[serde(default, rename = "error-codes")]
    error_codes: Vec<String>,
}

const UPSTREAM_ERROR_CODES: [&str; 4] = [
    "missing-input-secret",
    "invalid-input-secret",
    "bad-request",
    "internal-error",
];

async fn verify_token(
    turnstile: &TurnstileClient,
    token: &str,
    remote_ip: Option<IpAddr>,
) -> Result<(), InvestorBackendError> {
    if token.is_empty() || token.len() > MAX_TOKEN_LEN {
        return Err(rejected(NotifyRejection::CaptchaFailed));
    }
    let response = turnstile
        .http
        .post(&turnstile.config.verify_url)
        .json(&SiteverifyRequest {
            secret: turnstile.config.secret_key.reveal(),
            response: token,
            remoteip: remote_ip.map(|ip| ip.to_string()),
        })
        .send()
        .await
        .map_err(|e| InvestorBackendError::TurnstileUpstream(format!("siteverify send: {e}")))?;
    if !response.status().is_success() {
        return Err(InvestorBackendError::TurnstileUpstream(format!(
            "siteverify http {}",
            response.status()
        )));
    }
    let verdict = response
        .json::<SiteverifyResponse>()
        .await
        .map_err(|e| InvestorBackendError::TurnstileUpstream(format!("siteverify decode: {e}")))?;
    validate_verdict(&verdict, &turnstile.config.allowed_hostnames)
}

fn validate_verdict(
    verdict: &SiteverifyResponse,
    allowed_hostnames: &[String],
) -> Result<(), InvestorBackendError> {
    if !verdict.success {
        if verdict
            .error_codes
            .iter()
            .any(|code| UPSTREAM_ERROR_CODES.contains(&code.as_str()))
        {
            return Err(InvestorBackendError::TurnstileUpstream(format!(
                "siteverify refused our request: {:?}",
                verdict.error_codes
            )));
        }
        tracing::info!(error_codes = ?verdict.error_codes, "turnstile token rejected");
        return Err(rejected(NotifyRejection::CaptchaFailed));
    }
    let issued_here = verdict.hostname.as_deref().is_some_and(|hostname| {
        allowed_hostnames
            .iter()
            .any(|allowed| allowed.eq_ignore_ascii_case(hostname))
    });
    if !issued_here {
        tracing::warn!(hostname = ?verdict.hostname, "turnstile token issued on another hostname");
        return Err(rejected(NotifyRejection::CaptchaFailed));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(raw: &str) -> IpAddr {
        raw.parse().unwrap()
    }

    #[test]
    fn requests_without_an_address_are_not_limited() {
        let limiter = SignupLimiter::with(1, Duration::from_secs(60), 100);
        for _ in 0..3 {
            assert!(limiter.check(None).is_ok());
        }
    }

    #[test]
    fn ipv6_counts_per_64_and_mapped_ipv4_as_ipv4() {
        assert_eq!(
            address_block(ip("2a09:bac0:1000:133a::3de:1d")),
            ip("2a09:bac0:1000:133a::")
        );
        assert_eq!(
            address_block(ip("2a09:bac0:1000:133a:ffff::1")),
            address_block(ip("2a09:bac0:1000:133a::2"))
        );
        assert_ne!(
            address_block(ip("2a09:bac0:1000:133a::1")),
            address_block(ip("2a09:bac0:1000:133b::1"))
        );
        assert_eq!(address_block(ip("::ffff:203.0.113.7")), ip("203.0.113.7"));
    }

    #[test]
    fn limiter_starts_a_fresh_window_once_the_old_one_ends() {
        let limiter = SignupLimiter::with(1, Duration::from_secs(60), 100);
        let start = Instant::now();
        let key = ip("203.0.113.7");
        assert!(limiter.check_at(key, start).is_ok());
        assert!(limiter
            .check_at(key, start + Duration::from_secs(59))
            .is_err());
        assert!(limiter
            .check_at(key, start + Duration::from_secs(60))
            .is_ok());
        assert!(limiter
            .check_at(key, start + Duration::from_secs(61))
            .is_err());
    }

    #[test]
    fn a_full_table_lets_new_addresses_through_untracked() {
        let limiter = SignupLimiter::with(1, Duration::from_secs(60), 2);
        let start = Instant::now();
        assert!(limiter.check_at(ip("10.0.0.1"), start).is_ok());
        assert!(limiter.check_at(ip("10.0.0.2"), start).is_ok());

        // Full: a new address is neither refused nor counted, however often it asks.
        assert!(limiter.check_at(ip("10.0.0.3"), start).is_ok());
        assert!(limiter.check_at(ip("10.0.0.3"), start).is_ok());
        assert!(
            limiter.check_at(ip("10.0.0.1"), start).is_err(),
            "an address already tracked is still limited"
        );

        // Once the old windows expire there is room, and the new address is counted again.
        let later = start + Duration::from_secs(60);
        assert!(limiter.check_at(ip("10.0.0.3"), later).is_ok());
        assert!(limiter.check_at(ip("10.0.0.3"), later).is_err());
    }
}
