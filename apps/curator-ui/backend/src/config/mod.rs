//! Typed configuration for the curator backend.
//!
//! Non-secret settings are loaded from a single JSON file (see [`RawConfig`] for the
//! schema and `config.example.json` for a worked example). The file path is given by
//! the required `CURATOR_BACKEND_CONFIG_PATH` env var.
//!
//! Secrets stay out of the file and are read from env vars backed by K8s Secrets:
//! `CURATOR_ENTRA_CLIENT_SECRET`, `INVESTOR_PRIVY_APP_SECRET`,
//! `INVESTOR_PRIVY_WEBHOOK_SECRET`, `INVESTOR_SUMSUB_WEBHOOK_SECRET`,
//! `INVESTOR_RECORDS_DATABASE_PASSWORD`, and `SOLANA_RPC_URL`, whose endpoint carries a
//! provider api key. Signing keypairs stay mounted files; only their paths live in the
//! config. The `INVESTOR_RECORDS_DATABASE_*` block is read from the environment, not
//! the file.
//!
//! `vaults` is a list to support multiple vaults per instance. For now exactly one
//! entry is required — per-vault request routing is future work.

mod chain;
mod entra;
mod signers;
#[cfg(test)]
mod tests;

use std::{net::SocketAddr, num::NonZeroU32, sync::Arc};

#[cfg(test)]
use anchor_lang::prelude::pubkey;
use anchor_lang::prelude::Pubkey;
use bff_core::{env_value, parse_field_paths, Secret};
use http::HeaderValue;
use investor_records::DatabaseConfig;
#[cfg(test)]
use investor_records::PgSslMode;
use program_clients::vault;
use serde::Deserialize;
use solana_common::json::{self, Base58Pubkey, LosslessU64};
use solana_keypair::{read_keypair_file, Keypair};

use crate::constants::{DEFAULT_CURATOR_ADDRESS_FIELD_PATHS, DEFAULT_POSTHOG_HOST};

pub use chain::check_squad;
pub use entra::EntraConfig;
use entra::{parse_entra, RawEntra};
pub use signers::{
    ttl_minutes_to_seconds, BackendSigningSettings, InstructionSigner, SignerWindow, SquadsRoute,
    BLOCKHASH_BOUNDED_TTL_MINUTES,
};
use signers::{RawCustodyWallet, RawSquad};

/// The custody wallet [`CuratorBackendSettings::for_tests`] grants every instruction to, bar the
/// two whitelist ones. It is `deployment/test-principals/curator.json`.
#[cfg(test)]
pub const TEST_CUSTODY_WALLET: &str = "3WxG3wHtp8XaX6GxLuArvJK7cNRWEfsALJgtwEQBjTeZ";

#[derive(Debug, Clone)]
pub struct CuratorBackendSettings {
    pub bind_addr: SocketAddr,
    pub allowed_origins: CorsAllowedOrigins,
    pub indexer_base_url: String,
    pub vault_base_url: String,
    pub privy_app_id: String,
    pub privy_client_id: String,
    /// Entra ID single sign-on. `None` leaves the curator routes unauthenticated,
    /// which is logged loudly at startup.
    pub entra: Option<EntraConfig>,
    /// Chainlink Data Streams access. `None` disables the refresh endpoint.
    pub chainlink: Option<ChainlinkConfig>,
    pub contract: CuratorContractSettings,
    pub backend_signing: BackendSigningSettings,
    /// Signer for the local-mode vToken oracle, owned by the bootstrap admin key in
    /// the throwaway stack rather than by the RBAC operator. `None` disables the
    /// local oracle update route.
    pub local_oracle_admin: Option<Arc<Keypair>>,
    pub webhooks: WebhookSettings,
    pub database: DatabaseConfig,
    pub curator_address_field_paths: Vec<String>,
    /// Minutes between settlement cut-offs, which `/api/curator/config` reports to the UI.
    /// `None` leaves the UI on its daily schedule.
    pub test_cutoff_interval_minutes: Option<NonZeroU32>,
}

