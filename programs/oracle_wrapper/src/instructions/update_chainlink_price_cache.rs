use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::solana_program::program::{get_return_data, invoke};
use borsh::{BorshDeserialize, BorshSerialize};
use chainlink_data_streams_report::report::{v3::ReportDataV3, v9::ReportDataV9};
use hex::ToHex;
use num_bigint::{BigInt, Sign};

use crate::errors::OracleError;
use crate::state::oracle_wrapper::{OracleType, OracleWrapperConfig};
use crate::state::price_feed::PriceFeed;

/// Program function name discriminators
pub mod chainlink_discriminator {
    pub const VERIFY: [u8; 8] = [133, 161, 141, 48, 120, 198, 88, 150];
}

/// Program ID of chainlinks verifier program - same on devnet and mainnet
const VERIFIER_PROGRAM_KEY: Pubkey = pubkey!("Gt9S41PtjR58CbG9JhJ3J6vxesqrNAswbWYbLNTMZA3c");

/// Chainlink pull reports use a big int with 18 decimals
const CHAINLINK_DECIMALS: u8 = 18;
const VAULT_DECIMALS: u8 = 6;

#[derive(BorshSerialize, BorshDeserialize)]
struct VerifyParams {
    signed_report: Vec<u8>,
}

/// Builds the CPI payload and invokes the verifier program deployed by chainlink
/// The returned Vec<u8> is the binary report ready for decoding into the matching
/// report type.
fn verify_and_extract<'info>(
    verifier_program: &UncheckedAccount<'info>,
    verifier_account: &UncheckedAccount<'info>,
    access_controller: &UncheckedAccount<'info>,
    payer: &Signer<'info>,
    config_account: &UncheckedAccount<'info>,
    signed_report: Vec<u8>,
) -> Result<Vec<u8>> {
    let account_metas = vec![
        AccountMeta::new_readonly(verifier_account.key(), false),
        AccountMeta::new_readonly(access_controller.key(), false),
        AccountMeta::new_readonly(payer.key(), true),
        AccountMeta::new_readonly(config_account.key(), false),
    ];

    // 8 bytes for discriminator
    // 4 bytes size of the length prefix for the signed_report vector
    let params_size = 4 + signed_report.len();
    let mut instruction_data = Vec::with_capacity(8 + params_size);
    instruction_data.extend_from_slice(&chainlink_discriminator::VERIFY);

    let params = VerifyParams { signed_report };
    let mut param_data = Vec::<u8>::with_capacity(params_size);
    params.serialize(&mut param_data)?;
    instruction_data.extend_from_slice(&param_data);

    let ix = Instruction {
        program_id: verifier_program.key(),
        accounts: account_metas,
        data: instruction_data,
    };

    invoke(
        &ix,
        &[
            verifier_account.to_account_info(),
            access_controller.to_account_info(),
            payer.to_account_info(),
            config_account.to_account_info(),
        ],
    )?;

    if let Some((actual_program_id, return_data)) = get_return_data() {
        require_eq!(
            actual_program_id,
            VERIFIER_PROGRAM_KEY,
            OracleError::VerifierProgramIdMismatch
        );
        return Ok(return_data);
    } else {
        return Err(error!(OracleError::ReportMissing));
    }
}

/// Check the feed invariants
/// - The feed id of the report matches the expected feed id (so we get prices for the right asset)
/// - The feed report is not expired yet
/// - The feed report isn't older than our staleness threshold
/// - The feed report isn't older than the currently cached price (prices not going backwards)
fn check_feed(
    ctx: &Context<UpdateChainlinkStreamCacheContext>,
    feed_id: &str,
    observation_time: u32,
    expiry: u32,
) -> Result<()> {
    let configured_feed_id = format!(
        "0x{}",
        ctx.accounts.wrapper_config.feed_id.encode_hex::<String>()
    );
    require_eq!(feed_id, configured_feed_id);

    // staleness checks
    let now = Clock::get()?.unix_timestamp;
    if i64::from(expiry) < now {
        return Err(error!(OracleError::ExpiredPrice));
    }
    let threshold = ctx.accounts.wrapper_config.staleness_threshold_seconds;
    if now - i64::from(observation_time) > i64::from(threshold) {
        return Err(error!(OracleError::StalePrice));
    }

    require!(
        ctx.accounts.price_feed.timestamp < i64::from(observation_time),
        OracleError::PriceRegression
    );

    Ok(())
}

