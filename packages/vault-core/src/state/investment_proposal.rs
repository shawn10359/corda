use anchor_lang::prelude::*;

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, PartialEq, Eq, InitSpace)]
pub enum ProposalStatus {
    Pending,
    Accepted,
    Rejected,
    Settled,
    Cancelled,
    Expired,
}

#[account]
#[derive(InitSpace)]
pub struct InvestmentProposal {
    /// Bump seed for PDA derivation
    pub bump: u8,

    /// The vault this proposal belongs to
    pub vault: Pubkey,

    /// The investor who created the proposal
    pub investor: Pubkey,

    /// stablecoin amount to invest
    pub stablecoin_amount: u64,

    /// Proposal creation timestamp
    pub created_at: i64,

    /// Last update timestamp
    pub updated_at: i64,

    /// Current status of the proposal
    pub status: ProposalStatus,

    /// Unique proposal identifier (incrementing per vault)
    pub proposal_id: u64,

    /// stablecoin amount settled on-chain via netting (not offramped)
    pub netted_stablecoin: u64,

    /// Snapshot this proposal was registered into via
    /// `add_to_deposit_snapshot`. `None` until added; set once and never
    /// cleared. `settle_from_deposit_snapshot` requires it to match the
    /// snapshot being settled against, so a proposal can only be settled by
    /// the batch it belongs to.
    pub snapshot_id: Option<u64>,

    /// Entry fee (stablecoin) held in the vault's fee-escrow account for this
    /// proposal. Computed on the gross `stablecoin_amount` at subscription and
    /// released to `fee_recipient` on settlement (or refunded on rejection).
    pub entry_fee: u64,

    /// Portion of `entry_fee` already released from escrow (via netting
    /// matches). The remainder (`entry_fee - entry_fee_paid`) is what is still
    /// escrowed for this proposal.
    pub entry_fee_paid: u64,

    /// Reserved space for future upgrades
    #[max_len(8)]
    pub _reserved: Vec<u8>,
}

impl InvestmentProposal {
    pub const SEED_PREFIX: &'static [u8] = b"investment_proposal";
}

#[cfg(test)]
mod test {
    use super::*;

    #[test]
    fn check_investment_proposal_size() {
        assert_eq!(InvestmentProposal::INIT_SPACE, 143);
    }
}
