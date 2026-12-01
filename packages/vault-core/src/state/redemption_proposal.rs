use anchor_lang::prelude::*;

use crate::state::ProposalStatus;

#[account]
#[derive(InitSpace)]
pub struct RedemptionProposal {
    /// Bump seed for PDA derivation
    pub bump: u8,

    /// The vault this proposal belongs to
    pub vault: Pubkey,

    /// The investor who created the proposal
    pub investor: Pubkey,

    /// vToken amount to redeem
    pub vtoken_amount: u64,

    /// stablecoin amount estimated at creation-time NAV (used for outstanding monitoring)
    pub expected_stablecoin_amount: u64,

    /// Proposal creation timestamp
    pub created_at: i64,

    /// Last update timestamp
    pub updated_at: i64,

    /// Current status of the proposal
    pub status: ProposalStatus,

    /// Unique proposal identifier (incrementing per vault)
    pub proposal_id: u64,

    /// vTokens transferred out of escrow to depositors via
    /// `offset_deposit_redemption`. Settlement only processes the remainder
    /// (`vtoken_amount - offset_vtokens`).
    pub offset_vtokens: u64,

    /// Snapshot this proposal was registered into via
    /// `add_to_redemption_snapshot`. `None` until added; set once and never
    /// cleared. `settle_from_snapshot` requires it to match the snapshot being
    /// settled against, so a proposal can only be settled by the batch it
    /// belongs to.
    pub snapshot_id: Option<u64>,

    /// Reserved space for future upgrades
    #[max_len(24)]
    pub _reserved: Vec<u8>,
}

impl RedemptionProposal {
    pub const SEED_PREFIX: &'static [u8] = b"redemption_proposal";
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn check_redemption_proposal_size() {
        assert_eq!(RedemptionProposal::INIT_SPACE, 151);
    }
}
