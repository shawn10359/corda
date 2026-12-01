//! Typed configuration loaded from environment variables.
//!
//! Every required value fails fast at startup with a clear "which var" error;
//! reviewers asked for the operator never to be left guessing why the binary
//! exited.
//!
//! | env var                          | required | default | notes                                |
//! |----------------------------------|----------|---------|--------------------------------------|
//! | `INVESTOR_BACKEND_HTTP_PORT`                  | no       | `8380`  | TCP port the server binds to         |
//! | `SOLANA_RPC_URL`                 | yes      | —       | Solana JSON-RPC endpoint             |
//! | `VAULT_PROGRAM_ID`               | yes      | —       | Base58 program ID for the vault      |
//! | `VAULT_ID`                       | yes      | —       | `u64` vault id baked into the PDA    |
//! | `ORACLE_WRAPPER_PROGRAM_ID`      | yes      | —       | Oracle wrapper the vault was built against; every deploy mints its own |
//! | `GATEWAY_URL`                    | yes      | —       | Investor-gateway base URL; attestations are fetched from it (screening + HSM signing) |
//! | `PROTOCOL_PAYER_KEYPAIR_PATH`    | yes      | —       | Mounted keypair that pays every built proposal's fee and its PDA rent |
//! | `NONCE_AUTHORITY_KEYPAIR_PATH`   | yes      | —       | Mounted curator nonce authority, which advances each investor's durable nonce |
//! | `INVESTOR_BACKEND_CORS_ALLOWED_ORIGINS` | no | —    | Comma-separated browser origins allowed cross-origin |
//! | `INVESTOR_BACKEND_RPC_COMMITMENT`             | no       | `confirmed` | `processed` \| `confirmed` \| `finalized` |
//! | `FUUL_API_KEY`                   | no       | —       | When set, enables `/v1/rewards/*`    |
//! | `FUUL_API_BASE_URL`              | no       | `https://api.fuul.xyz` | Override for tests / staging |
//! | `PRIVY_APP_ID`                   | no*      | —       | Enables the bearer routes            |
//! | `PRIVY_APP_SECRET`               | no*      | —       | Privy app secret (reads linked accounts) |
//! | `PRIVY_API_BASE_URL`             | no       | `https://auth.privy.io` | Override for tests / staging |
//! | `INVESTOR_RECORDS_DATABASE_HOST` | yes      | —       | Investor records Postgres host       |
//! | `INVESTOR_RECORDS_DATABASE_PORT` | no       | `5432`  |                                      |
//! | `INVESTOR_RECORDS_DATABASE_NAME` | no       | `investor_records` |                           |
//! | `INVESTOR_RECORDS_DATABASE_USER` | yes      | —       |                                      |
//! | `INVESTOR_RECORDS_DATABASE_PASSWORD` | yes  | —       |                                      |
//! | `INVESTOR_RECORDS_DATABASE_SSLMODE` | yes   | —       | `disable` \| `require` \| …          |
//! | `TURNSTILE_SECRET_KEY`           | no**     | —       | Enables `POST /v1/notify`            |
//! | `TURNSTILE_ALLOWED_HOSTNAMES`    | no**     | —       | Comma-separated hostnames a token may be issued on |
//! | `TURNSTILE_VERIFY_URL`           | no       | Cloudflare's `siteverify` | Override for tests |
//! *`PRIVY_APP_ID` + `PRIVY_APP_SECRET` are all-or-nothing: set both to enable
//!  the bearer routes, or leave both unset to disable them (503). Access
//!  tokens are verified against the app's public JWKS (no key to configure).
//! **`TURNSTILE_SECRET_KEY` + `TURNSTILE_ALLOWED_HOSTNAMES` must be provided together
//!  or not at all.
//!
//! `GATEWAY_URL`: the gateway screens the investor
//! and signs with its HSM.

use std::str::FromStr;

