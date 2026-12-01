//! Pushing a fresh Chainlink report into the vault's oracle wrappers, on demand.
//!
//! The vault reads its price through a CPI at execution time, and `get_price`
//! rejects a feed older than the wrapper's `staleness_threshold_seconds`. A
//! custody-signed curator transaction can sit unsigned for hours, so by the time
//! it is submitted the cached price may be old enough that the transaction fails
//! outright. Refreshing immediately before submission is what keeps a
//! price-sensitive operation landable — and keeps it priced against something
//! current rather than whatever was cached when it was prepared.
//!
//! Only stream-cache wrappers are refreshable. A `Local` wrapper is a mock whose
//! price is set by an operator, so there is nothing upstream to pull.

use std::time::Duration;

use anchor_lang::{prelude::Pubkey, AccountDeserialize};
use bff_core::redact_urls;
use chainlink_streams::{OracleWrapperConfigExt, ReportExt};
use serde::Serialize;
use solana_common::json::{Base58Pubkey, FeedId};
use solana_keypair::{Keypair, Signer};
use solana_rpc_client::api::client_error::{Error as RpcClientError, TransactionError};
use solana_rpc_client::rpc_client::RpcClient;
use solana_transaction::InstructionError;

use oracle_wrapper::accounts::OracleWrapperConfig;
use program_clients::oracle_wrapper;

use crate::chainlink::{fetch_latest_report, ChainlinkSettings};
use crate::config::CuratorContractSettings;

use super::accounts::read_vault;
use super::error::ContractError;
use super::rpc::rpc_client;
use super::transaction::blockhash_transaction;

/// What happened to one wrapper, so a caller can tell "refreshed" from "there was
/// nothing to refresh" — the two must not look alike to whoever submits next.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    tag = "status"
)]
pub enum FeedRefresh {
    /// A report was fetched and pushed on chain.
    Refreshed {
        feed: FeedId,
        wrapper_config: Base58Pubkey,
        signature: String,
    },
    /// The wrapper already held a report at least as new as the one we pulled, so
    /// the push was rejected and no transaction landed. The cached price is
    /// current, which is what the caller asked for.
    AlreadyFresh {
        feed: FeedId,
        wrapper_config: Base58Pubkey,
    },
    /// The wrapper is not backed by a Chainlink stream, so there is nothing to pull.
    Skipped {
        feed: FeedId,
        wrapper_config: Base58Pubkey,
        reason: String,
    },
}

/// `OracleError::PriceRegression`, which the wrapper raises for any report that
/// is not strictly newer than the one it has cached. Pinned rather than read from
/// the IDL because the number is what the runtime reports; `price_regression_code_matches_idl`
/// keeps the two from drifting.
const PRICE_REGRESSION_CODE: u32 = 6008;

/// Whether a failed push was the wrapper refusing to move the price backwards.
///
/// That happens whenever something else cached an equal-or-newer report first —
/// a concurrent submit, or the chainlink-watcher — and for a refresh it is the
/// desired end state rather than a failure. Covers both the preflight rejection
/// and the landed-then-failed transaction: `get_transaction_error` folds
/// `SendTransactionPreflightFailure` and `ErrorKind::TransactionError` together.
fn is_price_regression(error: &RpcClientError) -> bool {
    matches!(
        error.get_transaction_error(),
        Some(TransactionError::InstructionError(
            _,
            InstructionError::Custom(PRICE_REGRESSION_CODE)
        ))
    )
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OracleRefresh {
    pub feeds: Vec<FeedRefresh>,
}

/// Everything a single refresh needs that is the same for every feed.
struct RefreshContext<'a> {
    http: reqwest::Client,
    chainlink: &'a ChainlinkSettings,
    rpc: RpcClient,
    payer: &'a Keypair,
    access_controller: Pubkey,
    program_id: Pubkey,
}

