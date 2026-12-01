//! Process-wide [`AppState`].
//!
//! Holds the resolved [`Config`], the async RPC client, the investor-gateway
//! client, the investor records pool, and — only in a `test-signer` build — a
//! local attestation signer.
//! `AppState` is wrapped in an `Arc` by the binary before being handed to the
//! router so axum can clone it cheaply per request.

use std::collections::HashMap;

use investor_records::InvestorRecords;
use jsonwebtoken::DecodingKey;
use serde::Deserialize;
use solana_keypair::Keypair;
use solana_rpc_client::nonblocking::rpc_client::RpcClient;
use tokio::sync::RwLock;

use crate::config::{Config, FuulConfig, PrivyConfig, TurnstileConfig};
use crate::error::InvestorBackendError;
use crate::routes::attestation::AttestationCache;
use crate::routes::notify::SignupLimiter;
use crate::routes::supply::SupplyCache;

/// Shared state available to every handler via `axum::extract::State`.
///
/// `Keypair` is *not* `Clone`; we expose the bytes that handlers actually
/// need (`signer_pubkey` + a `sign_message` helper) so we never have to
/// expose the private key past this module.
pub struct AppState {
    pub config: Config,
    pub rpc: RpcClient,
    /// Local attestation signer, present only in a `test-signer` build. Loaded
    /// from the keypair at `TEST_SIGNER_KEYPAIR_PATH` (baked in at compile time)
    /// — point it at the vault's compliance authority so locally-built deposits
    /// verify on-chain — or a throwaway random key when that's unset. See
    /// [`test_signer_keypair`]. Dev/test only.
    #[cfg(feature = "test-signer")]
    attestation_signer: Keypair,
    /// Caches signed attestations by `request_id`, so a retry of the same
    /// logical request reuses a still valid attestation instead of hitting the
    /// gateway again.
    pub(crate) attestation_cache: AttestationCache,
    /// Last circulating supply figure, so the public supply route costs the RPC
    /// node at most one refresh per TTL however often it's called.
    pub(crate) supply_cache: SupplyCache,
    /// Signup attempts per address for `POST /v1/notify`.
    pub(crate) signup_limiter: SignupLimiter,
    /// The protocol payer — see [`crate::routes::transactions`]. Module-private,
    /// like the attestation signer, so a stray `tracing::debug!(?state)` cannot
    /// leak it.
    payer: Keypair,
    /// Advances each investor's durable nonce ([`crate::nonce`]). Module-private for
    /// the same reason as `payer`.
    nonce_authority: Keypair,
    /// Investor-gateway client, built from the required `GATEWAY_URL`.
    /// Attestations are fetched from the gateway (Hypernative screening + HSM
    /// signing).
    pub gateway: GatewayClient,
    /// Reusable HTTPS client for outbound Fuul calls. Built once at
    /// startup so each request reuses TLS sessions + the connection pool.
    pub fuul: Option<FuulClient>,
    /// Privy client for the agreements route. `None` disables the route.
    pub privy: Option<PrivyClient>,
    /// Turnstile client for `POST /v1/notify`. `None` disables the route.
    pub turnstile: Option<TurnstileClient>,
    pub records: InvestorRecords,
}

/// Client for Cloudflare's Turnstile `siteverify`. Built once at startup so each signup reuses
/// TLS sessions and the connection pool.
pub struct TurnstileClient {
    pub http: reqwest::Client,
    pub config: TurnstileConfig,
}

#[derive(Clone)]
pub struct FuulClient {
    pub http: reqwest::Client,
    pub config: FuulConfig,
}

/// Client for the investor-gateway attestation endpoint. Built once at startup
/// so each request reuses TLS sessions + the connection pool.
#[derive(Clone)]
pub struct GatewayClient {
    pub http: reqwest::Client,
    /// Base URL without a trailing slash, e.g. `http://investor-gateway...:8280`.
    pub base_url: String,
}

pub struct PrivyClient {
    pub http: reqwest::Client,
    pub config: PrivyConfig,
    /// `kid` → verification key, populated from the app's public JWKS. Privy
    /// publishes several active keys (rotation overlap), so we select by the
    /// token's `kid`. Lazy + refresh-on-miss: nothing is fetched at boot (a
    /// JWKS blip can't stop startup), and a `kid` we haven't seen triggers a
    /// re-fetch, so a freshly-rotated key is picked up without a restart.
    jwks: RwLock<HashMap<String, DecodingKey>>,
}

/// Minimal JWKS shapes — just the P-256 EC fields jsonwebtoken needs.
#[derive(Debug, Deserialize)]
struct Jwks {
    keys: Vec<JwkKey>,
}

#[derive(Debug, Deserialize)]
struct JwkKey {
    kty: String,
    kid: String,
    x: String,
    y: String,
}