#[derive(Debug, Clone)]
pub struct CuratorContractSettings {
    /// Where this backend reads and submits from. Carries a provider api key, so it is
    /// a [`Secret`] and is never served to a client — unlike [`Self::public_rpc_url`].
    pub internal_rpc_url: Secret,
    /// The endpoint `/api/curator/config` reports for the browser to sign against.
    /// Key-less by definition, since that route is unauthenticated. Empty leaves the
    /// UI without client-side chain access.
    pub public_rpc_url: String,
    pub vault_program_id: Pubkey,
    pub rbac_program_id: Pubkey,
    pub oracle_wrapper_program_id: Pubkey,
    pub vault_address: Pubkey,
    pub vault_id: u64,
    /// Fee payer on every transaction this backend builds, and the `payer` account on
    /// every proxy that creates one. Mirrored from [`BackendSigningSettings`].
    pub payer: Pubkey,
    /// Minutes this request's transaction stays landable, taken from the signer that
    /// authorizes it. `None` leaves the blockhash-bounded placeholder.
    ///
    /// Per request, because the window belongs to the wallet doing the approving and
    /// one deployment can have several.
    pub signer_ttl_minutes: Option<u64>,
    /// Set per request for a custody or Squads signer, so the builders emit a
    /// durable-nonce transaction. `None` as loaded from the config file.
    pub durable_nonce: Option<crate::contract::DurableNonceContext>,
    /// Set per request when the signer is a multisig; see [`crate::contract::SquadsContext`].
    pub squads: Option<crate::contract::SquadsContext>,
    /// Set per request when the signer is a custody wallet: the wallet the instruction is
    /// granted to, which the request's `walletAddress` must name.
    pub custody_wallet: Option<Pubkey>,
    /// Stands in for the vault authority on chain, so route tests prepare without an RPC.
    #[cfg(test)]
    pub vault_authority_for_tests: Option<program_clients::rbac::accounts::VaultAuthority>,
    /// Stands in for the durable nonce the backend ensures on chain, so route tests prepare
    /// without an RPC.
    #[cfg(test)]
    pub durable_nonce_for_tests: Option<crate::contract::DurableNonceContext>,
}

/// Inbound webhook verification, and the Privy REST access the webhooks depend on.
#[derive(Debug, Clone)]
pub struct WebhookSettings {
    /// Shared secret for verifying inbound Sumsub webhook signatures
    /// (`X-Payload-Digest`). `None` disables the Sumsub webhook route (503).
    pub sumsub_webhook_secret: Option<Secret>,
    /// Signing secret for verifying inbound Privy webhook signatures (Svix scheme).
    /// `None` disables the Privy webhook route (503).
    pub privy_webhook_secret: Option<Secret>,
    /// Both webhooks use these to resolve an investor DID to its linked Solana
    /// wallets. `None` disables the webhooks' Privy access.
    pub privy_api: Option<PrivyApiConfig>,
    /// Investor-gateway base URL used to screen a wallet (Hypernative, via the
    /// gateway's `POST /api/screening`) before whitelisting it on-chain. Required
    /// (`CURATOR_SCREENING_GATEWAY_URL`): a wallet is never whitelisted unscreened.
    pub screening_gateway_url: String,
    /// Where the Sumsub webhook reports KYC outcomes for funnel analytics.
    /// `None` (`CURATOR_POSTHOG_KEY` unset) sends nothing.
    pub posthog: Option<PostHogConfig>,
}

/// PostHog project key and ingestion host. The key is public by design.
#[derive(Debug, Clone)]
pub struct PostHogConfig {
    pub api_key: String,
    pub host: String,
}

