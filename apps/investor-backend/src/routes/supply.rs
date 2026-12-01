//! `GET /v1/circulating-supply`
//!
//! Public, unauthenticated circulating supply of the configured vault's
//! vToken, in the shape token-listing aggregators ask for:
//!
//! ```json
//! {"circulatingSupply": 12345.678901}
//! ```
//!
//! The value is in whole tokens (raw units divided by `10^decimals`), and
//! excludes vTokens escrowed in the vault's `vtoken_vault`. Those are locked
//! by pending redemption proposals: they are burned when the redemption
//! settles or handed back on cancel, and the holder can't move them meanwhile.
//!
//! The route is public, so the figure is cached in-process ([`SupplyCache`]):
//! however many callers there are, the RPC node sees at most one refresh per
//! [`CACHE_TTL`], and concurrent misses share that one refresh.

use std::future::Future;
use std::sync::Arc;
use std::time::{Duration, Instant};

use crate::error::InvestorBackendError;
use crate::routes::vault::fetch_vault;
use crate::state::AppState;
use anchor_lang::prelude::Pubkey;
use axum::{
    extract::State,
    http::{header, HeaderValue},
    response::IntoResponse,
    routing::get,
    Json, Router,
};
use bff_core::redact_urls;
use program_clients::vault;
use serde::Serialize;
use spl_token::solana_program::program_pack::Pack;
use spl_token::state::{Account as TokenAccount, Mint};
use tokio::sync::Mutex;

/// How long a fetched figure is served before the next request refreshes it.
const CACHE_TTL: Duration = Duration::from_secs(60);

/// Lets aggregators and any CDN in front reuse the response too. It doesn't
/// protect the RPC node on its own: a caller that ignores it is still served
/// from [`SupplyCache`].
const CACHE_CONTROL: &str = "public, max-age=60";

/// The last circulating supply figure and when it was fetched.
///
/// The lock is held across the refresh, so concurrent misses queue behind
/// one RPC round trip and then read its result instead of each starting their
/// own. Failures aren't cached; the next request retries, still one at a time.
pub(crate) struct SupplyCache {
    ttl: Duration,
    entry: Mutex<Option<(Instant, f64)>>,
}

impl SupplyCache {
    pub fn new() -> Self {
        Self::with_ttl(CACHE_TTL)
    }

    fn with_ttl(ttl: Duration) -> Self {
        Self {
            ttl,
            entry: Mutex::new(None),
        }
    }

    async fn get_or_refresh<F, Fut, E>(&self, fetch: F) -> Result<f64, E>
    where
        F: FnOnce() -> Fut,
        Fut: Future<Output = Result<f64, E>>,
    {
        let mut entry = self.entry.lock().await;
        if let Some((fetched_at, value)) = *entry {
            if fetched_at.elapsed() < self.ttl {
                return Ok(value);
            }
        }
        let value = fetch().await?;
        *entry = Some((Instant::now(), value));
        Ok(value)
    }
}

pub fn router() -> Router<Arc<AppState>> {
    Router::new().route("/circulating-supply", get(handler))
}

#[derive(Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CirculatingSupplyResponse {
    pub circulating_supply: f64,
}

async fn handler(
    State(state): State<Arc<AppState>>,
) -> Result<impl IntoResponse, InvestorBackendError> {
    let circulating_supply = state
        .supply_cache
        .get_or_refresh(|| fetch_circulating_supply(&state))
        .await?;
    Ok((
        [(
            header::CACHE_CONTROL,
            HeaderValue::from_static(CACHE_CONTROL),
        )],
        Json(CirculatingSupplyResponse { circulating_supply }),
    ))
}

async fn fetch_circulating_supply(state: &AppState) -> Result<f64, InvestorBackendError> {
    let commitment = state.config.commitment;
    let vault_pda = vault::vault_pda(state.config.vault_program_id, state.config.vault_id);
    let vault = fetch_vault(&state.rpc, &vault_pda, commitment).await?;
    let (vtoken_mint, vtoken_vault) = (vault.vtoken_mint, vault.vtoken_vault);

    // One batched read so supply and escrow come from the same slot.
    let response = state
        .rpc
        .get_multiple_accounts_with_commitment(&[vtoken_mint, vtoken_vault], commitment)
        .await
        .map_err(|err| InvestorBackendError::Rpc(redact_urls(&err)))?;
    let mut accounts = response.value.into_iter();
    let mint_data = accounts.next().flatten().map(|a| a.data);
    let escrow_data = accounts.next().flatten().map(|a| a.data);

    let mint = decode_mint(mint_data.as_deref(), &vtoken_mint)?;
    let escrowed = decode_escrow_amount(escrow_data.as_deref(), &vtoken_vault)?;

    Ok(circulating_supply(mint.supply, escrowed, mint.decimals))
}

fn decode_mint(data: Option<&[u8]>, mint: &Pubkey) -> Result<Mint, InvestorBackendError> {
    let data = data.ok_or_else(|| {
        InvestorBackendError::VaultMalformed(format!("vToken mint {mint} not found"))
    })?;
    Mint::unpack(data)
        .map_err(|err| InvestorBackendError::VaultMalformed(format!("vToken mint {mint}: {err}")))
}

fn decode_escrow_amount(
    data: Option<&[u8]>,
    vtoken_vault: &Pubkey,
) -> Result<u64, InvestorBackendError> {
    let data = data.ok_or_else(|| {
        InvestorBackendError::VaultMalformed(format!("vToken vault {vtoken_vault} not found"))
    })?;
    TokenAccount::unpack(data).map(|a| a.amount).map_err(|err| {
        InvestorBackendError::VaultMalformed(format!("vToken vault {vtoken_vault}: {err}"))
    })
}