/// Fetch the latest report for `wrapper`'s feed and cache it on chain.
async fn refresh_one(
    ctx: &RefreshContext<'_>,
    label: &str,
    wrapper_config_address: Pubkey,
) -> Result<FeedRefresh, ContractError> {
    let RefreshContext {
        http,
        chainlink,
        rpc,
        payer,
        access_controller,
        program_id,
    } = ctx;
    let account = rpc.get_account(&wrapper_config_address).map_err(|error| {
        format!(
            "read {label} oracle wrapper {wrapper_config_address}: {}",
            redact_urls(&error)
        )
    })?;
    let config =
        OracleWrapperConfig::try_deserialize(&mut account.data.as_slice()).map_err(|error| {
            format!("decode {label} oracle wrapper {wrapper_config_address}: {error}")
        })?;

    let feed_id = FeedId::from(config.feed_id);
    let Some(stream_cache) = config.to_stream_cache(*program_id, wrapper_config_address) else {
        return Ok(FeedRefresh::Skipped {
            feed: feed_id,
            wrapper_config: wrapper_config_address.into(),
            reason: format!(
                "{label} wrapper is in {:?} mode, not a Chainlink stream cache",
                config.oracle_mode
            ),
        });
    };

    let report = fetch_latest_report(http, chainlink, &feed_id.to_string()).await?;
    let full_report = report.full_report_bytes()?;
    let instruction = stream_cache.update_ix(*access_controller, payer.pubkey(), &full_report)?;

    // A recent blockhash is right here even though curator transactions use a
    // durable nonce: this one is signed and submitted in the same breath, and it
    // must not be landable later — a stale report cached after the fact would
    // defeat the point of refreshing.
    let mut transaction = blockhash_transaction(rpc, payer.pubkey(), vec![instruction])?;
    transaction
        .try_sign(&[payer], transaction.message.recent_blockhash)
        .map_err(|error| format!("sign Chainlink report transaction: {error}"))?;
    let signature = match rpc.send_and_confirm_transaction(&transaction) {
        Ok(signature) => signature,
        Err(error) if is_price_regression(&error) => {
            return Ok(FeedRefresh::AlreadyFresh {
                feed: feed_id,
                wrapper_config: wrapper_config_address.into(),
            })
        }
        Err(error) => {
            return Err(format!("push {label} Chainlink report: {}", redact_urls(&error)).into())
        }
    };

    Ok(FeedRefresh::Refreshed {
        feed: feed_id,
        wrapper_config: wrapper_config_address.into(),
        signature: signature.to_string(),
    })
}

/// Refresh both of the vault's price feeds.
///
/// Returns an entry per wrapper whether or not it was refreshable, so a caller
/// that expected a Chainlink feed and got a local mock can tell.
pub async fn refresh_vault_price_feeds(
    settings: &CuratorContractSettings,
    chainlink: &ChainlinkSettings,
    access_controller: Pubkey,
    payer: &Keypair,
) -> Result<OracleRefresh, ContractError> {
    let rpc = rpc_client(settings);
    // Read from the vault rather than configured, so a wrapper swapped in by
    // `update_vault_config` is picked up without a redeploy.
    let vault_state = read_vault(&rpc, settings.vault_address)?;
    let ctx = RefreshContext {
        http: reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .unwrap_or_default(),
        chainlink,
        rpc,
        payer,
        access_controller,
        program_id: settings.oracle_wrapper_program_id,
    };

    let mut feeds = Vec::with_capacity(2);
    for (label, wrapper) in [
        ("vToken", vault_state.vtoken_oracle_wrapper_config),
        ("stablecoin", vault_state.stablecoin_oracle_wrapper_config),
    ] {
        feeds.push(refresh_one(&ctx, label, wrapper).await?);
    }
    Ok(OracleRefresh { feeds })
}

#[cfg(test)]
mod oracle_tests {
    use super::*;
    use serde_json::Value;

    /// The runtime reports a program error by number, so the constant we match on
    /// has to be the one the deployed wrapper raises. The IDL is generated from
    /// that program, so it is the thing to check against.
    #[test]
    fn price_regression_code_matches_idl() {
        let idl: Value = serde_json::from_str(oracle_wrapper::IDL).unwrap();
        let name = idl["errors"]
            .as_array()
            .unwrap()
            .iter()
            .find(|error| error["code"] == PRICE_REGRESSION_CODE)
            .map(|error| error["name"].as_str().unwrap().to_string());
        assert_eq!(name.as_deref(), Some("PriceRegression"));
    }

    /// A price regression is the only failure a refresh may swallow. Anything
    /// else — another program error, a transport failure — has to stay fatal,
    /// because submitting against a price that was not refreshed is the case this
    /// endpoint exists to prevent.
    #[test]
    fn only_price_regression_counts_as_already_fresh() {
        use solana_rpc_client::api::client_error::ErrorKind;

        let regression = RpcClientError::from(ErrorKind::TransactionError(
            TransactionError::InstructionError(0, InstructionError::Custom(PRICE_REGRESSION_CODE)),
        ));
        assert!(is_price_regression(&regression));

        // 6006 is StalePrice: the report itself was too old to accept, which is a
        // refresh that did not work.
        let stale = RpcClientError::from(ErrorKind::TransactionError(
            TransactionError::InstructionError(0, InstructionError::Custom(6006)),
        ));
        assert!(!is_price_regression(&stale));

        let broke = RpcClientError::from(ErrorKind::Custom("connection reset".into()));
        assert!(!is_price_regression(&broke));
    }
}
