use crate::config::{BackendSigningSettings, CuratorContractSettings};
use anchor_lang::prelude::Pubkey;
use client::{accounts, args};
use oracle_wrapper_local::client;
use program_clients::{oracle_wrapper, oracle_wrapper_local};
use serde::Deserialize;
use solana_common::json::LosslessU64;
use solana_keypair::{Keypair, Signer};
use solana_rpc_client::rpc_client::RpcClient;

use super::error::ContractError;
use super::{
    rpc::rpc_client,
    signing::sign_prepared_transaction,
    transaction::{build_ix, prepare_direct_transaction},
    types::{PreparedCuratorTransaction, SignedCuratorTransaction},
};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalOraclePriceRequest {
    pub price_raw: LosslessU64,
}

pub fn execute_local_oracle_price_transaction(
    settings: &CuratorContractSettings,
    signing: &BackendSigningSettings,
    admin: Option<&Keypair>,
    request: LocalOraclePriceRequest,
) -> Result<SignedCuratorTransaction, ContractError> {
    let admin = admin.ok_or_else(|| {
        "local oracle updates are disabled; configure local_oracle_admin_keypair_path only for the local stack"
            .to_string()
    })?;
    let price = *request.price_raw;
    if price == 0 {
        return Err(ContractError::invalid(
            "price_raw must be greater than zero",
        ));
    }
    let rpc = rpc_client(settings);
    let prepared = prepare_local_oracle_price(settings, &rpc, admin.pubkey(), price)?;
    sign_prepared_transaction(&rpc, signing.payer(), admin, prepared)
}

fn prepare_local_oracle_price(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    admin: Pubkey,
    price: u64,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let program_id = settings.oracle_wrapper_program_id;
    let instruction = build_ix(
        program_id,
        accounts::UpdateTokenPrice {
            oracle_wrapper: oracle_wrapper::oracle_wrapper_pda(program_id, settings.vault_id),
            admin,
            price_feed: oracle_wrapper::price_feed_pda(program_id, settings.vault_id),
        },
        args::UpdateTokenPrice { price },
    );

    prepare_direct_transaction(
        rpc,
        settings.payer,
        "Set local oracle price",
        "Update the local-mode vToken price used by the next demo settlement.",
        instruction,
    )
}