use anchor_lang::prelude::Pubkey;
use bff_core::{env_value, Secret};
use investor_records::{DatabaseConfig, DatabaseConfigError};
use solana_commitment_config::{CommitmentConfig, CommitmentLevel};
use thiserror::Error;

/// Resolved investor-backend configuration. Cloning is cheap (every field except
/// the path is `Copy`-ish).
#[derive(Debug, Clone)]
pub struct Config {
    pub http_port: u16,
    /// Where this backend reads and submits. A [`Secret`] because the endpoint carries a provider
    /// api key in its query string, so it never reaches a log.
    pub solana_rpc_url: Secret,
    pub commitment: CommitmentConfig,
    pub vault_program_id: Pubkey,
    pub vault_id: u64,
    /// The vault pins the oracle wrapper to its compile-time id rather than storing
    /// it, so it can't be read off the vault. Each devnet deploy mints its own, so
    /// there's no safe default: the id compiled into this binary is only the
    /// localnet one.
    pub oracle_wrapper_program_id: Pubkey,
    /// Investor-gateway base URL. Attestations are
    /// fetched from the gateway (Hypernative screening + HSM signing). The
    /// dev-only `test-signer` build still requires it but signs locally and
    /// leaves it unused.
    pub gateway_url: String,
    /// Required: the browser wallet signs as the investor only, so there is no
    /// second key to charge.
    pub payer_keypair_path: String,
    /// Every deposit and redemption builds on a durable nonce, since a custodial
    /// approval policy rarely beats a recent blockhash.
    pub nonce_authority_keypair_path: String,
    /// Browser origins allowed to call the API cross-origin (e.g. corda-rr,
    /// which calls `/v1/auth/accept-agreement` directly). Empty disables CORS
    /// (same-origin / server-to-server only).
    pub cors_allowed_origins: Vec<String>,
    /// Fuul rewards integration. `None` disables `/v1/rewards/*`
    /// (handlers return 503 with a clear `rewards_unconfigured` body).
    pub fuul: Option<FuulConfig>,
    /// Privy integration: access-token verification and linked accounts. `None`
    /// disables the bearer routes (503).
    pub privy: Option<PrivyConfig>,
    /// Cloudflare Turnstile, which `POST /v1/notify` checks every signup against. `None` disables
    /// the route (503).
    pub turnstile: Option<TurnstileConfig>,
    pub records: DatabaseConfig,
}

#[derive(Debug, Clone)]
pub struct FuulConfig {
    pub api_key: Secret,
    pub base_url: String,
}

#[derive(Debug, Clone)]
pub struct PrivyConfig {
    pub app_id: String,
    pub app_secret: Secret,
    pub base_url: String,
}

#[derive(Debug, Clone)]
pub struct TurnstileConfig {
    pub secret_key: Secret,
    pub allowed_hostnames: Vec<String>,
    pub verify_url: String,
}

pub const TURNSTILE_VERIFY_URL: &str = "https://challenges.cloudflare.com/turnstile/v0/siteverify";

