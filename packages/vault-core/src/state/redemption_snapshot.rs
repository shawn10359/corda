use anchor_lang::prelude::*;

/// Frozen state snapshot for batch redemption settlement.
/// Created once, used by all settlements in the batch, finalized at the end.
/// This ensures all redemptions in a batch see the same price and exit fee
/// allocation — guaranteeing equal payouts for equal vToken amounts.
#[account]
#[derive(InitSpace)]
pub struct RedemptionSnapshot {
    pub bump: u8,
    pub vault: Pubkey,
    pub snapshot_id: u64,

    /// Frozen price from the snapshot moment
    pub vtoken_price: u64,

    /// Aggregate batch values (computed at seal time)
    pub total_vtokens: u64,
    pub settled_vtokens: u64,
    pub proposal_count: u16,
    pub settled_count: u16,
    /// Members driven terminal via any path; discard requires it == proposal_count.
    pub resolved_count: u16,

    /// Totals from a successful `set_redemption_snapshot_totals` call. Zero
    /// until `priced=true`.
    pub total_gross: u64,
    pub total_exit_fee: u64,
    pub total_stablecoin_payout: u64,

    /// Lifecycle: Open -> Sealed -> Priced -> (account closed by finalize)
    pub sealed: bool,
    /// `true` once `set_redemption_snapshot_totals` has bound the per-batch
    /// stablecoin payout against the oracle. `settle_from_snapshot` requires this.
    pub priced: bool,
}

impl RedemptionSnapshot {
    pub const SEED_PREFIX: &'static [u8] = b"redemption_snapshot";
}
