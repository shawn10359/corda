use anchor_lang::prelude::*;

/// Frozen state snapshot for batch deposit settlement.
/// Created once, used by all settlements in the batch, finalized at the end.
/// This ensures all deposits in a batch are priced at the same vToken price —
/// providing a clean audit trail per subscription cycle.
#[account]
#[derive(InitSpace)]
pub struct DepositSnapshot {
    pub bump: u8,
    pub vault: Pubkey,
    pub snapshot_id: u64,

    /// Frozen vToken price at seal time
    pub vtoken_price: u64,

    /// Aggregate batch values (accumulated during add phase)
    pub total_stablecoin: u64,
    pub settled_stablecoin: u64,
    pub proposal_count: u16,
    pub settled_count: u16,
    /// Members driven terminal via any path; discard requires it == proposal_count.
    pub resolved_count: u16,

    /// Totals from a successful `set_deposit_snapshot_totals` call. Zero
    /// until `priced=true`.
    pub total_vtokens_to_mint: u64,
    pub total_entry_fee: u64,

    /// Lifecycle: Open -> Sealed -> Priced -> (account closed by finalize)
    pub sealed: bool,
    /// `true` once `set_deposit_snapshot_totals` has bound the per-batch
    /// vToken allocation against the oracle. `settle_from_deposit_snapshot`
    /// requires this.
    pub priced: bool,
}

impl DepositSnapshot {
    pub const SEED_PREFIX: &'static [u8] = b"deposit_snapshot";
}