impl PrivyClient {
    /// Return the verification key for `kid`, fetching/refreshing the app's
    /// JWKS when the key isn't already cached.
    pub async fn decoding_key_for_kid(
        &self,
        kid: &str,
    ) -> Result<DecodingKey, InvestorBackendError> {
        if let Some(key) = self.jwks.read().await.get(kid) {
            return Ok(key.clone());
        }
        // Cache miss — (re)fetch the JWKS. Covers both first use and a key
        // rotated in since we last looked.
        let fresh = fetch_jwks(&self.http, &self.config).await?;
        let found = fresh.get(kid).cloned();
        *self.jwks.write().await = fresh;
        found.ok_or_else(|| {
            InvestorBackendError::Unauthorized(format!("token kid `{kid}` not in JWKS"))
        })
    }
}

async fn fetch_jwks(
    http: &reqwest::Client,
    config: &PrivyConfig,
) -> Result<HashMap<String, DecodingKey>, InvestorBackendError> {
    let url = format!(
        "{}/api/v1/apps/{}/jwks.json",
        config.base_url, config.app_id
    );
    let res = http
        .get(&url)
        .send()
        .await
        .map_err(|e| InvestorBackendError::PrivyUpstream(format!("jwks send: {e}")))?;
    if !res.status().is_success() {
        return Err(InvestorBackendError::PrivyUpstream(format!(
            "jwks http {}",
            res.status()
        )));
    }
    let jwks = res
        .json::<Jwks>()
        .await
        .map_err(|e| InvestorBackendError::PrivyUpstream(format!("jwks decode: {e}")))?;

    let mut keys = HashMap::new();
    for k in jwks.keys.iter().filter(|k| k.kty == "EC") {
        if let Ok(key) = DecodingKey::from_ec_components(&k.x, &k.y) {
            keys.insert(k.kid.clone(), key);
        }
    }
    if keys.is_empty() {
        return Err(InvestorBackendError::PrivyUpstream(
            "jwks: no usable EC keys".into(),
        ));
    }
    Ok(keys)
}

impl AppState {
    pub async fn from_config(config: Config) -> Result<Self, InvestorBackendError> {
        // Local signer for the test-signer build only (see `test_signer_keypair`).
        // Never present in a shipped image.
        #[cfg(feature = "test-signer")]
        let attestation_signer = test_signer_keypair()?;
        let attestation_cache = AttestationCache::new();
        let supply_cache = SupplyCache::new();
        let signup_limiter = SignupLimiter::new();
        let payer = load_signer(std::path::Path::new(&config.payer_keypair_path))?;
        let nonce_authority =
            load_signer(std::path::Path::new(&config.nonce_authority_keypair_path))?;
        let gateway = build_gateway_client(config.gateway_url.clone())?;
        let rpc = RpcClient::new_with_commitment(
            config.solana_rpc_url.reveal().to_string(),
            config.commitment,
        );
        let fuul = config
            .fuul
            .clone()
            .map(|fc| {
                let http = reqwest::Client::builder()
                    .timeout(std::time::Duration::from_secs(5))
                    .build()
                    .map_err(|e| {
                        InvestorBackendError::SignerLoad(format!("fuul http client: {e}"))
                    })?;
                Ok::<_, InvestorBackendError>(FuulClient { http, config: fc })
            })
            .transpose()?;
        let privy = config.privy.clone().map(build_privy_client).transpose()?;
        let turnstile = config
            .turnstile
            .clone()
            .map(build_turnstile_client)
            .transpose()?;
        let records = InvestorRecords::connect(&config.records).await?;
        Ok(Self {
            config,
            rpc,
            #[cfg(feature = "test-signer")]
            attestation_signer,
            attestation_cache,
            supply_cache,
            signup_limiter,
            payer,
            nonce_authority,
            gateway,
            fuul,
            privy,
            turnstile,
            records,
        })
    }

    /// The local signing keypair. Present only in a `test-signer` build.
    /// Module-private so a stray `tracing::debug!(?signer)` can't leak it.
    #[cfg(feature = "test-signer")]
    pub(crate) fn attestation_signer(&self) -> &Keypair {
        &self.attestation_signer
    }

    pub(crate) fn payer(&self) -> &Keypair {
        &self.payer
    }

    pub(crate) fn nonce_authority(&self) -> &Keypair {
        &self.nonce_authority
    }
}

/// Build the investor-gateway HTTP client. The 8s timeout matches the
/// attestation TTL budget: a gateway that hasn't answered by then would only
/// hand back an attestation the browser can't submit in time anyway.
fn build_gateway_client(base_url: String) -> Result<GatewayClient, InvestorBackendError> {
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(8))
        .build()
        .map_err(|e| InvestorBackendError::SignerLoad(format!("gateway http client: {e}")))?;
    Ok(GatewayClient { http, base_url })
}

/// Build the `test-signer` attestation key. `TEST_SIGNER_KEYPAIR_PATH`, read at
/// compile time, points at a solana-keygen keypair — set it to the vault's
/// compliance authority so locally-built deposits verify on-chain. Unset (unit
/// tests, quick runs) falls back to a throwaway random key whose attestations
/// won't verify against a real vault. Dev/test only, never in a shipped image.
#[cfg(feature = "test-signer")]
fn test_signer_keypair() -> Result<Keypair, InvestorBackendError> {
    match option_env!("TEST_SIGNER_KEYPAIR_PATH") {
        Some(path) if !path.is_empty() => load_signer(std::path::Path::new(path)),
        _ => Ok(Keypair::new()),
    }
}

