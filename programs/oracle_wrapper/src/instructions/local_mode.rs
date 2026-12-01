//! Test/local-only oracle instructions. `initialize_local_mode` stands the
//! wrapper up in local price-storage mode and `update_token_price` sets an
//! arbitrary stored vToken price — powerful enough that they must never ship in
//! a production binary or IDL.
//!
//! Their `#[program]` entrypoints in `lib.rs` are gated with
//! `#[cfg(feature = "local-mode")]`, which excludes the instructions from the
//! production dispatch table and IDL. This module is not itself cfg-gated
//! because Anchor's `idl-build` references these account/arg types even when the
//! entrypoints are compiled out; without an entrypoint the handlers here are
//! unreachable.

use anchor_lang::prelude::*;

use crate::errors::OracleError;
use crate::state::{
    oracle_wrapper::{OracleType, OracleWrapperConfig},
    price_feed::PriceFeed,
};

// ----------------------------------------------------------------------------
// initialize_local_mode
// ----------------------------------------------------------------------------

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct OracleWrapperLocalParams {
    pub oracle_wrapper_id: u64,
    pub staleness_threshold_seconds: u32,
}

#[derive(Accounts)]
#[instruction(params: OracleWrapperLocalParams)]
pub struct InitializeTestMode<'info> {
    #[account(
        init,
        payer = payer,
        space = OracleWrapperConfig::DISCRIMINATOR.len() + OracleWrapperConfig::INIT_SPACE,
        seeds = [OracleWrapperConfig::SEED_PREFIX, &params.oracle_wrapper_id.to_le_bytes()],
        bump
    )]
    pub oracle_wrapper: Box<Account<'info, OracleWrapperConfig>>,

    /// Funds creation of the wrapper and its local price feed. Kept separate
    /// from `admin` so local tests can exercise the production account shape.
    #[account(mut)]
    pub payer: Signer<'info>,

    pub admin: Signer<'info>,

    #[account(
        init,
        payer = payer,
        space = PriceFeed::DISCRIMINATOR.len() + PriceFeed::INIT_SPACE,
        seeds = [OracleWrapperConfig::PRICE_FEED_CACHE_PREFIX, &params.oracle_wrapper_id.to_le_bytes()],
        bump,
    )]
    pub price_feed: Account<'info, PriceFeed>,

    pub system_program: Program<'info, System>,
}

/// Local storage mode needs a different intialization as the feed accounts need to be created
/// as local storage.
pub fn process_initialize_local_mode<'info>(
    ctx: Context<InitializeTestMode<'info>>,
    params: OracleWrapperLocalParams,
) -> Result<()> {
    let oracle_wrapper = &mut ctx.accounts.oracle_wrapper;
    oracle_wrapper.bump = ctx.bumps.oracle_wrapper;
    oracle_wrapper.price_feed = ctx.accounts.price_feed.key();
    oracle_wrapper.admin = *ctx.accounts.admin.key;
    oracle_wrapper.oracle_mode = OracleType::Local;
    oracle_wrapper.oracle_wrapper_id = params.oracle_wrapper_id;
    oracle_wrapper.staleness_threshold_seconds = params.staleness_threshold_seconds;
    require_gt!(
        oracle_wrapper.staleness_threshold_seconds,
        0,
        OracleError::StalenessThresholdCannotBeZero
    );

    ctx.accounts.price_feed.price = 1_000_000;
    ctx.accounts.price_feed.decimals = 6;
    ctx.accounts.price_feed.timestamp = Clock::get()?.unix_timestamp;

    Ok(())
}

// ----------------------------------------------------------------------------
// update_token_price
// ----------------------------------------------------------------------------

#[derive(Accounts)]
pub struct TokenPriceUpdate<'info> {
    #[account(
        constraint = &oracle_wrapper.admin == admin.key @ OracleError::Unauthorized,
        constraint = oracle_wrapper.oracle_mode == OracleType::Local @ OracleError::IllegalOperation,
    )]
    pub oracle_wrapper: Box<Account<'info, OracleWrapperConfig>>,

    #[account(mut)]
    pub admin: Signer<'info>,

    #[account(
        mut,
        seeds = [OracleWrapperConfig::PRICE_FEED_CACHE_PREFIX, &oracle_wrapper.oracle_wrapper_id.to_le_bytes()],
        bump,
        constraint = price_feed.key() == oracle_wrapper.price_feed,
    )]
    pub price_feed: Account<'info, PriceFeed>,
}

pub fn process_token_price_update(ctx: Context<TokenPriceUpdate>, price: u64) -> Result<()> {
    ctx.accounts.price_feed.price = price;
    ctx.accounts.price_feed.timestamp = Clock::get()?.unix_timestamp;
    Ok(())
}
