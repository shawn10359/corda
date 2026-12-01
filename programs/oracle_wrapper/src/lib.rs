use anchor_lang::prelude::*;

pub mod errors;
pub mod instructions;
pub mod state;

declare_id!("HExrWEj2rBHut6KJjsRSmP1WxWA1BtVRmSf3FmPcJcob");

use instructions::get_price::*;
use instructions::initialize::*;
// Not gated on `local-mode`, unlike the instructions it brings into scope:
// `#[program]` expands before cfg stripping, so its generated code still names
// `OracleWrapperLocalParams` in a build without the feature.
#[allow(unused_imports)]
use instructions::local_mode::*;
use instructions::update_chainlink_price_cache::*;

#[program]
pub mod oracle_wrapper {

    use super::*;

    pub fn initialize(ctx: Context<InitializePushMode>, params: OracleWrapperParams) -> Result<()> {
        process_initialize_pushmode(ctx, params)
    }

    pub fn initialize_pull_cache(
        ctx: Context<InitializePullCacheModeContext>,
        params: OracleWrapperParams,
    ) -> Result<()> {
        process_initialize_pull_cache_mode(ctx, params)
    }

    /// Test/local-only: initialize the wrapper in local price-storage mode.
    /// Gated behind the `local-mode` feature so it is excluded from production
    /// builds — otherwise an initializer could stand the oracle up in local
    /// mode and set an arbitrary vToken price.
    #[cfg(feature = "local-mode")]
    pub fn initialize_local_mode(
        ctx: Context<InitializeTestMode>,
        params: OracleWrapperLocalParams,
    ) -> Result<()> {
        process_initialize_local_mode(ctx, params)
    }

    pub fn fetch_price(ctx: Context<GetPrice>) -> Result<u64> {
        get_price(ctx)
    }

    /// Test/local-only: set the stored vToken price in local mode. Gated behind
    /// the `local-mode` feature so it is excluded from production builds.
    #[cfg(feature = "local-mode")]
    pub fn update_token_price(ctx: Context<TokenPriceUpdate>, price: u64) -> Result<()> {
        process_token_price_update(ctx, price)
    }

    pub fn update_chainlink_stream_cache<'info>(
        ctx: Context<'info, UpdateChainlinkStreamCacheContext<'info>>,
        signed_report: Vec<u8>,
    ) -> Result<()> {
        process_update_chainlink_stream_cache(ctx, signed_report)
    }
}
