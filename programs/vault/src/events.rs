use anchor_lang::prelude::*;
use vault_core::events::{
    BatchDepositSealedPayload, BatchDepositSnapshotPricedPayload, BatchSnapshotPricedPayload,
    BatchSnapshotSealedPayload, InvestmentSettledPayload, RedemptionSettledPayload,
};

// =============================================================================
// Deposit / Investment events
// =============================================================================

/// Emitted when an investor deposits stablecoin and a pending investment is created.
#[event]
pub struct DepositCreated {
    pub vault: Pubkey,
    pub investor: Pubkey,
    pub proposal_id: u64,
    pub stablecoin_amount: u64,
    pub timestamp: i64,
}

/// Emitted when pending stablecoin is transferred to the pinned offramp destination.
#[event]
pub struct StablecoinOfframped {
    pub vault: Pubkey,
    pub proposal_id: u64,
    pub stablecoin_amount: u64,
    pub timestamp: i64,
}

/// Emitted when an investment proposal is rejected and stablecoin is refunded.
#[event]
pub struct InvestmentRejected {
    pub vault: Pubkey,
    pub investor: Pubkey,
    pub proposal_id: u64,
    pub stablecoin_refunded: u64,
    pub timestamp: i64,
}

/// Emitted when an investment is settled and vTokens are minted to the investor.
#[event]
pub struct InvestmentSettled {
    pub vault: Pubkey,
    pub investor: Pubkey,
    pub proposal_id: u64,
    pub stablecoin_amount: u64,
    pub vtokens_minted: u64,
    pub vtoken_price: u64,
    pub fee_profit: u64,
    pub timestamp: i64,
}

/// Emitted when a deposit proposal is directly crossed with a redemption
/// proposal.
/// Gross offset vTokens are burned from redemption escrow,
/// net vTokens are minted to the depositor, and stablecoin are paid from the vault.
///
/// `stablecoin_paid` is the net amount received by the redeemer. `entry_fee` and
/// `exit_fee` are the offset-portion fees paid to the fee recipient.
/// `deposit_settled` and `redemption_settled` flag whether each side
/// transitioned `Pending → Settled` in this match (i.e. the match consumed
/// the remaining capacity on that side). False means the side still has
/// remainder to handle via the normal offramp/settle paths.
#[event]
pub struct DepositRedemptionOffset {
    pub vault: Pubkey,
    pub depositor: Pubkey,
    pub redeemer: Pubkey,
    pub deposit_proposal_id: u64,
    pub redemption_proposal_id: u64,
    pub stablecoin_amount: u64,
    pub vtoken_amount: u64,
    pub vtokens_burned: u64,
    pub vtokens_minted: u64,
    pub stablecoin_paid: u64,
    pub entry_fee: u64,
    pub exit_fee: u64,
    pub vtoken_price: u64,
    pub deposit_settled: bool,
    pub redemption_settled: bool,
    pub timestamp: i64,
}

// =============================================================================
// Redemption events
// =============================================================================

/// Emitted when an investor creates a redemption proposal and vTokens are locked.
#[event]
pub struct RedemptionCreated {
    pub vault: Pubkey,
    pub investor: Pubkey,
    pub proposal_id: u64,
    pub vtoken_amount: u64,
    pub expected_stablecoin_amount: u64,
    pub timestamp: i64,
}

/// Emitted when a redemption proposal is cancelled and locked vTokens are
/// refunded to the investor.
#[event]
pub struct RedemptionCancelled {
    pub vault: Pubkey,
    pub investor: Pubkey,
    pub proposal_id: u64,
    pub vtokens_refunded: u64,
    pub timestamp: i64,
}

/// Emitted when a single redemption proposal is settled.
#[event]
pub struct RedemptionSettled {
    pub vault: Pubkey,
    pub investor: Pubkey,
    pub proposal_id: u64,
    pub vtokens_burned: u64,
    pub stablecoin_paid: u64,
    pub vtoken_price: u64,
    pub exit_fee: u64,
    pub timestamp: i64,
}

// =============================================================================
// Batch redemption events
// =============================================================================

