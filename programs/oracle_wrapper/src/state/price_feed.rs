use anchor_lang::prelude::*;

#[account]
#[derive(InitSpace)]
pub struct PriceFeed {
    pub price: u64,
    pub decimals: u8,
    pub timestamp: i64,
}
