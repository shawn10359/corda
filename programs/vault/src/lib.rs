use anchor_lang::prelude::*;

pub mod attestation;
pub mod events;
pub mod instructions;
pub mod token_ops;

// Re-export from vault-core so downstream crates can use vault::state::* and vault::errors::*
pub use vault_core::errors;
pub use vault_core::state;

use instructions::*;

// Expose CPI param types to other on-chain programs (e.g. liquidity, rbac).
pub use attestation::AttestationWitness;
pub use instructions::config::pause::PauseParams;
pub use instructions::config::resume::ResumeParams;
pub use instructions::config::update_vault_config::UpdateVaultConfigParams;
pub use instructions::investments::create_investment_proposal::CreateProposalParams;
pub use instructions::redemptions::create_redemption_proposal::CreateRedemptionParams;
use program_macros::require_compact_discriminators;

declare_id!("EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa");

#[require_compact_discriminators]
#[program]
pub mod vault {
    use super::*;

    // ============================================================
    // Config Instructions
    // ============================================================

    /// Bootstrap the singleton protocol config. Callable only by the program
    /// upgrade authority; sets which pubkey may call `initialize_vault`.
    ///
    /// `init_authority` is recorded without signing. A wrong value is
    /// correctable by `reset_init_authority`, which the same upgrade authority
    /// can call.
    #[instruction(discriminator = 34)]
    pub fn initialize_protocol_config(
        ctx: Context<InitializeProtocolConfig>,
        init_authority: Pubkey,
    ) -> Result<()> {
        config::initialize_protocol_config(ctx, init_authority)
    }

    /// Rotate the protocol config's `init_authority`. The current
    /// `init_authority` must sign, and so must `new_authority`, which proves
    /// the key is reachable before authority is transferred over.
    #[instruction(discriminator = 35)]
    pub fn set_init_authority(ctx: Context<SetInitAuthority>) -> Result<()> {
        config::set_init_authority(ctx)
    }

    /// Replace the protocol config's `init_authority` on the authority of the
    /// program's upgrade authority. `new_authority` does not sign.
    #[instruction(discriminator = 36)]
    pub fn reset_init_authority(
        ctx: Context<ResetInitAuthority>,
        new_authority: Pubkey,
    ) -> Result<()> {
        config::reset_init_authority(ctx, new_authority)
    }

    /// Create a vault, closed to investors. Opening it is a deliberate later step via `resume`.
    #[instruction(discriminator = 0)]
    pub fn initialize_vault(
        ctx: Context<InitializeVault>,
        params: InitializeVaultParams,
    ) -> Result<()> {
        config::initialize_vault(ctx, params)
    }

    /// Create the vault's fee-escrow PDA. Called once per vault after
    /// `initialize_vault` and before any deposit. Kept separate from
    /// `initialize_vault` so its `["fee_escrow", vault]` PDA seed resolves
    /// against a caller-supplied `vault` (see the instruction's docs).
    #[instruction(discriminator = 29)]
    pub fn initialize_fee_escrow(ctx: Context<InitializeFeeEscrow>) -> Result<()> {
        config::initialize_fee_escrow(ctx)
    }

    #[instruction(discriminator = 1)]
    pub fn update_vault_config(
        ctx: Context<UpdateVaultConfig>,
        params: UpdateVaultConfigParams,
    ) -> Result<()> {
        config::update_vault_config(ctx, params)
    }

    /// Rotate the vault's authority. Called after `initialize_vault` to swap
    /// the bootstrap signer for an RBAC-program PDA. `new_authority` must
    /// sign — proves the key is reachable.
    #[instruction(discriminator = 2)]
    pub fn set_authority(ctx: Context<SetAuthority>) -> Result<()> {
        config::set_authority(ctx)
    }

    #[instruction(discriminator = 3)]
    pub fn pause(ctx: Context<PauseVault>, params: PauseParams) -> Result<()> {
        config::pause(ctx, params)
    }

    /// Clear the deposit and/or redemption pause flags. Also what opens a
    /// freshly initialized vault for the first time, since `initialize_vault`
    /// leaves both flags set.
    #[instruction(discriminator = 4)]
    pub fn resume(ctx: Context<ResumeVault>, params: ResumeParams) -> Result<()> {
        config::resume(ctx, params)
    }

    #[instruction(discriminator = 30)]
    pub fn engage_emergency_stop(ctx: Context<EngageEmergencyStop>) -> Result<()> {
        config::engage_emergency_stop(ctx)
    }