/// Emitted when a redemption batch snapshot PDA is created (still empty,
/// pre-add). Lets the indexer track snapshot lifecycle from inception.
#[event]
pub struct RedemptionSnapshotCreated {
    pub vault: Pubkey,
    pub snapshot_id: u64,
    pub timestamp: i64,
}

/// Emitted once per redemption proposal added to a snapshot in
/// `add_to_redemption_snapshot`. One emit per proposal, even when many are
/// added in a single tx — gives the indexer a direct proposal→snapshot edge.
#[event]
pub struct ProposalAddedToRedemptionSnapshot {
    pub vault: Pubkey,
    pub snapshot_id: u64,
    pub proposal_id: u64,
    pub vtoken_amount: u64,
    pub timestamp: i64,
}

/// Emitted when a redemption batch snapshot is sealed (adds closed, totals
/// not yet bound). Pairs with `BatchSnapshotPriced` once totals are set.
#[event]
pub struct BatchSnapshotSealed {
    pub vault: Pubkey,
    pub snapshot_id: u64,
    pub total_vtokens: u64,
    pub proposal_count: u64,
    pub timestamp: i64,
}

/// Emitted when a redemption batch snapshot's totals are bound against the
/// oracle via `set_redemption_snapshot_totals`. The frozen vtoken price and
/// per-batch stablecoin totals are now final and settlements can proceed.
#[event]
pub struct BatchSnapshotPriced {
    pub vault: Pubkey,
    pub snapshot_id: u64,
    pub vtoken_price: u64,
    pub total_gross_stablecoin: u64,
    pub total_stablecoin_payout: u64,
    pub total_exit_fee: u64,
    pub timestamp: i64,
}

/// Emitted when all proposals in a batch have been settled.
#[event]
pub struct BatchRedemptionFinalized {
    pub vault: Pubkey,
    pub snapshot_id: u64,
    pub total_vtokens: u64,
    pub settled_count: u64,
    pub timestamp: i64,
}

/// Emitted when a redemption batch snapshot is closed as an audit-only record
/// by `discard_redemption_snapshot`. Vault counters are untouched, so the
/// batch's value moved through the per-proposal settlement path instead.
#[event]
pub struct RedemptionSnapshotDiscarded {
    pub vault: Pubkey,
    pub snapshot_id: u64,
    pub total_vtokens: u64,
    pub proposal_count: u64,
    pub resolved_count: u64,
    pub timestamp: i64,
}

// =============================================================================
// Batch deposit events
// =============================================================================

/// Emitted when a deposit batch snapshot PDA is created (still empty,
/// pre-add). Lets the indexer track snapshot lifecycle from inception.
#[event]
pub struct DepositSnapshotCreated {
    pub vault: Pubkey,
    pub snapshot_id: u64,
    pub timestamp: i64,
}

/// Emitted once per deposit proposal added to a snapshot in
/// `add_to_deposit_snapshot`. One emit per proposal, even when many are added
/// in a single tx — gives the indexer a direct proposal→snapshot edge.
#[event]
pub struct ProposalAddedToDepositSnapshot {
    pub vault: Pubkey,
    pub snapshot_id: u64,
    pub proposal_id: u64,
    pub stablecoin_amount: u64,
    pub timestamp: i64,
}

/// Emitted when a deposit batch snapshot is sealed (adds closed, totals not
/// yet bound). Pairs with `BatchDepositSnapshotPriced` once totals are set.
#[event]
pub struct BatchDepositSnapshotSealed {
    pub vault: Pubkey,
    pub snapshot_id: u64,
    pub total_stablecoin: u64,
    pub proposal_count: u64,
    pub timestamp: i64,
}

/// Emitted when a deposit batch snapshot's totals are bound against the
/// oracle via `set_deposit_snapshot_totals`. The frozen vtoken price and
/// per-batch vToken / fee totals are now final and settlements can proceed.
#[event]
pub struct BatchDepositSnapshotPriced {
    pub vault: Pubkey,
    pub snapshot_id: u64,
    pub vtoken_price: u64,
    pub total_vtokens_to_mint: u64,
    pub total_entry_fee: u64,
    pub timestamp: i64,
}

/// Emitted when all proposals in a batch deposit have been settled.
#[event]
pub struct BatchDepositFinalized {
    pub vault: Pubkey,
    pub snapshot_id: u64,
    pub total_stablecoin: u64,
    pub settled_count: u64,
    pub timestamp: i64,
}

