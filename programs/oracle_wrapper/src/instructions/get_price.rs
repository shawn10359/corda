use anchor_lang::prelude::*;
use chainlink_solana::v2::read_feed_v2;
use pyth_min::{error::GetPriceError, price_update::PriceUpdateV2};

use crate::{
    errors::OracleError::{self, PriceOverflow, PriceUnderflow},
    state::{
        oracle_wrapper::{OracleType, OracleWrapperConfig},
        price_feed::PriceFeed,
    },
};

const EXPECTED_DECIMALS: u8 = 6;

#[derive(Accounts)]
pub struct GetPrice<'info> {
    pub wrapper_config: Box<Account<'info, OracleWrapperConfig>>,

    #[account(
        constraint = price_feed.key == &wrapper_config.price_feed @ OracleError::FeedAccountMismatch
    )]
    /// CHECK account to read stablecoin feed from
    pub price_feed: UncheckedAccount<'info>,
}

/// Gets the price of the configured asset
/// The assumption is that the price is quoted in USD per unit of the asset,
/// with the vault PRICE_PRECISION of 6 decimals (i.e. 1_000_000 represents $1)
pub fn get_price<'info>(ctx: Context<GetPrice<'info>>) -> Result<u64> {
    match ctx.accounts.wrapper_config.oracle_mode {
        OracleType::Local => get_price_local(ctx),
        OracleType::ChainLink => get_price_chainlink(ctx),
        OracleType::Pyth => get_price_pyth(ctx),
        OracleType::ChainLinkStreamCacheV3 => get_price_local(ctx),
        OracleType::ChainLinkStreamCacheV9 => get_price_local(ctx),
    }
}

fn get_price_local<'info>(ctx: Context<GetPrice<'info>>) -> Result<u64> {
    let feed = &ctx.accounts.price_feed;
    let price_feed = PriceFeed::try_deserialize(&mut &feed.try_borrow_mut_data()?[..])?;
    let threshold = ctx.accounts.wrapper_config.staleness_threshold_seconds;
    if Clock::get()?.unix_timestamp - price_feed.timestamp > threshold as i64 {
        return Err(error!(OracleError::StalePrice));
    }
    return Ok(price_feed.price);
}

fn get_price_chainlink<'info>(ctx: Context<GetPrice<'info>>) -> Result<u64> {
    let feed = &ctx.accounts.price_feed;
    let result = read_feed_v2(feed.try_borrow_data()?, feed.owner.to_bytes())
        .map_err(|_| OracleError::ReadError)?;

    let round = result.latest_round_data().ok_or(OracleError::ReadError)?;

    let threshold = ctx.accounts.wrapper_config.staleness_threshold_seconds;
    if threshold > 0
        && Clock::get()?.unix_timestamp - i64::from(round.timestamp) > i64::from(threshold)
    {
        return Err(OracleError::StalePrice.into());
    }

    let price = u64::try_from(round.answer).map_err(|_| OracleError::PriceOverflow)?;
    handle_decimals(price, result.decimals())
}

fn get_price_pyth<'info>(ctx: Context<GetPrice<'info>>) -> Result<u64> {
    let data = &ctx.accounts.price_feed.try_borrow_data()?[..][8..];
    let price_v2 = PriceUpdateV2::get_price_update_v2_from_bytes(data);

    let threshold = ctx.accounts.wrapper_config.staleness_threshold_seconds;
    let price_object = price_v2
        .get_price_no_older_than(
            Clock::get()?.unix_timestamp,
            threshold as u64,                           // in seconds
            Some(&ctx.accounts.wrapper_config.feed_id), // feed id for validation
        )
        .map_err(|err| match err {
            GetPriceError::PriceTooOld => OracleError::StalePrice,
            GetPriceError::FeedIdMustBe32Bytes => OracleError::PythFeedIdMustBe32Bytes,
            GetPriceError::FeedIdNonHexCharacter => OracleError::FeedIdNonHexCharacter,
            GetPriceError::InsufficientVerificationLevel => {
                OracleError::InsufficientVerificationLevel
            }
            GetPriceError::MismatchedFeedId => OracleError::MismatchedFeedId,
        })?;

    let price = u64::try_from(price_object.price).map_err(|_| OracleError::PriceOverflow)?;
    let decimals = u8::try_from(-price_object.exponent).map_err(|_| OracleError::PriceOverflow)?;

    handle_decimals(price, decimals)
}

/// Oracles publish prices with a number of decimals that is published as part of the price feed.
/// The vault always expects 6 decimals for all prices, so might need to adjust the price
fn handle_decimals(price: u64, decimals: u8) -> Result<u64> {
    let shift = EXPECTED_DECIMALS as i32 - decimals as i32;
    match shift {
        0 => Ok(price),
        n if n < 0 => {
            let factor = 10_u64.checked_pow((-n) as u32).ok_or(PriceOverflow)?;
            let shifted_price = price.checked_div(factor).ok_or(PriceOverflow)?;
            if shifted_price == 0 && price > 0 {
                Err(PriceUnderflow.into())
            } else {
                Ok(shifted_price)
            }
        }
        _ => price
            .checked_mul(10_u64.pow(shift as u32))
            .ok_or(PriceOverflow.into()),
    }
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn check_decimal_handling() {
        //reformat prices to have 6 decimals
        assert_eq!(handle_decimals(1, 0).unwrap(), 1_000_000);
        assert_eq!(handle_decimals(100_000_000, 8).unwrap(), 1_000_000);

        // error cases
        // price underflow when calculating shift factor
        assert_eq!(handle_decimals(10, 12).unwrap_err(), PriceUnderflow.into());

        // integer overflow when calcualting shift factor
        assert_eq!(handle_decimals(10, 32).unwrap_err(), PriceOverflow.into());

        // integer overflow when shifting price
        assert_eq!(
            handle_decimals(1_000_000_000_000_000_000, 2).unwrap_err(),
            PriceOverflow.into()
        )
    }
}