    #[instruction(discriminator = 31)]
    pub fn lift_emergency_stop(ctx: Context<LiftEmergencyStop>) -> Result<()> {
        config::lift_emergency_stop(ctx)
    }

    // ============================================================
    // Whitelist Instructions
    // ============================================================

    #[instruction(discriminator = 5)]
    pub fn add_to_vtoken_whitelist(
        ctx: Context<AddToVtokenWhitelist>,
        owner: Pubkey,
    ) -> Result<()> {
        acl::add_to_vtoken_whitelist(ctx, owner)
    }

    #[instruction(discriminator = 6)]
    pub fn remove_from_vtoken_whitelist(
        ctx: Context<RemoveFromVtokenWhitelist>,
        owner: Pubkey,
    ) -> Result<()> {
        acl::remove_from_vtoken_whitelist(ctx, owner)
    }

    /// Freeze any vToken account holding this vault's mint.
    /// Compliance-tier hammer — bypasses the whitelist marker and works on
    /// non-whitelisted holders too.
    #[instruction(discriminator = 7)]
    pub fn freeze_vtoken_account(ctx: Context<FreezeVtokenAccount>) -> Result<()> {
        acl::freeze_vtoken_account(ctx)
    }

    /// Thaw a vToken account previously frozen via
    /// `freeze_vtoken_account`.
    #[instruction(discriminator = 8)]
    pub fn thaw_vtoken_account(ctx: Context<ThawVtokenAccount>) -> Result<()> {
        acl::thaw_vtoken_account(ctx)
    }

    // ============================================================
    // Investment Instructions
    // ============================================================

    #[instruction(discriminator = 9)]
    pub fn create_investment_proposal(
        ctx: Context<CreateInvestmentProposal>,
        params: CreateProposalParams,
    ) -> Result<()> {
        investments::create_investment_proposal(ctx, params)
    }

    #[instruction(discriminator = 10)]
    pub fn reject_investment(ctx: Context<RejectInvestment>) -> Result<()> {
        investments::reject_investment(ctx)
    }