/// Emitted when a deposit batch snapshot is closed as an audit-only record by
/// `discard_deposit_snapshot`. Vault counters are untouched, so the batch's
/// value moved through the per-proposal settlement path instead.
#[event]
pub struct DepositSnapshotDiscarded {
    pub vault: Pubkey,
    pub snapshot_id: u64,
    pub total_stablecoin: u64,
    pub proposal_count: u64,
    pub resolved_count: u64,
    pub timestamp: i64,
}

// =============================================================================
// Operational events
// =============================================================================

/// Emitted when an owner is whitelisted for this vault's vToken.
#[event]
pub struct VtokenWhitelistAdded {
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub timestamp: i64,
}

/// Emitted when an owner is removed from this vault's vToken whitelist.
#[event]
pub struct VtokenWhitelistRemoved {
    pub vault: Pubkey,
    pub owner: Pubkey,
    pub timestamp: i64,
}

/// Emitted when deposits or redemptions are paused.
#[event]
pub struct VaultPaused {
    pub vault: Pubkey,
    pub deposits: bool,
    pub redemptions: bool,
    pub timestamp: i64,
}

/// Emitted when deposits or redemptions are resumed.
#[event]
pub struct VaultResumed {
    pub vault: Pubkey,
    pub deposits: bool,
    pub redemptions: bool,
    pub timestamp: i64,
}

/// Emitted when the vault-wide emergency stop is engaged.
#[event]
pub struct EmergencyStopEngaged {
    pub vault: Pubkey,
    pub engaged_by: Pubkey,
    pub timestamp: i64,
}

/// Emitted when the vault-wide emergency stop is lifted.
#[event]
pub struct EmergencyStopLifted {
    pub vault: Pubkey,
    pub lifted_by: Pubkey,
    pub timestamp: i64,
}

// =============================================================================
// From<Payload> impls for settlement-derived events
// =============================================================================

impl From<InvestmentSettledPayload> for InvestmentSettled {
    fn from(p: InvestmentSettledPayload) -> Self {
        Self {
            vault: p.vault,
            investor: p.investor,
            proposal_id: p.proposal_id,
            stablecoin_amount: p.stablecoin_amount,
            vtokens_minted: p.vtokens_minted,
            vtoken_price: p.vtoken_price,
            fee_profit: p.fee_profit,
            timestamp: p.timestamp,
        }
    }
}

impl From<RedemptionSettledPayload> for RedemptionSettled {
    fn from(p: RedemptionSettledPayload) -> Self {
        Self {
            vault: p.vault,
            investor: p.investor,
            proposal_id: p.proposal_id,
            vtokens_burned: p.vtokens_burned,
            stablecoin_paid: p.stablecoin_paid,
            vtoken_price: p.vtoken_price,
            exit_fee: p.exit_fee,
            timestamp: p.timestamp,
        }
    }
}

impl From<BatchSnapshotSealedPayload> for BatchSnapshotSealed {
    fn from(p: BatchSnapshotSealedPayload) -> Self {
        Self {
            vault: p.vault,
            snapshot_id: p.snapshot_id,
            total_vtokens: p.total_vtokens,
            proposal_count: p.proposal_count,
            timestamp: p.timestamp,
        }
    }
}

impl From<BatchDepositSealedPayload> for BatchDepositSnapshotSealed {
    fn from(p: BatchDepositSealedPayload) -> Self {
        Self {
            vault: p.vault,
            snapshot_id: p.snapshot_id,
            total_stablecoin: p.total_stablecoin,
            proposal_count: p.proposal_count,
            timestamp: p.timestamp,
        }
    }
}

impl From<BatchSnapshotPricedPayload> for BatchSnapshotPriced {
    fn from(p: BatchSnapshotPricedPayload) -> Self {
        Self {
            vault: p.vault,
            snapshot_id: p.snapshot_id,
            vtoken_price: p.vtoken_price,
            total_gross_stablecoin: p.total_gross_stablecoin,
            total_stablecoin_payout: p.total_stablecoin_payout,
            total_exit_fee: p.total_exit_fee,
            timestamp: p.timestamp,
        }
    }
}