/// Raw supply minus escrow, scaled to whole tokens. Both operands are exact
/// in an `f64` below 2^53 raw units and IEEE division rounds correctly, so
/// the serialised number is the exact decimal for any realistic supply.
fn circulating_supply(supply: u64, escrowed: u64, decimals: u8) -> f64 {
    let raw = supply.saturating_sub(escrowed);
    raw as f64 / 10f64.powi(i32::from(decimals))
}

#[cfg(test)]
mod tests {
    use super::*;
    use spl_token::solana_program::program_option::COption;
    use spl_token::state::AccountState;
    use std::sync::atomic::{AtomicUsize, Ordering};

    fn packed_mint(supply: u64, decimals: u8) -> Vec<u8> {
        let mut buf = vec![0u8; Mint::LEN];
        Mint::pack(
            Mint {
                mint_authority: COption::Some(Pubkey::new_unique()),
                supply,
                decimals,
                is_initialized: true,
                freeze_authority: COption::None,
            },
            &mut buf,
        )
        .expect("pack mint");
        buf
    }

    fn packed_token_account(mint: Pubkey, amount: u64) -> Vec<u8> {
        let mut buf = vec![0u8; TokenAccount::LEN];
        TokenAccount::pack(
            TokenAccount {
                mint,
                owner: Pubkey::new_unique(),
                amount,
                delegate: COption::None,
                state: AccountState::Initialized,
                is_native: COption::None,
                delegated_amount: 0,
                close_authority: COption::None,
            },
            &mut buf,
        )
        .expect("pack token account");
        buf
    }

    #[test]
    fn serialises_in_the_shape_aggregators_expect() {
        let body = CirculatingSupplyResponse {
            circulating_supply: 12_345.678_901,
        };
        assert_eq!(
            serde_json::to_string(&body).unwrap(),
            r#"{"circulatingSupply":12345.678901}"#
        );
    }

    #[test]
    fn excludes_escrowed_redemptions_and_scales_by_decimals() {
        assert_eq!(
            circulating_supply(12_345_678_901, 1_000_000, 6),
            12_344.678_901
        );
        assert_eq!(circulating_supply(5_000_000, 0, 6), 5.0);
        assert_eq!(circulating_supply(42, 0, 0), 42.0);
    }

    #[test]
    fn never_goes_negative() {
        assert_eq!(circulating_supply(1, 2, 6), 0.0);
    }

    #[test]
    fn decodes_supply_and_escrow_from_account_bytes() {
        let mint_key = Pubkey::new_unique();
        let mint = decode_mint(Some(&packed_mint(9_000_000, 6)), &mint_key).expect("mint");
        let escrow = decode_escrow_amount(
            Some(&packed_token_account(mint_key, 250_000)),
            &Pubkey::new_unique(),
        )
        .expect("escrow");
        assert_eq!(circulating_supply(mint.supply, escrow, mint.decimals), 8.75);
    }

    #[test]
    fn missing_accounts_are_reported_by_address() {
        let key = Pubkey::new_unique();
        match decode_mint(None, &key) {
            Err(InvestorBackendError::VaultMalformed(msg)) => {
                assert!(msg.contains(&key.to_string()), "{msg}")
            }
            other => panic!("unexpected: {other:?}"),
        }
        match decode_escrow_amount(None, &key) {
            Err(InvestorBackendError::VaultMalformed(msg)) => {
                assert!(msg.contains(&key.to_string()), "{msg}")
            }
            other => panic!("unexpected: {other:?}"),
        }
    }

    /// A fetch that counts its calls and yields once, so concurrent callers
    /// really do overlap with it.
    async fn counted(calls: &AtomicUsize, value: f64) -> Result<f64, &'static str> {
        calls.fetch_add(1, Ordering::SeqCst);
        tokio::task::yield_now().await;
        Ok(value)
    }

    #[tokio::test]
    async fn supply_cache_serves_a_fresh_figure_without_refetching() {
        let cache = SupplyCache::new();
        let calls = AtomicUsize::new(0);
        assert_eq!(cache.get_or_refresh(|| counted(&calls, 1.5)).await, Ok(1.5));
        assert_eq!(cache.get_or_refresh(|| counted(&calls, 9.0)).await, Ok(1.5));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn supply_cache_refetches_once_the_figure_expires() {
        let cache = SupplyCache::with_ttl(Duration::ZERO);
        let calls = AtomicUsize::new(0);
        assert_eq!(cache.get_or_refresh(|| counted(&calls, 1.5)).await, Ok(1.5));
        assert_eq!(cache.get_or_refresh(|| counted(&calls, 9.0)).await, Ok(9.0));
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn concurrent_misses_share_one_fetch() {
        let cache = SupplyCache::new();
        let calls = AtomicUsize::new(0);
        let results = tokio::join!(
            cache.get_or_refresh(|| counted(&calls, 3.0)),
            cache.get_or_refresh(|| counted(&calls, 4.0)),
            cache.get_or_refresh(|| counted(&calls, 5.0)),
        );
        assert_eq!(results, (Ok(3.0), Ok(3.0), Ok(3.0)));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }

    #[tokio::test]
    async fn supply_cache_does_not_keep_failures() {
        let cache = SupplyCache::new();
        assert_eq!(
            cache
                .get_or_refresh(|| async { Err::<f64, _>("rpc down") })
                .await,
            Err("rpc down")
        );
        let calls = AtomicUsize::new(0);
        assert_eq!(cache.get_or_refresh(|| counted(&calls, 2.0)).await, Ok(2.0));
        assert_eq!(calls.load(Ordering::SeqCst), 1);
    }
}
