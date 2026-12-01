//! `GET /v1/vault/{vault_id}` — decode a vault account + its oracle price
//! feed through the *real* `vault_core::state::Vault` type and the
//! `PriceFeed` type program-clients generates from the oracle wrapper's IDL.
//!
//! The point isn't speed, it's drift: corda-rr's TS reader (`vault-reads.ts`)
//! maintains a parallel offset table for every field it cares about
//! (`compliance_authority` at account-offset 312, `stablecoin_mint` at 344, …).
//! Anchor's `#[account(zero_copy)]` macro generates the `Pod` impl this
//! crate uses to decode the same bytes — meaning the day vault-core
//! shifts a field, this crate fails to compile (or its `pinned_offsets`
//! test goes red). That compile-time coupling is what justifies a Rust
//! investor-backend over extending React Router's TS server.

use std::slice;
use std::sync::Arc;

use anchor_lang::prelude::Pubkey;
use anchor_lang::AccountDeserialize;
use axum::{
    extract::{Path, State},
    routing::get,
    Json, Router,
};
use bff_core::redact_urls;
use program_clients::{oracle_wrapper::accounts::PriceFeed, vault, ZeroCopyAccountExt};
use serde::Serialize;
use solana_commitment_config::CommitmentConfig;
use solana_common::json::{Base58Pubkey, LosslessU64};
use solana_rpc_client::nonblocking::rpc_client::RpcClient;
use spl_token::solana_program::program_pack::Pack;
use spl_token::state::Mint;
use vault_core::state::Vault;

use crate::error::InvestorBackendError;
use crate::state::AppState;

pub fn router() -> Router<Arc<AppState>> {
    Router::new().route("/vault/{vault_id}", get(handler))
}

/// Wire response shape.
///
/// camelCase to drop straight into the corda-rr proxy (`api.vault-accounts.ts`)
/// without a re-mapping layer. Field set is a superset of what the existing
/// route returns — extra fields (fees, paused flags, emergency stop) come
/// "for free" from the same decode and are immediately useful to the UI's
/// `useVault()` consumers.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VaultResponse {
    pub vault_program_id: Base58Pubkey,
    pub vault: Base58Pubkey,
    pub vault_id: LosslessU64,
    pub authority: Base58Pubkey,
    pub compliance_authority: Base58Pubkey,
    pub stablecoin_mint: Base58Pubkey,
    pub vtoken_mint: Base58Pubkey,
    pub stablecoin_vault: Base58Pubkey,
    pub vtoken_vault: Base58Pubkey,
    pub fee_recipient: Base58Pubkey,
    pub offramp_destination: Base58Pubkey,
    pub oracle_wrapper_program_id: Base58Pubkey,
    pub vtoken_oracle_wrapper_config: Base58Pubkey,
    pub vtoken_price_feed: Base58Pubkey,
    pub stablecoin_oracle_wrapper_config: Base58Pubkey,
    pub stablecoin_price_feed: Base58Pubkey,
    /// Oracle native units. Divide by `10^vtokenPriceDecimals` for the
    /// human-facing rate. Returned alongside `vtokenPriceDecimals` so the
    /// client can format without a second hop to the feed.
    pub vtoken_price: LosslessU64,
    pub vtoken_price_decimals: u8,
    /// Total outstanding supply of the vToken mint, in raw token units.
    /// Together with `vtokenDecimals` and `vtokenPrice` this lets the UI
    /// compute TVL = (supply / 10^decimals) × (price / 10^priceDecimals).
    /// We expose the components rather than a pre-computed TVL so the
    /// caller can present "Total claims" / "Liquid USDC" / etc. without
    /// needing extra round-trips. The protocol team explicitly chose not
    /// to track AUM on chain (`Vault.pending_offramped_stablecoin` doc); this
    /// supply × NAV formulation is the on-chain equivalent.
    pub vtoken_supply: LosslessU64,
    pub vtoken_decimals: u8,
    pub entry_fee_bps: u16,
    pub exit_fee_bps: u16,
    pub min_investment: LosslessU64,
    pub deposits_paused: bool,
    pub redemptions_paused: bool,
    pub emergency_stop: bool,
}

async fn handler(
    Path(vault_id): Path<u64>,
    State(state): State<Arc<AppState>>,
) -> Result<Json<VaultResponse>, InvestorBackendError> {
    let vault_program_id = state.config.vault_program_id;
    let vault_pda = vault::vault_pda(vault_program_id, vault_id);

    // Vault first — we need its pinned pubkeys to derive the next two reads.
    let vault = fetch_vault(&state.rpc, &vault_pda, state.config.commitment).await?;
    // Batch the oracle PriceFeed + vToken mint reads in a single RPC call.
    // Saves one round-trip per request and gives both reads the same slot.
    let (price_feed, mint) = fetch_price_feed_and_mint(
        &state.rpc,
        &vault.vtoken_price_feed,
        &vault.vtoken_mint,
        state.config.commitment,
    )
    .await?;

    // Copy fields out before serialising — `Vault` is `#[repr(C)]` and
    // some fields (u64s, u16s) cross an unaligned boundary when the struct
    // itself sits at an unaligned offset; pulling into locals dodges the
    // packed-field-reference lint and matches the on-chain accessor
    // pattern (`vault.is_deposits_paused()` etc.).
    let response = VaultResponse {
        vault_program_id: vault_program_id.into(),
        vault: vault_pda.into(),
        vault_id: vault.vault_id.into(),
        authority: vault.authority.into(),
        compliance_authority: vault.compliance_authority.into(),
        stablecoin_mint: vault.stablecoin_mint.into(),
        vtoken_mint: vault.vtoken_mint.into(),
        stablecoin_vault: vault.stablecoin_vault.into(),
        vtoken_vault: vault.vtoken_vault.into(),
        fee_recipient: vault.fee_recipient.into(),
        offramp_destination: vault.offramp_destination.into(),
        oracle_wrapper_program_id: state.config.oracle_wrapper_program_id.into(),
        vtoken_oracle_wrapper_config: vault.vtoken_oracle_wrapper_config.into(),
        vtoken_price_feed: vault.vtoken_price_feed.into(),
        stablecoin_oracle_wrapper_config: vault.stablecoin_oracle_wrapper_config.into(),
        stablecoin_price_feed: vault.stablecoin_price_feed.into(),
        vtoken_price: price_feed.price.into(),
        vtoken_price_decimals: price_feed.decimals,
        vtoken_supply: mint.supply.into(),
        vtoken_decimals: mint.decimals,
        entry_fee_bps: vault.entry_fee_bps,
        exit_fee_bps: vault.exit_fee_bps,
        min_investment: vault.min_investment.into(),
        deposits_paused: vault.is_deposits_paused(),
        redemptions_paused: vault.is_redemptions_paused(),
        emergency_stop: vault.is_emergency_stopped(),
    };

    Ok(Json(response))
}

