use anchor_lang::prelude::*;

/// Payload for InvestmentSettled event. Built from InvestmentSettlement.
pub struct InvestmentSettledPayload {
    pub vault: Pubkey,
    pub investor: Pubkey,
    pub proposal_id: u64,
    pub stablecoin_amount: u64,
    pub vtokens_minted: u64,
    pub vtoken_price: u64,
    pub fee_profit: u64,
    pub timestamp: i64,
}

/// Payload for RedemptionSettled event. Built from RedemptionSettlement.
pub struct RedemptionSettledPayload {
    pub vault: Pubkey,
    pub investor: Pubkey,
    pub proposal_id: u64,
    pub vtokens_burned: u64,
    pub stablecoin_paid: u64,
    pub vtoken_price: u64,
    pub exit_fee: u64,
    pub timestamp: i64,
}

/// Payload for `BatchSnapshotSealed`. Emitted at seal time, before totals are
/// bound — only the seal-time facts (the locked-in vtoken set + proposal count).
pub struct BatchSnapshotSealedPayload {
    pub vault: Pubkey,
    pub snapshot_id: u64,
    pub total_vtokens: u64,
    pub proposal_count: u64,
    pub timestamp: i64,
}

/// Payload for `BatchDepositSnapshotSealed`. Emitted at seal time, before
/// totals are bound — only the seal-time facts (the locked-in stablecoin + proposal
/// count).
pub struct BatchDepositSealedPayload {
    pub vault: Pubkey,
    pub snapshot_id: u64,
    pub total_stablecoin: u64,
    pub proposal_count: u64,
    pub timestamp: i64,
}

/// Payload for `BatchSnapshotPriced` (redemption). Emitted from
/// `set_redemption_snapshot_totals` once the caller-supplied total gross stablecoin
/// has cleared the oracle-tolerance check.
pub struct BatchSnapshotPricedPayload {
    pub vault: Pubkey,
    pub snapshot_id: u64,
    pub vtoken_price: u64,
    pub total_gross_stablecoin: u64,
    pub total_stablecoin_payout: u64,
    pub total_exit_fee: u64,
    pub timestamp: i64,
}

/// Payload for `BatchDepositSnapshotPriced`. Emitted from
/// `set_deposit_snapshot_totals` once the caller-supplied total vToken
/// allocation has cleared the oracle-tolerance check.
pub struct BatchDepositSnapshotPricedPayload {
    pub vault: Pubkey,
    pub snapshot_id: u64,
    pub vtoken_price: u64,
    pub total_vtokens_to_mint: u64,
    pub total_entry_fee: u64,
    pub timestamp: i64,
}