/// Investor-app Privy REST credentials. A different Privy app from the curator's own
/// browser-side one, which issues no DIDs and needs no credential here.
#[derive(Debug, Clone)]
pub struct PrivyApiConfig {
    pub app_id: String,
    pub app_secret: Secret,
    pub base_url: String,
}

/// Everything needed to pull a Chainlink report and push it on chain.
#[derive(Debug, Clone)]
pub struct ChainlinkConfig {
    pub settings: crate::chainlink::ChainlinkSettings,
    pub access_controller: Pubkey,
}

#[derive(Debug, Clone)]
pub enum CorsAllowedOrigins {
    Any,
    List(Vec<HeaderValue>),
}

/// On-disk JSON schema. `deny_unknown_fields` turns typos into startup errors rather
/// than silently-ignored settings.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawConfig {
    bind_host: Option<String>,
    http_port: Option<u16>,
    allowed_origins: Option<String>,
    /// Required and non-empty — see [`require_non_empty`].
    indexer_base_url: String,
    /// Required and non-empty — see [`require_non_empty`].
    vault_base_url: String,
    /// Key-less Solana endpoint reported to the browser by `/api/curator/config`. It
    /// must never be the endpoint this backend uses — that one carries a key.
    #[serde(default)]
    public_solana_rpc_url: String,
    vault_program_id: Base58Pubkey,
    rbac_program_id: Base58Pubkey,
    oracle_wrapper_program_id: Base58Pubkey,
    /// Curator's own Privy app. Public ids only — the browser signs with the wallet
    /// it connects, so the backend holds no credential for it.
    privy: Option<RawPrivy>,
    /// Investor-app Privy used by the webhooks. `app_id` is public; the secret comes
    /// from `INVESTOR_PRIVY_APP_SECRET`.
    investor_privy: Option<RawInvestorPrivy>,
    /// Entra ID SSO. Everything here is public; the client secret comes from
    /// `CURATOR_ENTRA_CLIENT_SECRET`.
    entra: Option<RawEntra>,
    /// Chainlink Data Streams. Public half only; the API key and secret come from
    /// `CHAINLINK_API_KEY` and `CHAINLINK_API_SECRET`.
    chainlink: Option<RawChainlink>,
    /// The custody wallets the vault authority grants instructions to, one entry each.
    #[serde(default)]
    custody_wallets: Vec<RawCustodyWallet>,
    /// Mounted keypair that is the authority on every nonce account this backend uses. It
    /// must not be a custody wallet or proposer; see [`InstructionSigner::nonce_authority`].
    nonce_authority_keypair_path: String,
    /// Mounted keypair for the protocol payer. Required: an operator, a custody wallet
    /// and an investor all sign without holding SOL.
    payer_keypair_path: String,
    /// Mounted keypair the KYC webhook signs the two vToken whitelist instructions with.
    vtoken_whitelist_keypair_path: String,
    /// The multisigs the vault authority grants instructions to, and who proposes on each.
    #[serde(default)]
    squads: Vec<RawSquad>,
    vaults: Vec<RawVault>,
    test_cutoff_interval_minutes: Option<NonZeroU32>,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawChainlink {
    /// Data Streams REST endpoint. Testnet and mainnet are different hosts, and a
    /// report from the wrong one fails verification on chain rather than here.
    rest_url: String,
    /// Chainlink's access controller for this network. Configured rather than derived
    /// from a flag, because the only symptom of the wrong one is a failed CPI at push
    /// time.
    access_controller: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawPrivy {
    app_id: String,
    #[serde(default)]
    client_id: String,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawInvestorPrivy {
    app_id: String,
    #[serde(default = "default_privy_base_url")]
    base_url: String,
}

fn default_privy_base_url() -> String {
    "https://auth.privy.io".to_string()
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct RawVault {
    /// A deploy picks it at random across the whole `u64`, and Helm's `int64` conversion
    /// silently collapses any value above `i64::MAX` to 0, so the ConfigMap renders it quoted
    /// (see helm/curator-backend/templates/configmap.yaml).
    vault_id: LosslessU64,
    /// Test/local-only oracle admin. When omitted, the local oracle update route is
    /// disabled; production deployments should leave this empty.
    local_oracle_admin_keypair_path: Option<String>,
    address_field_paths: Option<String>,
}

impl CuratorBackendSettings {
    /// Load from the file named by the required `CURATOR_BACKEND_CONFIG_PATH` env var.
    /// There is no default path — an unset var is a hard error.
    pub fn load() -> Result<Self, String> {
        let path = required_env("CURATOR_BACKEND_CONFIG_PATH")?;
        Self::from_file(std::path::Path::new(&path))
    }

    pub fn from_file(path: &std::path::Path) -> Result<Self, String> {
        let raw = std::fs::read_to_string(path)
            .map_err(|error| format!("read config {}: {error}", path.display()))?;
        let raw: RawConfig = json::from_str(&raw)
            .map_err(|error| format!("parse config {}: {error}", path.display()))?;
        Self::from_raw(raw)
    }

    fn from_raw(raw: RawConfig) -> Result<Self, String> {
        require_non_empty("indexer_base_url", &raw.indexer_base_url)?;
        require_non_empty("vault_base_url", &raw.vault_base_url)?;

        let port = raw.http_port.unwrap_or(8281);
        let bind_host = raw.bind_host.as_deref().unwrap_or("0.0.0.0");
        let bind_addr = format!("{bind_host}:{port}")
            .parse::<SocketAddr>()
            .map_err(|error| format!("invalid bind address: {error}"))?;
        let allowed_origins = parse_allowed_origins(raw.allowed_origins.as_deref().unwrap_or("*"))?;

        let vault =
            match raw.vaults.as_slice() {
                [vault] => vault,
                [] => return Err("config `vaults` must contain exactly one vault".to_string()),
                _ => return Err(
                    "config `vaults` currently supports exactly one vault (multi-vault routing \
                     is not yet implemented)"
                        .to_string(),
                ),
            };

        let (privy_app_id, privy_client_id) = raw
            .privy
            .as_ref()
            .map(|privy| (privy.app_id.clone(), privy.client_id.clone()))
            .unwrap_or_default();

        // Everything borrowing `raw` is computed before its owned fields move into the
        // struct literal. Signing goes first so the contract settings can take the
        // payer's address off the loaded keypair rather than reading the file again.
        let entra = parse_entra(raw.entra.as_ref(), env_value("CURATOR_ENTRA_CLIENT_SECRET"))?;
        let chainlink = parse_chainlink(
            raw.chainlink.as_ref(),
            env_value("CHAINLINK_API_KEY"),
            env_value("CHAINLINK_API_SECRET"),
        )?;
        let backend_signing = BackendSigningSettings::from_raw(
            &raw.nonce_authority_keypair_path,
            &raw.payer_keypair_path,
            &raw.vtoken_whitelist_keypair_path,
            &raw.custody_wallets,
            &raw.squads,
        )?;
        let contract =
            CuratorContractSettings::from_raw(&raw, vault, backend_signing.payer_address())?;
        let local_oracle_admin = vault
            .local_oracle_admin_keypair_path
            .as_deref()
            .map(read_keypair)
            .transpose()?
            .map(Arc::new);
        let webhooks = parse_webhooks(raw.investor_privy.as_ref())?;
        let database = parse_database()?;
        let curator_address_field_paths = parse_field_paths(
            vault
                .address_field_paths
                .as_deref()
                .unwrap_or(DEFAULT_CURATOR_ADDRESS_FIELD_PATHS),
        );

        Ok(Self {
            bind_addr,
            allowed_origins,
            indexer_base_url: raw.indexer_base_url,
            vault_base_url: raw.vault_base_url,
            privy_app_id,
            privy_client_id,
            entra,
            chainlink,
            contract,
            backend_signing,
            local_oracle_admin,
            webhooks,
            database,
            curator_address_field_paths,
            test_cutoff_interval_minutes: raw.test_cutoff_interval_minutes,
        })
    }

    #[cfg(test)]
    pub fn for_tests() -> Self {
        use solana_keypair::Signer;

        let whitelist = Keypair::new();
        let whitelist_address = whitelist.pubkey();
        let custody_wallet: Pubkey = TEST_CUSTODY_WALLET.parse().expect("valid test wallet");
        let backend_signing = BackendSigningSettings::for_tests(whitelist, custody_wallet);
        // Same payer in both, as `from_raw` establishes.
        let mut contract = CuratorContractSettings {
            payer: backend_signing.payer_address(),
            durable_nonce_for_tests: Some(crate::contract::DurableNonceContext {
                authority: backend_signing.nonce_authority_address(),
                ..crate::contract::fixtures::nonce_context()
            }),
            ..CuratorContractSettings::for_tests()
        };
        for &instruction in crate::instructions::VaultInstruction::ALL {
            let grant = match instruction.custodiable() {
                crate::instructions::Custodiable::LocalOnly => whitelist_address,
                crate::instructions::Custodiable::Yes => custody_wallet,
            };
            contract.grant_for_tests(instruction, grant);
        }
        Self {
            bind_addr: "127.0.0.1:8281".parse().expect("valid test bind addr"),
            allowed_origins: CorsAllowedOrigins::Any,
            indexer_base_url: "http://127.0.0.1:8281".to_string(),
            vault_base_url: "http://127.0.0.1:8281".to_string(),
            privy_app_id: "test-privy-app-id".to_string(),
            privy_client_id: "test-privy-client-id".to_string(),
            // SSO off by default in tests, so the existing route tests keep exercising
            // the handlers rather than the sign-in redirect. Tests that cover
            // authorization build their own settings.
            entra: None,
            chainlink: None,
            contract,
            backend_signing,
            local_oracle_admin: None,
            webhooks: WebhookSettings {
                sumsub_webhook_secret: Some("test-sumsub-webhook-secret".to_string().into()),
                privy_webhook_secret: Some(
                    "whsec_dGVzdC1wcml2eS13ZWJob29rLXNlY3JldA=="
                        .to_string()
                        .into(),
                ),
                privy_api: Some(PrivyApiConfig {
                    app_id: "test-investor-privy-app-id".to_string(),
                    app_secret: "test-investor-privy-app-secret".to_string().into(),
                    base_url: "https://auth.privy.io".to_string(),
                }),
                screening_gateway_url: "https://gateway.test".to_string(),
                posthog: None,
            },
            // A closed port, so an accidental query fails at once.
            database: DatabaseConfig {
                host: "127.0.0.1".into(),
                port: 1,
                name: "investor_records".into(),
                user: "records_curator".into(),
                password: Secret::new("unused"),
                ssl_mode: PgSslMode::Disable,
            },
            curator_address_field_paths: parse_field_paths(DEFAULT_CURATOR_ADDRESS_FIELD_PATHS),
            test_cutoff_interval_minutes: None,
        }
    }
}

fn parse_database() -> Result<DatabaseConfig, String> {
    DatabaseConfig::from_env()
        .map_err(|error| format!("investor records database: {error}"))?
        .ok_or_else(|| "INVESTOR_RECORDS_DATABASE_HOST is required".to_string())
}

impl CuratorContractSettings {
    /// TTL for the `expires_at` a proxy built with these settings carries.
    pub(crate) fn proxy_ttl_seconds(&self) -> i64 {
        // Absent only where no signer was resolved, which is a locally-signed
        // transaction bounded by its blockhash anyway.
        ttl_minutes_to_seconds(
            self.signer_ttl_minutes
                .unwrap_or(BLOCKHASH_BOUNDED_TTL_MINUTES),
        )
    }

    fn from_raw(raw: &RawConfig, vault: &RawVault, payer: Pubkey) -> Result<Self, String> {
        Ok(Self {
            // From the environment, so the api key never reaches the configmap the
            // config file is rendered into.
            internal_rpc_url: required_env("SOLANA_RPC_URL")?.into(),
            public_rpc_url: raw.public_solana_rpc_url.clone(),
            vault_program_id: *raw.vault_program_id,
            rbac_program_id: *raw.rbac_program_id,
            oracle_wrapper_program_id: *raw.oracle_wrapper_program_id,
            vault_address: vault::vault_pda(*raw.vault_program_id, *vault.vault_id),
            vault_id: *vault.vault_id,
            payer,
            // Set per request from the signer that authorizes the instruction.
            signer_ttl_minutes: None,
            durable_nonce: None,
            squads: None,
            custody_wallet: None,
            #[cfg(test)]
            vault_authority_for_tests: None,
            #[cfg(test)]
            durable_nonce_for_tests: None,
        })
    }

    #[cfg(test)]
    pub(crate) fn for_tests() -> Self {
        const VAULT_PROGRAM_ID: Pubkey = pubkey!("EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa");
        Self {
            internal_rpc_url: "http://127.0.0.1:8899".to_string().into(),
            // Deliberately not the same string as the internal one, so a test asserting
            // on what /api/curator/config serves cannot pass by coincidence.
            public_rpc_url: "http://127.0.0.1:9899".to_string(),
            vault_program_id: VAULT_PROGRAM_ID,
            rbac_program_id: pubkey!("4nuAcGWtRWa6gTN1kc9jEX5u3HmbbnnZZ9u8wW8FKJPs"),
            oracle_wrapper_program_id: pubkey!("HExrWEj2rBHut6KJjsRSmP1WxWA1BtVRmSf3FmPcJcob"),
            vault_address: vault::vault_pda(VAULT_PROGRAM_ID, 1),
            vault_id: 1,
            payer: pubkey!("PAYER11111111111111111111111111111111111111"),
            signer_ttl_minutes: None,
            durable_nonce: None,
            squads: None,
            custody_wallet: None,
            vault_authority_for_tests: None,
            durable_nonce_for_tests: None,
        }
    }

    /// Grants `instruction` to `grant` on the vault authority route tests read.
    #[cfg(test)]
    pub(crate) fn grant_for_tests(
        &mut self,
        instruction: crate::instructions::VaultInstruction,
        grant: Pubkey,
    ) {
        use bytemuck::Zeroable;

        let authority = self
            .vault_authority_for_tests
            .get_or_insert_with(program_clients::rbac::accounts::VaultAuthority::zeroed);
        authority.permissions[usize::from(instruction.discriminator())] = grant;
    }
}

/// Reject an empty (or whitespace-only) value for a required setting. Helm renders an
/// unset `.Values.config` key as `""` and serde's `String` accepts it, which would
/// boot a backend that fails every request instead of failing at startup.
fn require_non_empty(name: &str, value: &str) -> Result<(), String> {
    if value.trim().is_empty() {
        return Err(format!("config `{name}` must not be empty"));
    }
    Ok(())
}

fn required_env(name: &str) -> Result<String, String> {
    env_value(name).ok_or_else(|| format!("{name} is required"))
}

fn read_keypair(path: &str) -> Result<Keypair, String> {
    read_keypair_file(path).map_err(|error| format!("read {path}: {error}"))
}

/// So a caller can join a path onto a base URL unconditionally.
fn trim_trailing_slash(url: &str) -> String {
    url.trim_end_matches('/').to_string()
}

/// An integration configured as a public block in the file plus a secret from the
/// environment: both halves or neither, so a half-configured one fails at startup
/// rather than when a request first needs it.
fn require_both<'a, B, S>(
    block_name: &str,
    env_name: &str,
    block: Option<&'a B>,
    secret: Option<S>,
) -> Result<Option<(&'a B, S)>, String> {
    match (block, secret) {
        (None, None) => Ok(None),
        (Some(block), Some(secret)) => Ok(Some((block, secret))),
        _ => Err(format!(
            "`{block_name}` (config) and {env_name} (env) must be set together"
        )),
    }
}

/// Chainlink Data Streams: endpoint and access controller from the file, credentials
/// from the environment.
fn parse_chainlink(
    chainlink: Option<&RawChainlink>,
    api_key: Option<String>,
    api_secret: Option<String>,
) -> Result<Option<ChainlinkConfig>, String> {
    let credentials = match (api_key, api_secret) {
        (None, None) => None,
        (Some(api_key), Some(api_secret)) => Some((api_key, api_secret)),
        _ => {
            return Err(
                "CHAINLINK_API_KEY and CHAINLINK_API_SECRET must be set together".to_string(),
            )
        }
    };
    let Some((chainlink, (api_key, api_secret))) = require_both(
        "chainlink",
        "CHAINLINK_API_KEY/CHAINLINK_API_SECRET",
        chainlink,
        credentials,
    )?
    else {
        return Ok(None);
    };

    require_non_empty("chainlink.rest_url", &chainlink.rest_url)?;
    Ok(Some(ChainlinkConfig {
        settings: crate::chainlink::ChainlinkSettings {
            rest_url: trim_trailing_slash(&chainlink.rest_url),
            api_key,
            api_secret,
        },
        access_controller: chainlink
            .access_controller
            .parse()
            .map_err(|error| format!("chainlink.access_controller is not a pubkey: {error}"))?,
    }))
}

fn parse_webhooks(investor_privy: Option<&RawInvestorPrivy>) -> Result<WebhookSettings, String> {
    let privy_api = require_both(
        "investor_privy",
        "INVESTOR_PRIVY_APP_SECRET",
        investor_privy,
        env_value("INVESTOR_PRIVY_APP_SECRET"),
    )?
    .map(|(privy, app_secret)| PrivyApiConfig {
        app_id: privy.app_id.clone(),
        app_secret: app_secret.into(),
        base_url: trim_trailing_slash(&privy.base_url),
    });

    Ok(WebhookSettings {
        sumsub_webhook_secret: env_value("INVESTOR_SUMSUB_WEBHOOK_SECRET").map(Secret::from),
        privy_webhook_secret: env_value("INVESTOR_PRIVY_WEBHOOK_SECRET").map(Secret::from),
        privy_api,
        screening_gateway_url: required_env("CURATOR_SCREENING_GATEWAY_URL")?,
        posthog: env_value("CURATOR_POSTHOG_KEY").map(|api_key| PostHogConfig {
            api_key,
            host: trim_trailing_slash(
                &env_value("CURATOR_POSTHOG_HOST")
                    .unwrap_or_else(|| DEFAULT_POSTHOG_HOST.to_string()),
            ),
        }),
    })
}

fn parse_allowed_origins(raw: &str) -> Result<CorsAllowedOrigins, String> {
    let raw = raw.trim();
    if raw == "*" {
        return Ok(CorsAllowedOrigins::Any);
    }

    let mut origins = Vec::new();
    for origin in raw
        .split(',')
        .map(str::trim)
        .filter(|origin| !origin.is_empty())
    {
        if origin == "*" {
            return Err("`allowed_origins` must be `*` or explicit origins, not both".to_string());
        }
        origins.push(
            origin
                .parse::<HeaderValue>()
                .map_err(|error| format!("invalid `allowed_origins` entry `{origin}`: {error}"))?,
        );
    }

    if origins.is_empty() {
        return Err("`allowed_origins` must be `*` or a comma-separated origin list".to_string());
    }

    Ok(CorsAllowedOrigins::List(origins))
}