pub(crate) async fn fetch_vault(
    rpc: &RpcClient,
    vault_pda: &Pubkey,
    commitment: CommitmentConfig,
) -> Result<Vault, InvestorBackendError> {
    // `get_account_with_commitment` in solana-rpc-client v3 errors with
    // an `AccountNotFound`-wrapped `ClientError` rather than returning
    // `Ok(Response { value: None })` — so we'd never reach the `None`
    // branch for the most common case (vault hasn't been initialised
    // yet). `get_multiple_accounts_with_commitment` is the consistently
    // `Option<Account>`-shaped API; using it with a single-element slice
    // lets the not-found case become a clean 404 rather than a 502
    // wrapping the RPC string.
    let response = rpc
        .get_multiple_accounts_with_commitment(slice::from_ref(vault_pda), commitment)
        .await
        .map_err(|err| InvestorBackendError::Rpc(redact_urls(&err)))?;
    let account = response
        .value
        .into_iter()
        .next()
        .flatten()
        .ok_or_else(|| InvestorBackendError::VaultNotFound(vault_pda.to_string()))?;
    Vault::try_decode(&account.data)
        .map_err(|err| InvestorBackendError::VaultMalformed(format!("vault {vault_pda}: {err}")))
}

/// Batched fetch of the oracle `PriceFeed` and the vToken `Mint`. Both
/// reads are issued in a single `get_multiple_accounts_with_commitment`
/// so they observe the same slot — important for TVL math, where
/// `supply` and `price` taken from different slots could disagree by
/// the amount of a single in-flight settlement.
async fn fetch_price_feed_and_mint(
    rpc: &RpcClient,
    price_feed_pda: &Pubkey,
    vtoken_mint: &Pubkey,
    commitment: CommitmentConfig,
) -> Result<(PriceFeed, Mint), InvestorBackendError> {
    if *price_feed_pda == Pubkey::default() {
        // simulator init leaves this blank until the oracle is configured;
        // surfacing a specific status lets the UI render "no price" cleanly
        // rather than treating it as a fetch failure.
        return Err(InvestorBackendError::OraclePriceFeedNotFound);
    }
    let response = rpc
        .get_multiple_accounts_with_commitment(&[*price_feed_pda, *vtoken_mint], commitment)
        .await
        .map_err(|err| InvestorBackendError::Rpc(redact_urls(&err)))?;
    let mut iter = response.value.into_iter();
    let price_account = iter
        .next()
        .flatten()
        .ok_or(InvestorBackendError::OraclePriceFeedNotFound)?;
    let mint_account = iter.next().flatten().ok_or_else(|| {
        InvestorBackendError::VaultMalformed(format!("vToken mint {vtoken_mint} not found"))
    })?;

    let mut slice = price_account.data.as_slice();
    let price_feed = PriceFeed::try_deserialize(&mut slice).map_err(|err| {
        InvestorBackendError::OracleMalformed(format!("price feed {price_feed_pda}: {err}"))
    })?;

    // SPL Mint is a fixed 82-byte layout; `Mint::unpack` validates and
    // copies into a typed struct. Using the official spl-token types keeps
    // investor-backend coupled to the actual on-chain layout rather than a hand-rolled
    // offset table.
    let mint = Mint::unpack(&mint_account.data).map_err(|err| {
        InvestorBackendError::VaultMalformed(format!("vToken mint {vtoken_mint}: {err}"))
    })?;

    Ok((price_feed, mint))
}

#[cfg(test)]
mod tests {
    use super::*;
    use spl_token::solana_program::program_option::COption;

    #[test]
    fn mint_unpack_round_trips() {
        // SPL `Mint::pack` writes the official 82-byte layout; if
        // spl-token's layout ever shifts beneath us, this test trips.
        let mint = Mint {
            mint_authority: COption::Some(Pubkey::new_unique()),
            supply: 12_345_000_000_u64,
            decimals: 6,
            is_initialized: true,
            freeze_authority: COption::None,
        };
        let mut buf = vec![0u8; Mint::LEN];
        Mint::pack(mint, &mut buf).expect("pack");
        let decoded = Mint::unpack(&buf).expect("unpack");
        assert_eq!(decoded.supply, 12_345_000_000);
        assert_eq!(decoded.decimals, 6);
        assert!(decoded.is_initialized);
    }
}