/// Read a `solana-keygen` keypair file (the standard JSON byte-array layout).
/// Typed `SignerLoad` errors distinguish "missing file" from "wrong format".
fn load_signer(path: &std::path::Path) -> Result<Keypair, InvestorBackendError> {
    let raw = std::fs::read_to_string(path).map_err(|err| {
        InvestorBackendError::SignerLoad(format!("read {}: {err}", path.display()))
    })?;
    let bytes: Vec<u8> = serde_json::from_str(&raw).map_err(|err| {
        InvestorBackendError::SignerLoad(format!("parse {}: {err}", path.display()))
    })?;
    if bytes.len() != 64 {
        return Err(InvestorBackendError::SignerLoad(format!(
            "expected 64 bytes in {}, found {}",
            path.display(),
            bytes.len()
        )));
    }
    Keypair::try_from(bytes.as_slice())
        .map_err(|err| InvestorBackendError::SignerLoad(format!("ed25519 import: {err}")))
}

/// Build the Privy client. The JWKS verification key is fetched lazily on
/// first request (see `PrivyClient::decoding_key`), so this only sets up the
/// HTTP client.
fn build_privy_client(config: PrivyConfig) -> Result<PrivyClient, InvestorBackendError> {
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .map_err(|e| InvestorBackendError::SignerLoad(format!("privy http client: {e}")))?;
    Ok(PrivyClient {
        http,
        config,
        jwks: RwLock::new(HashMap::new()),
    })
}

fn build_turnstile_client(
    config: TurnstileConfig,
) -> Result<TurnstileClient, InvestorBackendError> {
    let http = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(5))
        .build()
        .map_err(|e| InvestorBackendError::SignerLoad(format!("turnstile http client: {e}")))?;
    Ok(TurnstileClient { http, config })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn jwks_parses_real_privy_shape_and_builds_keys_by_kid() {
        // Captured from https://auth.privy.io/api/v1/apps/<app_id>/jwks.json —
        // note the *two* active EC keys (rotation overlap), which is why we key
        // the cache by `kid` instead of taking the first.
        let raw = r#"{"keys":[
            {"kty":"EC","x":"BQMPxNJRa5AkSOWhtY_XXqpru6P-JWlDbO0MsaRFDEo","y":"tYWrGxN-pW1uD1SlInn-AZ5MONCUkP1sZw3jAsL6vjI","crv":"P-256","kid":"PZbsbR8Sa5beG5_TzRNAoeXXLQw2sIzHMqTqrv5v5oI","use":"sig","alg":"ES256"},
            {"kty":"EC","x":"u0GL6Jo78HpoWEPag3VEo2Hg2rimfuurc4ZiP53vsxk","y":"Q7teHhgPJDR7hyEJX1_8RI8cw6xXpq_yZMGNI9Qpg4c","crv":"P-256","kid":"h7_gCOK4W5okYn37nhTotjbyNSLPrMJx3Nb8vvGlczk","use":"sig","alg":"ES256"}
        ]}"#;
        let jwks: Jwks = serde_json::from_str(raw).expect("jwks decodes");
        let mut keys = HashMap::new();
        for k in jwks.keys.iter().filter(|k| k.kty == "EC") {
            let key = DecodingKey::from_ec_components(&k.x, &k.y).expect("ec components");
            keys.insert(k.kid.clone(), key);
        }
        assert_eq!(keys.len(), 2);
        assert!(keys.contains_key("PZbsbR8Sa5beG5_TzRNAoeXXLQw2sIzHMqTqrv5v5oI"));
    }

    mod keypair_files {
        use super::super::*;
        use std::io::Write;

        fn write_temp_keypair(bytes: &[u8]) -> tempfile::NamedTempFile {
            let mut file = tempfile::NamedTempFile::new().unwrap();
            file.write_all(serde_json::to_string(bytes).unwrap().as_bytes())
                .unwrap();
            file
        }

        #[test]
        fn load_signer_rejects_short_file() {
            let file = write_temp_keypair(&[0u8; 32]);
            match load_signer(file.path()) {
                Err(InvestorBackendError::SignerLoad(msg)) => {
                    assert!(msg.contains("expected 64 bytes"), "{msg}")
                }
                other => panic!("unexpected: {other:?}"),
            }
        }

        #[test]
        fn load_signer_accepts_valid_64_bytes() {
            let file = write_temp_keypair(Keypair::new().to_bytes().as_ref());
            load_signer(file.path()).expect("valid 64-byte keypair");
        }

        /// The payer is required, so a missing file stops the process rather than
        /// leaving the build routes to fail one request at a time.
        #[test]
        fn load_signer_reports_a_missing_file_by_path() {
            match load_signer(std::path::Path::new("/nonexistent/payer.json")) {
                Err(InvestorBackendError::SignerLoad(msg)) => {
                    assert!(msg.contains("/nonexistent/payer.json"), "{msg}")
                }
                other => panic!("unexpected: {other:?}"),
            }
        }
    }
}