impl From<BatchDepositSnapshotPricedPayload> for BatchDepositSnapshotPriced {
    fn from(p: BatchDepositSnapshotPricedPayload) -> Self {
        Self {
            vault: p.vault,
            snapshot_id: p.snapshot_id,
            vtoken_price: p.vtoken_price,
            total_vtokens_to_mint: p.total_vtokens_to_mint,
            total_entry_fee: p.total_entry_fee,
            timestamp: p.timestamp,
        }
    }
}

// =============================================================================
// Emit helpers — handlers call these instead of emit!() directly
// =============================================================================

// --- Settlement-derived events (take payload from builder methods) ---

pub fn emit_investment_settled(payload: InvestmentSettledPayload) {
    emit!(InvestmentSettled::from(payload));
}

pub fn emit_redemption_settled(payload: RedemptionSettledPayload) {
    emit!(RedemptionSettled::from(payload));
}

pub fn emit_batch_snapshot_sealed(payload: BatchSnapshotSealedPayload) {
    emit!(BatchSnapshotSealed::from(payload));
}

pub fn emit_batch_snapshot_priced(payload: BatchSnapshotPricedPayload) {
    emit!(BatchSnapshotPriced::from(payload));
}

#[allow(clippy::too_many_arguments)]
pub fn emit_deposit_redemption_offset(
    vault: Pubkey,
    depositor: Pubkey,
    redeemer: Pubkey,
    deposit_proposal_id: u64,
    redemption_proposal_id: u64,
    stablecoin_amount: u64,
    vtoken_amount: u64,
    vtokens_burned: u64,
    vtokens_minted: u64,
    stablecoin_paid: u64,
    entry_fee: u64,
    exit_fee: u64,
    vtoken_price: u64,
    deposit_settled: bool,
    redemption_settled: bool,
    timestamp: i64,
) {
    emit!(DepositRedemptionOffset {
        vault,
        depositor,
        redeemer,
        deposit_proposal_id,
        redemption_proposal_id,
        stablecoin_amount,
        vtoken_amount,
        vtokens_burned,
        vtokens_minted,
        stablecoin_paid,
        entry_fee,
        exit_fee,
        vtoken_price,
        deposit_settled,
        redemption_settled,
        timestamp,
    });
}

// --- Simple events (take fields directly) ---

pub fn emit_deposit_created(
    vault: Pubkey,
    investor: Pubkey,
    proposal_id: u64,
    stablecoin_amount: u64,
    timestamp: i64,
) {
    emit!(DepositCreated {
        vault,
        investor,
        proposal_id,
        stablecoin_amount,
        timestamp
    });
}

pub fn emit_stablecoin_offramped(
    vault: Pubkey,
    proposal_id: u64,
    stablecoin_amount: u64,
    timestamp: i64,
) {
    emit!(StablecoinOfframped {
        vault,
        proposal_id,
        stablecoin_amount,
        timestamp
    });
}

pub fn emit_investment_rejected(
    vault: Pubkey,
    investor: Pubkey,
    proposal_id: u64,
    stablecoin_refunded: u64,
    timestamp: i64,
) {
    emit!(InvestmentRejected {
        vault,
        investor,
        proposal_id,
        stablecoin_refunded,
        timestamp
    });
}

pub fn emit_redemption_created(
    vault: Pubkey,
    investor: Pubkey,
    proposal_id: u64,
    vtoken_amount: u64,
    expected_stablecoin_amount: u64,
    timestamp: i64,
) {
    emit!(RedemptionCreated {
        vault,
        investor,
        proposal_id,
        vtoken_amount,
        expected_stablecoin_amount,
        timestamp,
    });
}

pub fn emit_redemption_cancelled(
    vault: Pubkey,
    investor: Pubkey,
    proposal_id: u64,
    vtokens_refunded: u64,
    timestamp: i64,
) {
    emit!(RedemptionCancelled {
        vault,
        investor,
        proposal_id,
        vtokens_refunded,
        timestamp
    });
}

pub fn emit_deposit_snapshot_created(vault: Pubkey, snapshot_id: u64, timestamp: i64) {
    emit!(DepositSnapshotCreated {
        vault,
        snapshot_id,
        timestamp
    });
}