#[derive(Debug, Error)]
pub enum ConfigError {
    #[error("missing required environment variable `{0}`")]
    Missing(&'static str),
    #[error("environment variable `{var}` is invalid: {message}")]
    Invalid { var: &'static str, message: String },
}

impl Config {
    /// Load and validate the configuration from the current process
    /// environment. Intended to be called exactly once at startup.
    pub fn from_env() -> Result<Self, ConfigError> {
        // Trailing slash stripped so callers can join
        // `/api/attestation/...` unconditionally.
        let gateway_url = env_required_str("GATEWAY_URL")?
            .trim_end_matches('/')
            .to_string();

        Ok(Self {
            http_port: env_or_default("INVESTOR_BACKEND_HTTP_PORT", 8380u16)?,
            solana_rpc_url: env_required_str("SOLANA_RPC_URL")?.into(),
            commitment: parse_commitment(
                env_or_default_string("INVESTOR_BACKEND_RPC_COMMITMENT", "confirmed")?.as_str(),
            )?,
            vault_program_id: env_required_parse::<Pubkey>("VAULT_PROGRAM_ID")?,
            vault_id: env_required_parse::<u64>("VAULT_ID")?,
            oracle_wrapper_program_id: env_required_parse::<Pubkey>("ORACLE_WRAPPER_PROGRAM_ID")?,
            gateway_url,
            payer_keypair_path: env_required_str("PROTOCOL_PAYER_KEYPAIR_PATH")?,
            nonce_authority_keypair_path: env_required_str("NONCE_AUTHORITY_KEYPAIR_PATH")?,
            cors_allowed_origins: parse_csv_env("INVESTOR_BACKEND_CORS_ALLOWED_ORIGINS"),
            fuul: parse_fuul()?,
            privy: parse_privy()?,
            turnstile: parse_turnstile()?,
            records: parse_records()?,
        })
    }
}

fn parse_records() -> Result<DatabaseConfig, ConfigError> {
    match DatabaseConfig::from_env() {
        Ok(Some(config)) => Ok(config),
        Ok(None) => Err(ConfigError::Missing("INVESTOR_RECORDS_DATABASE_HOST")),
        Err(DatabaseConfigError::Missing(var)) => Err(ConfigError::Missing(var)),
        Err(DatabaseConfigError::Invalid(var)) => Err(ConfigError::Invalid {
            var,
            message: "not a valid value".into(),
        }),
    }
}

/// Privy is enabled only when both credentials are present. Access tokens are
/// verified against the app's public JWKS (derived from the app id), so no
/// verification key needs to be configured. A half-set pair is treated as an
/// operator error rather than silently disabling the route, so we fail fast.
fn parse_privy() -> Result<Option<PrivyConfig>, ConfigError> {
    let app_id = std::env::var("PRIVY_APP_ID")
        .ok()
        .filter(|v| !v.trim().is_empty());
    let app_secret = std::env::var("PRIVY_APP_SECRET")
        .ok()
        .filter(|v| !v.trim().is_empty());

    match (app_id, app_secret) {
        (None, None) => Ok(None),
        (Some(app_id), Some(app_secret)) => {
            let base_url = env_or_default_string("PRIVY_API_BASE_URL", "https://auth.privy.io")?;
            let base_url = base_url.trim_end_matches('/').to_string();
            Ok(Some(PrivyConfig {
                app_id,
                app_secret: app_secret.into(),
                base_url,
            }))
        }
        _ => Err(ConfigError::Invalid {
            var: "PRIVY_APP_ID",
            message: "PRIVY_APP_ID and PRIVY_APP_SECRET must be set together \
                      (or both unset to disable the agreements route)"
                .into(),
        }),
    }
}

fn parse_turnstile() -> Result<Option<TurnstileConfig>, ConfigError> {
    let secret_key = env_value("TURNSTILE_SECRET_KEY");
    let allowed_hostnames: Vec<String> = parse_csv_env("TURNSTILE_ALLOWED_HOSTNAMES")
        .into_iter()
        .map(|hostname| hostname.to_ascii_lowercase())
        .collect();
    match (secret_key, allowed_hostnames.is_empty()) {
        (None, true) => Ok(None),
        (Some(secret_key), false) => Ok(Some(TurnstileConfig {
            secret_key: secret_key.into(),
            allowed_hostnames,
            verify_url: env_or_default_string("TURNSTILE_VERIFY_URL", TURNSTILE_VERIFY_URL)?,
        })),
        _ => Err(ConfigError::Invalid {
            var: "TURNSTILE_SECRET_KEY",
            message: "TURNSTILE_SECRET_KEY and TURNSTILE_ALLOWED_HOSTNAMES must be set together \
                      (or both unset to disable the notify route)"
                .into(),
        }),
    }
}

fn parse_fuul() -> Result<Option<FuulConfig>, ConfigError> {
    let Some(api_key) = env_value("FUUL_API_KEY") else {
        return Ok(None);
    };
    let base_url = env_or_default_string("FUUL_API_BASE_URL", "https://api.fuul.xyz")?;
    // Strip a trailing slash so we can join with `/api/v1/...` unconditionally.
    let base_url = base_url.trim_end_matches('/').to_string();
    Ok(Some(FuulConfig {
        api_key: api_key.into(),
        base_url,
    }))
}

/// Parse a comma-separated env var into trimmed, non-empty entries. Absent or
/// blank yields an empty vec.
fn parse_csv_env(var: &str) -> Vec<String> {
    std::env::var(var)
        .unwrap_or_default()
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string)
        .collect()
}

fn env_required_str(var: &'static str) -> Result<String, ConfigError> {
    env_value(var).ok_or(ConfigError::Missing(var))
}

fn env_required_parse<T>(var: &'static str) -> Result<T, ConfigError>
where
    T: FromStr,
    T::Err: std::fmt::Display,
{
    let raw = env_required_str(var)?;
    raw.parse().map_err(|err| ConfigError::Invalid {
        var,
        message: format!("{err}"),
    })
}

fn env_or_default<T>(var: &'static str, default: T) -> Result<T, ConfigError>
where
    T: FromStr,
    T::Err: std::fmt::Display,
{
    match env_value(var) {
        Some(raw) => raw.parse().map_err(|err| ConfigError::Invalid {
            var,
            message: format!("{err}"),
        }),
        _ => Ok(default),
    }
}

fn env_or_default_string(var: &'static str, default: &str) -> Result<String, ConfigError> {
    Ok(env_value(var).unwrap_or_else(|| default.to_string()))
}

fn parse_commitment(raw: &str) -> Result<CommitmentConfig, ConfigError> {
    let level = match raw {
        "processed" => CommitmentLevel::Processed,
        "confirmed" => CommitmentLevel::Confirmed,
        "finalized" => CommitmentLevel::Finalized,
        other => {
            return Err(ConfigError::Invalid {
                var: "INVESTOR_BACKEND_RPC_COMMITMENT",
                message: format!("expected `processed` | `confirmed` | `finalized`, got `{other}`"),
            });
        }
    };
    Ok(CommitmentConfig { commitment: level })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    // `std::env::set_var` is process-global; lock so we don't race across
    // unrelated tests in the same binary.
    static ENV_LOCK: Mutex<()> = Mutex::new(());

    fn reset_env() {
        for var in [
            "INVESTOR_BACKEND_HTTP_PORT",
            "SOLANA_RPC_URL",
            "INVESTOR_BACKEND_RPC_COMMITMENT",
            "VAULT_PROGRAM_ID",
            "VAULT_ID",
            "ORACLE_WRAPPER_PROGRAM_ID",
            "GATEWAY_URL",
            "PROTOCOL_PAYER_KEYPAIR_PATH",
            "NONCE_AUTHORITY_KEYPAIR_PATH",
            "INVESTOR_RECORDS_DATABASE_HOST",
            "INVESTOR_RECORDS_DATABASE_PORT",
            "INVESTOR_RECORDS_DATABASE_NAME",
            "INVESTOR_RECORDS_DATABASE_USER",
            "INVESTOR_RECORDS_DATABASE_PASSWORD",
            "INVESTOR_RECORDS_DATABASE_SSLMODE",
            "TURNSTILE_SECRET_KEY",
            "TURNSTILE_ALLOWED_HOSTNAMES",
            "TURNSTILE_VERIFY_URL",
        ] {
            // Safety: only called inside tests with the ENV_LOCK held.
            unsafe {
                std::env::remove_var(var);
            }
        }
    }

    fn set(var: &str, value: &str) {
        // Safety: only called inside tests with the ENV_LOCK held.
        unsafe {
            std::env::set_var(var, value);
        }
    }

    fn set_records() {
        set("INVESTOR_RECORDS_DATABASE_HOST", "db");
        set("INVESTOR_RECORDS_DATABASE_USER", "indexer");
        set("INVESTOR_RECORDS_DATABASE_PASSWORD", "records-pw");
        set("INVESTOR_RECORDS_DATABASE_SSLMODE", "disable");
    }

    #[test]
    fn from_env_reads_required_fields() {
        let _g = ENV_LOCK.lock().unwrap();
        reset_env();
        set_records();
        set("SOLANA_RPC_URL", "http://localhost:8899");
        set(
            "VAULT_PROGRAM_ID",
            "EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa",
        );
        set("VAULT_ID", "42");
        set(
            "ORACLE_WRAPPER_PROGRAM_ID",
            "HExrWEj2rBHut6KJjsRSmP1WxWA1BtVRmSf3FmPcJcob",
        );
        // Gateway is the attestation source in every build.
        set("GATEWAY_URL", "http://gateway:8280/");
        set(
            "PROTOCOL_PAYER_KEYPAIR_PATH",
            "/etc/investor-backend/payer.json",
        );
        set(
            "NONCE_AUTHORITY_KEYPAIR_PATH",
            "/etc/investor-backend/nonce-authority.json",
        );

        let cfg = Config::from_env().expect("config should parse");
        assert_eq!(cfg.http_port, 8380);
        assert_eq!(cfg.solana_rpc_url.reveal(), "http://localhost:8899");
        assert_eq!(cfg.vault_id, 42);
        assert_eq!(
            cfg.oracle_wrapper_program_id.to_string(),
            "HExrWEj2rBHut6KJjsRSmP1WxWA1BtVRmSf3FmPcJcob"
        );
        assert_eq!(cfg.commitment.commitment, CommitmentLevel::Confirmed);
        // Trailing slash trimmed.
        assert_eq!(cfg.gateway_url, "http://gateway:8280");
    }

    /// Unset has to stop the process: the compiled-in id is only the localnet one, so
    /// falling back to it breaks every redemption on a real deploy.
    #[test]
    fn from_env_requires_the_oracle_wrapper() {
        let _g = ENV_LOCK.lock().unwrap();
        reset_env();
        set("SOLANA_RPC_URL", "http://localhost:8899");
        set(
            "VAULT_PROGRAM_ID",
            "EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa",
        );
        set("VAULT_ID", "42");
        set("GATEWAY_URL", "http://gateway:8280");
        set(
            "PROTOCOL_PAYER_KEYPAIR_PATH",
            "/etc/investor-backend/payer.json",
        );
        set(
            "NONCE_AUTHORITY_KEYPAIR_PATH",
            "/etc/investor-backend/nonce-authority.json",
        );
        // No ORACLE_WRAPPER_PROGRAM_ID.

        match Config::from_env() {
            Err(ConfigError::Missing("ORACLE_WRAPPER_PROGRAM_ID")) => {}
            other => panic!("expected Missing(ORACLE_WRAPPER_PROGRAM_ID), got {other:?}"),
        }
    }

    /// `Config` is `Debug`-formatted by anything that logs it, so the endpoint must not survive
    /// that. [`Secret`] takes the whole value, host included.
    #[test]
    fn debug_redacts_the_api_key() {
        let _g = ENV_LOCK.lock().unwrap();
        reset_env();
        set_records();
        set(
            "SOLANA_RPC_URL",
            "https://devnet.helius-rpc.com/?api-key=deadbeef",
        );
        set(
            "VAULT_PROGRAM_ID",
            "EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa",
        );
        set("VAULT_ID", "42");
        set(
            "ORACLE_WRAPPER_PROGRAM_ID",
            "HExrWEj2rBHut6KJjsRSmP1WxWA1BtVRmSf3FmPcJcob",
        );
        set("GATEWAY_URL", "http://gateway:8280");
        set(
            "PROTOCOL_PAYER_KEYPAIR_PATH",
            "/etc/investor-backend/payer.json",
        );
        set(
            "NONCE_AUTHORITY_KEYPAIR_PATH",
            "/etc/investor-backend/nonce-authority.json",
        );

        let cfg = Config::from_env().expect("config should parse");
        let rendered = format!("{cfg:?}");
        assert!(!rendered.contains("deadbeef"), "{rendered}");
        assert!(!rendered.contains("helius-rpc.com"), "{rendered}");
        assert!(!rendered.contains("records-pw"), "{rendered}");
        assert!(rendered.contains("<redacted>"), "{rendered}");
    }

    /// Unset has to stop the process: the fallback would be charging the investor.
    #[test]
    fn from_env_requires_the_protocol_payer() {
        let _g = ENV_LOCK.lock().unwrap();
        reset_env();
        set("SOLANA_RPC_URL", "http://localhost:8899");
        set(
            "VAULT_PROGRAM_ID",
            "EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa",
        );
        set("VAULT_ID", "42");
        set(
            "ORACLE_WRAPPER_PROGRAM_ID",
            "HExrWEj2rBHut6KJjsRSmP1WxWA1BtVRmSf3FmPcJcob",
        );
        set("GATEWAY_URL", "http://gateway:8280");
        // No PROTOCOL_PAYER_KEYPAIR_PATH.

        match Config::from_env() {
            Err(ConfigError::Missing("PROTOCOL_PAYER_KEYPAIR_PATH")) => {}
            other => panic!("expected Missing(PROTOCOL_PAYER_KEYPAIR_PATH), got {other:?}"),
        }
    }

    fn set_required() {
        set_records();
        set("SOLANA_RPC_URL", "http://localhost:8899");
        set(
            "VAULT_PROGRAM_ID",
            "EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa",
        );
        set("VAULT_ID", "42");
        set(
            "ORACLE_WRAPPER_PROGRAM_ID",
            "HExrWEj2rBHut6KJjsRSmP1WxWA1BtVRmSf3FmPcJcob",
        );
        set("GATEWAY_URL", "http://gateway:8280");
        set(
            "PROTOCOL_PAYER_KEYPAIR_PATH",
            "/etc/investor-backend/payer.json",
        );
        set(
            "NONCE_AUTHORITY_KEYPAIR_PATH",
            "/etc/investor-backend/nonce-authority.json",
        );
    }

    #[test]
    fn from_env_requires_the_nonce_authority() {
        let _g = ENV_LOCK.lock().unwrap();
        reset_env();
        set_required();
        // Safety: the ENV_LOCK is held.
        unsafe {
            std::env::remove_var("NONCE_AUTHORITY_KEYPAIR_PATH");
        }

        match Config::from_env() {
            Err(ConfigError::Missing("NONCE_AUTHORITY_KEYPAIR_PATH")) => {}
            other => panic!("expected Missing(NONCE_AUTHORITY_KEYPAIR_PATH), got {other:?}"),
        }
    }

    #[test]
    fn from_env_requires_the_records_database() {
        let _g = ENV_LOCK.lock().unwrap();
        reset_env();
        set_required();
        // Safety: the ENV_LOCK is held.
        unsafe {
            std::env::remove_var("INVESTOR_RECORDS_DATABASE_HOST");
        }

        match Config::from_env() {
            Err(ConfigError::Missing("INVESTOR_RECORDS_DATABASE_HOST")) => {}
            other => panic!("expected Missing(INVESTOR_RECORDS_DATABASE_HOST), got {other:?}"),
        }
    }

    #[test]
    fn from_env_rejects_a_bad_records_sslmode() {
        let _g = ENV_LOCK.lock().unwrap();
        reset_env();
        set_required();
        set("INVESTOR_RECORDS_DATABASE_SSLMODE", "sometimes");

        match Config::from_env() {
            Err(ConfigError::Invalid { var, .. }) => {
                assert_eq!(var, "INVESTOR_RECORDS_DATABASE_SSLMODE")
            }
            other => panic!("expected Invalid sslmode, got {other:?}"),
        }
    }

    #[test]
    fn from_env_requires_gateway_url() {
        let _g = ENV_LOCK.lock().unwrap();
        reset_env();
        set("SOLANA_RPC_URL", "http://localhost:8899");
        set(
            "VAULT_PROGRAM_ID",
            "EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa",
        );
        set("VAULT_ID", "42");
        set(
            "ORACLE_WRAPPER_PROGRAM_ID",
            "HExrWEj2rBHut6KJjsRSmP1WxWA1BtVRmSf3FmPcJcob",
        );
        // No GATEWAY_URL.

        match Config::from_env() {
            Err(ConfigError::Missing("GATEWAY_URL")) => {}
            other => panic!("expected Missing(GATEWAY_URL), got {other:?}"),
        }
    }

    #[test]
    fn from_env_errors_when_url_missing() {
        let _g = ENV_LOCK.lock().unwrap();
        reset_env();
        set(
            "VAULT_PROGRAM_ID",
            "EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa",
        );
        set("VAULT_ID", "42");
        set(
            "ORACLE_WRAPPER_PROGRAM_ID",
            "HExrWEj2rBHut6KJjsRSmP1WxWA1BtVRmSf3FmPcJcob",
        );
        set("GATEWAY_URL", "http://gateway:8280");
        set(
            "PROTOCOL_PAYER_KEYPAIR_PATH",
            "/etc/investor-backend/payer.json",
        );
        set(
            "NONCE_AUTHORITY_KEYPAIR_PATH",
            "/etc/investor-backend/nonce-authority.json",
        );

        match Config::from_env() {
            Err(ConfigError::Missing("SOLANA_RPC_URL")) => {}
            other => panic!("expected Missing(SOLANA_RPC_URL), got {other:?}"),
        }
    }

    #[test]
    fn from_env_errors_on_bad_pubkey() {
        let _g = ENV_LOCK.lock().unwrap();
        reset_env();
        set("SOLANA_RPC_URL", "http://localhost:8899");
        set("VAULT_PROGRAM_ID", "not-a-pubkey");
        set("VAULT_ID", "42");
        set(
            "ORACLE_WRAPPER_PROGRAM_ID",
            "HExrWEj2rBHut6KJjsRSmP1WxWA1BtVRmSf3FmPcJcob",
        );
        set("GATEWAY_URL", "http://gateway:8280");
        set(
            "PROTOCOL_PAYER_KEYPAIR_PATH",
            "/etc/investor-backend/payer.json",
        );
        set(
            "NONCE_AUTHORITY_KEYPAIR_PATH",
            "/etc/investor-backend/nonce-authority.json",
        );

        match Config::from_env() {
            Err(ConfigError::Invalid { var, .. }) => assert_eq!(var, "VAULT_PROGRAM_ID"),
            other => panic!("expected Invalid for VAULT_PROGRAM_ID, got {other:?}"),
        }
    }

    #[test]
    fn from_env_rejects_bad_commitment() {
        let _g = ENV_LOCK.lock().unwrap();
        reset_env();
        set("SOLANA_RPC_URL", "http://localhost:8899");
        set(
            "VAULT_PROGRAM_ID",
            "EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa",
        );
        set("VAULT_ID", "42");
        set(
            "ORACLE_WRAPPER_PROGRAM_ID",
            "HExrWEj2rBHut6KJjsRSmP1WxWA1BtVRmSf3FmPcJcob",
        );
        set("GATEWAY_URL", "http://gateway:8280");
        set(
            "PROTOCOL_PAYER_KEYPAIR_PATH",
            "/etc/investor-backend/payer.json",
        );
        set(
            "NONCE_AUTHORITY_KEYPAIR_PATH",
            "/etc/investor-backend/nonce-authority.json",
        );
        set("INVESTOR_BACKEND_RPC_COMMITMENT", "bogus");

        match Config::from_env() {
            Err(ConfigError::Invalid { var, .. }) => {
                assert_eq!(var, "INVESTOR_BACKEND_RPC_COMMITMENT")
            }
            other => panic!("expected Invalid commitment, got {other:?}"),
        }
    }
}
