//! Oracle wrapper instances. A vault reads two, one per token, so each gets its
//! own instance id and admin key.
//!
//! There are three modes:
//! - Local mode stores an admin-set price, and its instructions
//!   exist only in a program built with the `local-mode` feature, hence the
//!   separate bindings.
//! - A pull cache instead holds signed Chainlink Data Streams
//!   reports pushed into it, so it starts empty and prices nothing until the first
//!   report for its feed lands.
//! - A pyth oracle reads its values from an onchain account fed and controlled
//!   by pyth
//!

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::solana_program::system_program;
use chainlink_streams::stream_cache_mode;
use program_clients::oracle_wrapper as oracle;
use program_clients::oracle_wrapper_local as oracle_local;
use solana_keypair::{Keypair, Signer};
use solana_rpc_client::rpc_client::RpcClient;

use crate::rpc::{build_ix, send};
use crate::{ProgramIds, Result, SetupError};
use solana_common::account_exists;
use solana_common::json::FeedId;

pub fn initialize_local_mode_ix(
    ids: &ProgramIds,
    oracle_id: u64,
    payer: Pubkey,
    admin: Pubkey,
    staleness_threshold_seconds: u32,
) -> Instruction {
    let pdas = ids.oracle_pdas(oracle_id);
    build_ix(
        ids.oracle_wrapper,
        oracle_local::client::accounts::InitializeLocalMode {
            oracle_wrapper: pdas.config,
            payer,
            admin,
            price_feed: pdas.feed,
            system_program: system_program::ID,
        },
        oracle_local::client::args::InitializeLocalMode {
            params: oracle_local::types::OracleWrapperLocalParams {
                oracle_wrapper_id: oracle_id,
                staleness_threshold_seconds,
            },
        },
    )
}

pub fn update_token_price_ix(
    ids: &ProgramIds,
    oracle_id: u64,
    admin: Pubkey,
    price: u64,
) -> Instruction {
    let pdas = ids.oracle_pdas(oracle_id);
    build_ix(
        ids.oracle_wrapper,
        oracle_local::client::accounts::UpdateTokenPrice {
            oracle_wrapper: pdas.config,
            admin,
            price_feed: pdas.feed,
        },
        oracle_local::client::args::UpdateTokenPrice { price },
    )
}

/// Initialize the instance unless it exists, then set its price. `admin` signs
/// both and is written as the instance's admin, so it is the only key that can
/// move the price afterwards.
///
/// The price is set on every call, including when the instance was already
/// there: an instance carrying a stale price fails the vault's tolerance check
/// just as an uninitialized one does.
pub fn ensure_local_mode_oracle(
    client: &RpcClient,
    ids: &ProgramIds,
    oracle_id: u64,
    admin: &Keypair,
    payer: &Keypair,
    staleness_threshold_seconds: u32,
    price: u64,
) -> Result<()> {
    let mut instructions = Vec::new();
    if !account_exists(client, ids.oracle_pdas(oracle_id).config)? {
        instructions.push(initialize_local_mode_ix(
            ids,
            oracle_id,
            payer.pubkey(),
            admin.pubkey(),
            staleness_threshold_seconds,
        ));
    }
    instructions.push(update_token_price_ix(ids, oracle_id, admin.pubkey(), price));
    send(client, &instructions, payer, &[admin])
}

pub fn initialize_pull_cache_ix(
    ids: &ProgramIds,
    oracle_id: u64,
    payer: Pubkey,
    admin: Pubkey,
    staleness_threshold_seconds: u32,
    feed_id: FeedId,
) -> Result<Instruction> {
    let pdas = ids.oracle_pdas(oracle_id);
    Ok(build_ix(
        ids.oracle_wrapper,
        oracle::client::accounts::InitializePullCache {
            oracle_wrapper: pdas.config,
            payer,
            admin,
            price_feed: pdas.feed,
            system_program: system_program::ID,
        },
        oracle::client::args::InitializePullCache {
            params: oracle::types::OracleWrapperParams {
                oracle_wrapper_id: oracle_id,
                staleness_threshold_seconds,
                oracle_type: stream_cache_mode(&feed_id).map_err(SetupError::Precondition)?,
                feed_id: Some(*feed_id),
            },
        },
    ))
}

/// Initialize a Chainlink Data Streams cache for `feed_id` unless the instance
/// exists. `admin` signs and is written as the instance's admin, so it is the
/// only key that can push reports into it afterwards.
///
/// Unlike local mode there is no price to set: the cache holds nothing until a
/// signed report for its feed is delivered, and the vault reads a stale price
/// until then.
pub fn ensure_pull_cache_oracle(
    client: &RpcClient,
    ids: &ProgramIds,
    oracle_id: u64,
    admin: &Keypair,
    payer: &Keypair,
    staleness_threshold_seconds: u32,
    feed_id: FeedId,
) -> Result<()> {
    if account_exists(client, ids.oracle_pdas(oracle_id).config)? {
        return Ok(());
    }
    let instruction = initialize_pull_cache_ix(
        ids,
        oracle_id,
        payer.pubkey(),
        admin.pubkey(),
        staleness_threshold_seconds,
        feed_id,
    )?;
    send(client, &[instruction], payer, &[admin])
}

pub fn initialize_pyth_oracle(
    ids: &ProgramIds,
    oracle_id: u64,
    payer: Pubkey,
    admin: Pubkey,
    staleness_threshold_seconds: u32,
    account: Pubkey,
    feed_id: FeedId,
) -> Result<Instruction> {
    let pdas = ids.oracle_pdas(oracle_id);
    Ok(build_ix(
        ids.oracle_wrapper,
        oracle::client::accounts::Initialize {
            oracle_wrapper: pdas.config,
            payer,
            admin,
            price_feed: account,
            system_program: system_program::ID,
        },
        oracle::client::args::Initialize {
            params: oracle::types::OracleWrapperParams {
                oracle_wrapper_id: oracle_id,
                staleness_threshold_seconds,
                oracle_type: oracle::types::OracleType::Pyth,
                feed_id: Some(*feed_id),
            },
        },
    ))
}

/// Initialize a pyth pull oracle. This will read a price from on on-chain account
/// to which a third party (pyth network) push prices in regular intervals.
/// The account to read from needs to be configured explicitly, and the wrapper verifies it
/// against `feed_id`.
// there is not sensible grouping for these arguments
#[allow(clippy::too_many_arguments)]
pub fn ensure_pyth_oracle(
    client: &RpcClient,
    ids: &ProgramIds,
    oracle_id: u64,
    admin: &Keypair,
    payer: &Keypair,
    staleness_threshold_seconds: u32,
    account: Pubkey,
    feed_id: FeedId,
) -> Result<()> {
    if account_exists(client, ids.oracle_pdas(oracle_id).config)? {
        return Ok(());
    }
    let instruction = initialize_pyth_oracle(
        ids,
        oracle_id,
        payer.pubkey(),
        admin.pubkey(),
        staleness_threshold_seconds,
        account,
        feed_id,
    )?;
    send(client, &[instruction], payer, &[admin])
}