    /// Direct crossing between a deposit proposal and a redemption proposal.
    /// vTokens move from the redemption escrow to the depositor; stablecoin moves
    /// from the vault to the redeemer. No mint/burn, no fees — an internal
    /// swap that bypasses the external price for the offset portion.
    #[instruction(discriminator = 11)]
    pub fn offset_deposit_redemption<'info>(
        ctx: Context<'info, OffsetDepositRedemption<'info>>,
        stablecoin_amount: u64,
    ) -> Result<()> {
        investments::offset_deposit_redemption(ctx, stablecoin_amount)
    }

    #[instruction(discriminator = 12)]
    pub fn settle_investment<'info>(
        ctx: Context<'info, SettleInvestment<'info>>,
        investor_vtokens: u64,
    ) -> Result<()> {
        investments::settle_investment(ctx, investor_vtokens)
    }

    #[instruction(discriminator = 13)]
    pub fn transfer_to_tokenizer(ctx: Context<TransferToTokenizer>) -> Result<()> {
        investments::transfer_to_tokenizer(ctx)
    }

    // ============================================================
    // Batch Deposit Instructions
    // ============================================================

    #[instruction(discriminator = 14)]
    pub fn create_deposit_snapshot(
        ctx: Context<CreateDepositSnapshot>,
        snapshot_id: u64,
    ) -> Result<()> {
        investments::create_deposit_snapshot(ctx, snapshot_id)
    }

    #[instruction(discriminator = 15)]
    pub fn add_to_deposit_snapshot(ctx: Context<AddToDepositSnapshot>) -> Result<()> {
        investments::add_to_deposit_snapshot(ctx)
    }

    #[instruction(discriminator = 16)]
    pub fn seal_deposit_snapshot<'info>(
        ctx: Context<'info, SealDepositSnapshot<'info>>,
    ) -> Result<()> {
        investments::seal_deposit_snapshot(ctx)
    }

    /// Bind the batch vToken allocation against the oracle after sealing.
    /// Separated from `seal_deposit_snapshot` so the authority can pick the
    /// per-batch vToken total, with the on-chain tolerance check still
    /// anchoring the result to the configured oracle.
    #[instruction(discriminator = 32)]
    pub fn set_deposit_snapshot_totals<'info>(
        ctx: Context<'info, SetDepositSnapshotTotals<'info>>,
        total_vtokens_to_mint: u64,
    ) -> Result<()> {
        investments::set_deposit_snapshot_totals(ctx, total_vtokens_to_mint)
    }

    #[instruction(discriminator = 17)]
    pub fn settle_from_deposit_snapshot(ctx: Context<SettleFromDepositSnapshot>) -> Result<()> {
        investments::settle_from_deposit_snapshot(ctx)
    }

    #[instruction(discriminator = 18)]
    pub fn finalize_deposit_snapshot(ctx: Context<FinalizeDepositSnapshot>) -> Result<()> {
        investments::finalize_deposit_snapshot(ctx)
    }

    /// Close an audit-only deposit snapshot (no vault counter changes). Requires
    /// `resolved_count == proposal_count` — every member must already be terminal.
    #[instruction(discriminator = 19)]
    pub fn discard_deposit_snapshot(ctx: Context<DiscardDepositSnapshot>) -> Result<()> {
        investments::discard_deposit_snapshot(ctx)
    }

    // ============================================================
    // Redemption Instructions
    // ============================================================

    #[instruction(discriminator = 20)]
    pub fn create_redemption_proposal<'info>(
        ctx: Context<'info, CreateRedemptionProposal<'info>>,
        params: CreateRedemptionParams,
    ) -> Result<()> {
        redemptions::create_redemption_proposal(ctx, params)
    }

    #[instruction(discriminator = 21)]
    pub fn settle_redemption<'info>(
        ctx: Context<'info, SettleRedemption<'info>>,
        gross_stablecoin: u64,
    ) -> Result<()> {
        redemptions::settle_redemption(ctx, gross_stablecoin)
    }

    /// Cancel a pending, un-offset redemption proposal: refunds the locked
    /// vTokens from escrow back to the investor and releases the outstanding
    /// outbound bookkeeping. Rejected if any part of the proposal has already
    /// been offset (handled by `offset_deposit_redemption`).
    #[instruction(discriminator = 22)]
    pub fn cancel_redemption_proposal(ctx: Context<CancelRedemptionProposal>) -> Result<()> {
        redemptions::cancel_redemption_proposal(ctx)
    }

    // ============================================================
    // Batch Redemption Instructions
    // ============================================================

    #[instruction(discriminator = 23)]
    pub fn create_redemption_snapshot(
        ctx: Context<CreateRedemptionSnapshot>,
        snapshot_id: u64,
    ) -> Result<()> {
        redemptions::create_redemption_snapshot(ctx, snapshot_id)
    }

    #[instruction(discriminator = 24)]
    pub fn add_to_redemption_snapshot(ctx: Context<AddToRedemptionSnapshot>) -> Result<()> {
        redemptions::add_to_redemption_snapshot(ctx)
    }

    #[instruction(discriminator = 25)]
    pub fn seal_snapshot<'info>(ctx: Context<'info, SealSnapshot<'info>>) -> Result<()> {
        redemptions::seal_snapshot(ctx)
    }

    /// Bind the batch stablecoin payout against the oracle after sealing.
    /// Separated from `seal_snapshot` so the authority can pick the per-batch
    /// gross stablecoin, with the on-chain tolerance check still anchoring the
    /// result to the configured oracle.
    #[instruction(discriminator = 33)]
    pub fn set_redemption_snapshot_totals<'info>(
        ctx: Context<'info, SetRedemptionSnapshotTotals<'info>>,
        total_gross_stablecoin: u64,
    ) -> Result<()> {
        redemptions::set_redemption_snapshot_totals(ctx, total_gross_stablecoin)
    }

    #[instruction(discriminator = 26)]
    pub fn settle_from_snapshot(ctx: Context<SettleFromSnapshot>) -> Result<()> {
        redemptions::settle_from_snapshot(ctx)
    }

    #[instruction(discriminator = 27)]
    pub fn finalize_redemption_snapshot(ctx: Context<FinalizeRedemptionSnapshot>) -> Result<()> {
        redemptions::finalize_redemption_snapshot(ctx)
    }

    /// Close an audit-only redemption snapshot (no vault counter changes).
    /// Requires `resolved_count == proposal_count` — every member must already
    /// be terminal.
    #[instruction(discriminator = 28)]
    pub fn discard_redemption_snapshot(ctx: Context<DiscardRedemptionSnapshot>) -> Result<()> {
        redemptions::discard_redemption_snapshot(ctx)
    }
}
