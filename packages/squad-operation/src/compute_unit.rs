use solana_message::v1::TransactionConfig;

/// Used when no limit is given. v1 transactions read a missing limit as 0 rather than the legacy
/// default.
const DEFAULT_COMPUTE_UNIT_LIMIT: u32 = 1_400_000;
/// Set to the maximum possible value (legacy transactions' default).
const LOADED_ACCOUNTS_DATA_SIZE_LIMIT: u32 = 64 * 1024 * 1024;
const MICRO_LAMPORTS_PER_LAMPORT: u128 = 1_000_000;

pub fn transaction_config(
    compute_unit_price: Option<u64>,
    compute_unit_limit: Option<u32>,
) -> TransactionConfig {
    let limit = compute_unit_limit.unwrap_or(DEFAULT_COMPUTE_UNIT_LIMIT);
    TransactionConfig {
        priority_fee: compute_unit_price.map(|price| priority_fee(price, limit)),
        compute_unit_limit: Some(limit),
        loaded_accounts_data_size_limit: Some(LOADED_ACCOUNTS_DATA_SIZE_LIMIT),
        heap_size: None,
    }
}

fn priority_fee(compute_unit_price: u64, compute_unit_limit: u32) -> u64 {
    let micro_lamports = u128::from(compute_unit_price) * u128::from(compute_unit_limit);
    u64::try_from(micro_lamports.div_ceil(MICRO_LAMPORTS_PER_LAMPORT)).unwrap_or(u64::MAX)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_missing_limit_gets_the_default_rather_than_zero() {
        let config = transaction_config(None, None);
        assert_eq!(config.compute_unit_limit, Some(DEFAULT_COMPUTE_UNIT_LIMIT));
        assert_eq!(
            config.loaded_accounts_data_size_limit,
            Some(LOADED_ACCOUNTS_DATA_SIZE_LIMIT)
        );
        assert_eq!(config.priority_fee, None);
    }

    #[test]
    fn the_price_per_unit_is_multiplied_out_by_the_limit_and_rounded_up() {
        assert_eq!(
            transaction_config(Some(1_000), Some(200_000)).priority_fee,
            Some(200)
        );
        assert_eq!(transaction_config(Some(1), Some(1)).priority_fee, Some(1));
    }
}