pub fn emit_redemption_snapshot_created(vault: Pubkey, snapshot_id: u64, timestamp: i64) {
    emit!(RedemptionSnapshotCreated {
        vault,
        snapshot_id,
        timestamp
    });
}

pub fn emit_proposal_added_to_deposit_snapshot(
    vault: Pubkey,
    snapshot_id: u64,
    proposal_id: u64,
    stablecoin_amount: u64,
    timestamp: i64,
) {
    emit!(ProposalAddedToDepositSnapshot {
        vault,
        snapshot_id,
        proposal_id,
        stablecoin_amount,
        timestamp,
    });
}

pub fn emit_proposal_added_to_redemption_snapshot(
    vault: Pubkey,
    snapshot_id: u64,
    proposal_id: u64,
    vtoken_amount: u64,
    timestamp: i64,
) {
    emit!(ProposalAddedToRedemptionSnapshot {
        vault,
        snapshot_id,
        proposal_id,
        vtoken_amount,
        timestamp,
    });
}

pub fn emit_batch_deposit_snapshot_sealed(payload: BatchDepositSealedPayload) {
    emit!(BatchDepositSnapshotSealed::from(payload));
}

pub fn emit_batch_deposit_snapshot_priced(payload: BatchDepositSnapshotPricedPayload) {
    emit!(BatchDepositSnapshotPriced::from(payload));
}

pub fn emit_batch_deposit_finalized(
    vault: Pubkey,
    snapshot_id: u64,
    total_stablecoin: u64,
    settled_count: u64,
    timestamp: i64,
) {
    emit!(BatchDepositFinalized {
        vault,
        snapshot_id,
        total_stablecoin,
        settled_count,
        timestamp
    });
}

pub fn emit_batch_redemption_finalized(
    vault: Pubkey,
    snapshot_id: u64,
    total_vtokens: u64,
    settled_count: u64,
    timestamp: i64,
) {
    emit!(BatchRedemptionFinalized {
        vault,
        snapshot_id,
        total_vtokens,
        settled_count,
        timestamp
    });
}

pub fn emit_deposit_snapshot_discarded(
    vault: Pubkey,
    snapshot_id: u64,
    total_stablecoin: u64,
    proposal_count: u64,
    resolved_count: u64,
    timestamp: i64,
) {
    emit!(DepositSnapshotDiscarded {
        vault,
        snapshot_id,
        total_stablecoin,
        proposal_count,
        resolved_count,
        timestamp
    });
}

pub fn emit_redemption_snapshot_discarded(
    vault: Pubkey,
    snapshot_id: u64,
    total_vtokens: u64,
    proposal_count: u64,
    resolved_count: u64,
    timestamp: i64,
) {
    emit!(RedemptionSnapshotDiscarded {
        vault,
        snapshot_id,
        total_vtokens,
        proposal_count,
        resolved_count,
        timestamp
    });
}

pub fn emit_vtoken_whitelist_added(vault: Pubkey, owner: Pubkey, timestamp: i64) {
    emit!(VtokenWhitelistAdded {
        vault,
        owner,
        timestamp
    });
}

pub fn emit_vtoken_whitelist_removed(vault: Pubkey, owner: Pubkey, timestamp: i64) {
    emit!(VtokenWhitelistRemoved {
        vault,
        owner,
        timestamp
    });
}

pub fn emit_vault_paused(vault: Pubkey, deposits: bool, redemptions: bool, timestamp: i64) {
    emit!(VaultPaused {
        vault,
        deposits,
        redemptions,
        timestamp
    });
}

pub fn emit_vault_resumed(vault: Pubkey, deposits: bool, redemptions: bool, timestamp: i64) {
    emit!(VaultResumed {
        vault,
        deposits,
        redemptions,
        timestamp
    });
}

pub fn emit_emergency_stop_engaged(vault: Pubkey, engaged_by: Pubkey, timestamp: i64) {
    emit!(EmergencyStopEngaged {
        vault,
        engaged_by,
        timestamp
    });
}

pub fn emit_emergency_stop_lifted(vault: Pubkey, lifted_by: Pubkey, timestamp: i64) {
    emit!(EmergencyStopLifted {
        vault,
        lifted_by,
        timestamp
    });
}