pub fn process_update_chainlink_stream_cache<'info>(
    ctx: Context<'info, UpdateChainlinkStreamCacheContext<'info>>,
    signed_report: Vec<u8>,
) -> Result<()> {
    let raw_report = verify_and_extract(
        &ctx.accounts.verifier_program,
        &ctx.accounts.verifier_account,
        &ctx.accounts.access_controller,
        &ctx.accounts.payer,
        &ctx.accounts.config_account,
        signed_report,
    )?;

    if ctx.accounts.wrapper_config.oracle_mode == OracleType::ChainLinkStreamCacheV3 {
        let report =
            ReportDataV3::decode(&raw_report).map_err(|_| error!(OracleError::ReadError))?;

        check_feed(
            &ctx,
            &report.feed_id.to_hex_string(),
            report.observations_timestamp,
            report.expires_at,
        )?;

        ctx.accounts.price_feed.price =
            convert_price(&report.benchmark_price, CHAINLINK_DECIMALS, VAULT_DECIMALS)?;
        ctx.accounts.price_feed.decimals = VAULT_DECIMALS;
        ctx.accounts.price_feed.timestamp = report.observations_timestamp as i64;
        Ok(())
    } else {
        let report =
            ReportDataV9::decode(&raw_report).map_err(|_| error!(OracleError::ReadError))?;

        check_feed(
            &ctx,
            &report.feed_id.to_hex_string(),
            report.observations_timestamp,
            report.expires_at,
        )?;

        ctx.accounts.price_feed.price =
            convert_price(&report.nav_per_share, CHAINLINK_DECIMALS, VAULT_DECIMALS)?;
        ctx.accounts.price_feed.decimals = VAULT_DECIMALS;
        ctx.accounts.price_feed.timestamp = report.observations_timestamp as i64;
        Ok(())
    }
}

fn convert_price(source_price: &BigInt, source_decimals: u8, target_decimals: u8) -> Result<u64> {
    require_gte!(
        source_decimals,
        target_decimals,
        OracleError::InvalidDecimalsConfiguration
    );
    if source_price == &BigInt::ZERO {
        return Ok(0);
    }

    if let Some(price) =
        source_price.checked_div(&ten_to_the_x_as_bigint(source_decimals - target_decimals))
    {
        msg!("Benchmark price [{}], price [{}]", source_price, price);
        let (sign, price_digits) = price.to_u64_digits();
        if sign != Sign::Plus || price_digits.is_empty() {
            return Err(error!(OracleError::PriceUnderflow));
        }
        if price_digits.len() > 1 {
            return Err(error!(OracleError::PriceOverflow));
        }
        return Ok(price_digits[0]);
    }
    msg!(
        "Failed to calculate price from benchmark_price [{}]",
        source_price
    );
    return Err(error!(OracleError::PriceUnderflow));
}

fn ten_to_the_x_as_bigint(x: u8) -> BigInt {
    let mut digits = vec![0; usize::from(x + 1)];
    digits[0] = 1;
    BigInt::from_radix_be(Sign::Plus, &digits, 10).expect("Failed to create bigint")
}

#[derive(Accounts)]
pub struct UpdateChainlinkStreamCacheContext<'info> {
    // ------ chainlink accounts -------
    /// The Verifier Account stores the DON's public keys and other verification parameters.
    /// This account must match the PDA derived from the verifier program.
    /// CHECK: The account is validated by the verifier program.
    pub verifier_account: UncheckedAccount<'info>,
    /// The Access Controller Account
    /// CHECK: The account structure is validated by the verifier program.
    pub access_controller: UncheckedAccount<'info>,
    /// The Config Account is a PDA derived from a signed report
    /// CHECK: The account is validated by the verifier program.
    pub config_account: UncheckedAccount<'info>,
    /// The Verifier Program ID specifies the target Chainlink Data Streams Verifier Program.
    /// CHECK: The program ID is validated by the verifier program.
    /// We need to make sure though that we will call the expected program
    #[account(
        constraint = verifier_program.key == &VERIFIER_PROGRAM_KEY @ OracleError::VerifierProgramIdMismatch
    )]
    pub verifier_program: UncheckedAccount<'info>,

    // -------- oracle wrapper accounts
    #[account(
        constraint = wrapper_config.oracle_mode == OracleType::ChainLinkStreamCacheV3 || wrapper_config.oracle_mode == OracleType::ChainLinkStreamCacheV9 @ OracleError::IllegalOperation
    )]
    pub wrapper_config: Box<Account<'info, OracleWrapperConfig>>,

    #[account(
        mut,
        constraint = price_feed.key() == wrapper_config.price_feed @ OracleError::FeedAccountMismatch
    )]
    /// Account to write price to
    pub price_feed: Account<'info, PriceFeed>,

    /// The account that signs the transaction.
    pub payer: Signer<'info>,
}

#[cfg(test)]
mod test {
    use std::assert_eq;

    use super::*;

    #[test]
    fn check_bigint_creation() {
        let big = ten_to_the_x_as_bigint(12);
        let (_, numbers) = big.to_u64_digits();
        assert_eq!(1, numbers.len());
        assert_eq!(1_000_000_000_000, numbers[0]);

        let big1 = ten_to_the_x_as_bigint(0);
        let (_, number1) = big1.to_u64_digits();
        assert_eq!(1, number1.len());
        assert_eq!(1, number1[0]);
    }

    #[test]
    fn test_price_conversion() {
        let valid_price = BigInt::new(Sign::Plus, vec![0, 100000]);
        assert_eq!(convert_price(&valid_price, 18, 6).unwrap(), 429);

        let too_small = BigInt::new(Sign::Plus, vec![5000]);
        assert!(convert_price(&too_small, 18, 6).is_err());

        let negative = BigInt::new(Sign::Minus, vec![0, 100000]);
        assert!(convert_price(&negative, 18, 6).is_err());

        assert_eq!(convert_price(&BigInt::ZERO, 18, 6).unwrap(), 0);
    }
}
