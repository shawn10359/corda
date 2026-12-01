use crate::{
    errors::OracleError,
    state::{
        oracle_wrapper::{OracleType, OracleWrapperConfig},
        price_feed::PriceFeed,
    },
};
use anchor_lang::prelude::*;

// ----------------------------------------------------------------------------
// Common parameters for initializing the oracle wrapper
// ----------------------------------------------------------------------------

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct OracleWrapperParams {
    pub oracle_wrapper_id: u64,
    pub staleness_threshold_seconds: u32,
    pub oracle_type: OracleType,
    pub feed_id: Option<[u8; 32]>,
}

// ----------------------------------------------------------------------------
// Initialize wrapping an on-chain push oracle
// ----------------------------------------------------------------------------

#[derive(Accounts)]
#[instruction(params: OracleWrapperParams)]
pub struct InitializePushMode<'info> {
    #[account(
        init,
        payer = payer,
        space = OracleWrapperConfig::DISCRIMINATOR.len() + OracleWrapperConfig::INIT_SPACE,
        seeds = [OracleWrapperConfig::SEED_PREFIX, &params.oracle_wrapper_id.to_le_bytes()],
        bump
    )]
    pub oracle_wrapper: Box<Account<'info, OracleWrapperConfig>>,

    /// Funds creation of the oracle wrapper. Kept separate from `admin` so
    /// the authority key does not need to hold SOL.
    #[account(mut)]
    pub payer: Signer<'info>,

    pub admin: Signer<'info>,

    /// CHECK: push feed account
    pub price_feed: UncheckedAccount<'info>,

    pub system_program: Program<'info, System>,
}

pub fn process_initialize_pushmode<'info>(
    ctx: Context<InitializePushMode<'info>>,
    params: OracleWrapperParams,
) -> Result<()> {
    let oracle_wrapper = &mut ctx.accounts.oracle_wrapper;
    oracle_wrapper.bump = ctx.bumps.oracle_wrapper;
    oracle_wrapper.price_feed = *ctx.accounts.price_feed.key;
    oracle_wrapper.admin = *ctx.accounts.admin.key;
    if ![OracleType::ChainLink, OracleType::Pyth].contains(&params.oracle_type) {
        return Err(OracleError::UnsupportedOracleType.into());
    }
    oracle_wrapper.oracle_mode = params.oracle_type;
    if oracle_wrapper.oracle_mode == OracleType::Pyth {
        if let Some(feed_id) = params.feed_id {
            oracle_wrapper.feed_id = feed_id;
        } else {
            return Err(OracleError::FeedIdRequired.into());
        }
    }
    oracle_wrapper.oracle_wrapper_id = params.oracle_wrapper_id;
    require_gt!(
        params.staleness_threshold_seconds,
        0,
        OracleError::StalenessThresholdCannotBeZero
    );
    oracle_wrapper.staleness_threshold_seconds = params.staleness_threshold_seconds;

    Ok(())
}

// ----------------------------------------------------------------------------
// Initialize wrapping a pull oracle cache
// ----------------------------------------------------------------------------

#[derive(Accounts)]
#[instruction(params: OracleWrapperParams)]
pub struct InitializePullCacheModeContext<'info> {
    #[account(
        init,
        payer = payer,
        space = OracleWrapperConfig::DISCRIMINATOR.len() + OracleWrapperConfig::INIT_SPACE,
        seeds = [OracleWrapperConfig::SEED_PREFIX, &params.oracle_wrapper_id.to_le_bytes()],
        bump
    )]
    pub oracle_wrapper: Box<Account<'info, OracleWrapperConfig>>,

    /// Funds creation of the wrapper and its price-feed cache. Kept separate
    /// from `admin` so the authority key does not need to hold SOL.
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

pub fn process_initialize_pull_cache_mode<'info>(
    ctx: Context<InitializePullCacheModeContext<'info>>,
    params: OracleWrapperParams,
) -> Result<()> {
    if params.oracle_type != OracleType::ChainLinkStreamCacheV3
        && params.oracle_type != OracleType::ChainLinkStreamCacheV9
    {
        return Err(error!(OracleError::UnsupportedOracleType));
    }

    let oracle_wrapper = &mut ctx.accounts.oracle_wrapper;
    oracle_wrapper.admin = ctx.accounts.admin.key();
    oracle_wrapper.oracle_wrapper_id = params.oracle_wrapper_id;
    oracle_wrapper.bump = ctx.bumps.oracle_wrapper;
    oracle_wrapper.price_feed = ctx.accounts.price_feed.key();
    oracle_wrapper.oracle_mode = params.oracle_type;
    require_gt!(
        params.staleness_threshold_seconds,
        0,
        OracleError::StalenessThresholdCannotBeZero
    );
    oracle_wrapper.staleness_threshold_seconds = params.staleness_threshold_seconds;
    oracle_wrapper.feed_id = params.feed_id.ok_or(OracleError::FeedIdRequired)?;
    Ok(())
}

// Local price-storage mode (`initialize_local_mode`, `update_token_price`) lives
// in the `local_mode` module, gated behind the `local-mode` feature.
