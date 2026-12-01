use anchor_lang::prelude::*;

#[account]
#[derive(InitSpace)]
pub struct OracleWrapperConfig {
    /// Bump for this account's PDA. Stored to avoid re-deriving it.
    pub bump: u8,
    pub price_feed: Pubkey,
    pub admin: Pubkey,
    pub oracle_mode: OracleType,
    pub oracle_wrapper_id: u64,
    /// Max age (seconds) a feed price may have before it's rejected as stale.
    /// Always positive — `configure` rejects zero
    pub staleness_threshold_seconds: u32,
    pub feed_id: [u8; 32],
    pub _reserved: [u8; 65],
}

impl OracleWrapperConfig {
    pub const SEED_PREFIX: &'static [u8] = b"oracle_wrapper";
    pub const PRICE_FEED_CACHE_PREFIX: &'static [u8] = b"price";
}

#[derive(Debug, AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace)]
#[borsh(use_discriminant = true)]
pub enum OracleType {
    Local = 0,
    ChainLink = 1,
    Pyth = 2,
    ChainLinkStreamCacheV3 = 3,
    ChainLinkStreamCacheV9 = 4,
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn check_oracle_wrapper_size() {
        assert_eq!(OracleWrapperConfig::INIT_SPACE, 175);
    }
}
