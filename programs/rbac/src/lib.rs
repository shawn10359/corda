pub mod error;
pub mod gate;
pub mod instructions;
pub mod state;

use anchor_lang::prelude::*;

pub use state::*;

use gate::proxy_dispatch;
use instructions::*;
use program_macros::require_compact_discriminators;

declare_id!("4nuAcGWtRWa6gTN1kc9jEX5u3HmbbnnZZ9u8wW8FKJPs");

#[require_compact_discriminators]
#[program]
pub mod rbac {
    use super::*;

    /// Initialise the `VaultAuthority` PDA for `vault` and atomically transfer
    /// the vault's `authority` to it via CPI to `vault::set_authority`. After
    /// this call, every subsequent privileged vault instruction must come
    /// through an rbac proxy.
    ///
    /// Co-signed by the current vault authority (`bootstrap_authority`, who
    /// pays the PDA rent and authorises the CPI) and the future RBAC `admin`
    /// (signs to prove the key is reachable). `vault_authority.admin` is set
    /// to `admin`, `rent_destination` defaults to `admin`, and the
    /// per-instruction permissions table starts empty (fail-closed — every
    /// proxy is uncallable until the admin grants permission).
    ///
    /// `expiry_window_seconds` caps how far ahead a proxied transaction's
    /// `expires_at` may be set (`0` = uncapped).
    #[instruction(discriminator = 0)]
    pub fn bind_vault<'info>(
        ctx: Context<'info, BindVault<'info>>,
        expiry_window_seconds: u32,
    ) -> Result<()> {
        instructions::bind_vault::bind_vault(ctx, expiry_window_seconds)
    }

    /// Rotate `vault_authority.admin`. Co-signed by the current admin (who
    /// authorises the rotation) and the incoming admin (signs to prove the
    /// new key is reachable). The granted per-instruction permissions table
    /// and `rent_destination` are unchanged.
    #[instruction(discriminator = 1)]
    pub fn set_vault_authority_admin<'info>(
        ctx: Context<'info, SetVaultAuthorityAdmin<'info>>,
    ) -> Result<()> {
        instructions::set_vault_authority_admin(ctx)
    }

    /// Grant, replace, or revoke the authority allowed to call a single vault
    /// instruction. Writes `vault_authority.permissions[vault_ix_discriminator]
    /// = authority`. Pass `Pubkey::default()` as `authority` to revoke (after
    /// which the corresponding rbac proxy fails with `VaultIxPermissionNotSet`
    /// until granted again). `vault_ix_discriminator` is the underlying
    /// vault instruction's discriminator and must be `<=
    /// vault::MAX_INSTRUCTION_DISCRIMINATOR`. Admin-gated.
    #[instruction(discriminator = 2)]
    pub fn set_vault_ix_permission<'info>(
        ctx: Context<'info, SetVaultIxPermission<'info>>,
        vault_ix_discriminator: u8,
        authority: Pubkey,
    ) -> Result<()> {
        instructions::set_vault_ix_permission(ctx, vault_ix_discriminator, authority)
    }

    /// Permission-gated proxy for `vault::pause`. Signer must equal the
    /// authority granted for `vault::pause`.
    #[instruction(discriminator = 3)]
    pub fn pause<'info>(
        ctx: Context<'info, Pause<'info>>,
        params: vault::PauseParams,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<Pause>(ctx, params, expires_at)
    }

    /// Permission-gated proxy for `vault::resume`. Signer must equal the
    /// authority granted for `vault::resume`.
    #[instruction(discriminator = 4)]
    pub fn resume<'info>(
        ctx: Context<'info, Resume<'info>>,
        params: vault::ResumeParams,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<Resume>(ctx, params, expires_at)
    }

    /// Permission-gated proxy for `vault::update_vault_config`. Signer must
    /// equal the authority granted for `vault::update_vault_config`.
    #[instruction(discriminator = 5)]
    pub fn update_vault_config<'info>(
        ctx: Context<'info, UpdateConfig<'info>>,
        params: vault::UpdateVaultConfigParams,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<UpdateConfig>(ctx, params, expires_at)
    }

    /// Permission-gated proxy for `vault::add_to_vtoken_whitelist`. Signer
    /// must equal the authority granted for `vault::add_to_vtoken_whitelist`.
    #[instruction(discriminator = 6)]
    pub fn add_to_vtoken_whitelist<'info>(
        ctx: Context<'info, AddToVtokenWhitelist<'info>>,
        owner: Pubkey,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<AddToVtokenWhitelist>(ctx, owner, expires_at)
    }

    /// Permission-gated proxy for `vault::remove_from_vtoken_whitelist`.
    /// Signer must equal the authority granted for
    /// `vault::remove_from_vtoken_whitelist`.
    #[instruction(discriminator = 7)]
    pub fn remove_from_vtoken_whitelist<'info>(
        ctx: Context<'info, RemoveFromVtokenWhitelist<'info>>,
        owner: Pubkey,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<RemoveFromVtokenWhitelist>(ctx, owner, expires_at)
    }

    /// Permission-gated proxy for `vault::thaw_vtoken_account`. Signer must
    /// equal the authority granted for `vault::thaw_vtoken_account`.
    #[instruction(discriminator = 8)]
    pub fn thaw_vtoken_account<'info>(
        ctx: Context<'info, ThawVtokenAccount<'info>>,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<ThawVtokenAccount>(ctx, (), expires_at)
    }

    /// Permission-gated proxy for `vault::transfer_to_tokenizer`. Signer must
    /// equal the authority granted for `vault::transfer_to_tokenizer`.
    #[instruction(discriminator = 9)]
    pub fn transfer_to_tokenizer<'info>(
        ctx: Context<'info, TransferToTokenizer<'info>>,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<TransferToTokenizer>(ctx, (), expires_at)
    }

    /// Permission-gated proxy for `vault::reject_investment`. Signer must
    /// equal the authority granted for `vault::reject_investment`.
    #[instruction(discriminator = 10)]
    pub fn reject_investment<'info>(
        ctx: Context<'info, RejectInvestment<'info>>,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<RejectInvestment>(ctx, (), expires_at)
    }

    /// Permission-gated proxy for `vault::offset_deposit_redemption`. Signer
    /// must equal the authority granted for `vault::offset_deposit_redemption`.
    #[instruction(discriminator = 11)]
    pub fn offset_deposit_redemption<'info>(
        ctx: Context<'info, OffsetDepositRedemption<'info>>,
        stablecoin_amount: u64,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<OffsetDepositRedemption>(ctx, stablecoin_amount, expires_at)
    }

    /// Permission-gated proxy for `vault::settle_investment`. Signer must
    /// equal the authority granted for `vault::settle_investment`.
    #[instruction(discriminator = 12)]
    pub fn settle_investment<'info>(
        ctx: Context<'info, SettleInvestment<'info>>,
        investor_vtokens: u64,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<SettleInvestment>(ctx, investor_vtokens, expires_at)
    }

    /// Permission-gated proxy for `vault::cancel_redemption_proposal`. Signer
    /// must equal the authority granted for
    /// `vault::cancel_redemption_proposal`.
    #[instruction(discriminator = 13)]
    pub fn cancel_redemption_proposal<'info>(
        ctx: Context<'info, CancelRedemptionProposal<'info>>,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<CancelRedemptionProposal>(ctx, (), expires_at)
    }

    /// Permission-gated proxy for `vault::settle_redemption`. Signer must
    /// equal the authority granted for `vault::settle_redemption`.
    #[instruction(discriminator = 14)]
    pub fn settle_redemption<'info>(
        ctx: Context<'info, SettleRedemption<'info>>,
        gross_stablecoin: u64,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<SettleRedemption>(ctx, gross_stablecoin, expires_at)
    }

    /// Permission-gated proxy for `vault::create_deposit_snapshot`. Signer
    /// must equal the authority granted for `vault::create_deposit_snapshot`.
    #[instruction(discriminator = 15)]
    pub fn create_deposit_snapshot<'info>(
        ctx: Context<'info, CreateDepositSnapshot<'info>>,
        snapshot_id: u64,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<CreateDepositSnapshot>(ctx, snapshot_id, expires_at)
    }

    /// Permission-gated proxy for `vault::add_to_deposit_snapshot`. Signer
    /// must equal the authority granted for `vault::add_to_deposit_snapshot`.
    /// `LargeInvestmentProposal` PDAs to add are passed via
    /// `ctx.remaining_accounts` and forwarded to vault.
    #[instruction(discriminator = 16)]
    pub fn add_to_deposit_snapshot<'info>(
        ctx: Context<'info, AddToDepositSnapshot<'info>>,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<AddToDepositSnapshot>(ctx, (), expires_at)
    }

    /// Permission-gated proxy for `vault::seal_deposit_snapshot`. Signer must
    /// equal the authority granted for `vault::seal_deposit_snapshot`.
    #[instruction(discriminator = 17)]
    pub fn seal_deposit_snapshot<'info>(
        ctx: Context<'info, SealDepositSnapshot<'info>>,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<SealDepositSnapshot>(ctx, (), expires_at)
    }

    /// Permission-gated proxy for `vault::set_deposit_snapshot_totals`. Signer
    /// must equal the authority granted for `vault::set_deposit_snapshot_totals`.
    #[instruction(discriminator = 32)]
    pub fn set_deposit_snapshot_totals<'info>(
        ctx: Context<'info, SetDepositSnapshotTotals<'info>>,
        total_vtokens_to_mint: u64,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<SetDepositSnapshotTotals>(ctx, total_vtokens_to_mint, expires_at)
    }

    /// Permission-gated proxy for `vault::settle_from_deposit_snapshot`.
    /// Signer must equal the authority granted for
    /// `vault::settle_from_deposit_snapshot`.
    #[instruction(discriminator = 18)]
    pub fn settle_from_deposit_snapshot<'info>(
        ctx: Context<'info, SettleFromDepositSnapshot<'info>>,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<SettleFromDepositSnapshot>(ctx, (), expires_at)
    }

    /// Permission-gated proxy for `vault::finalize_deposit_snapshot`. Signer
    /// must equal the authority granted for
    /// `vault::finalize_deposit_snapshot`.
    #[instruction(discriminator = 19)]
    pub fn finalize_deposit_snapshot<'info>(
        ctx: Context<'info, FinalizeDepositSnapshot<'info>>,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<FinalizeDepositSnapshot>(ctx, (), expires_at)
    }

    /// Permission-gated proxy for `vault::discard_deposit_snapshot`. Signer
    /// must equal the authority granted for `vault::discard_deposit_snapshot`.
    #[instruction(discriminator = 20)]
    pub fn discard_deposit_snapshot<'info>(
        ctx: Context<'info, DiscardDepositSnapshot<'info>>,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<DiscardDepositSnapshot>(ctx, (), expires_at)
    }

    /// Permission-gated proxy for `vault::create_redemption_snapshot`. Signer
    /// must equal the authority granted for
    /// `vault::create_redemption_snapshot`.
    #[instruction(discriminator = 21)]
    pub fn create_redemption_snapshot<'info>(
        ctx: Context<'info, CreateRedemptionSnapshot<'info>>,
        snapshot_id: u64,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<CreateRedemptionSnapshot>(ctx, snapshot_id, expires_at)
    }

    /// Permission-gated proxy for `vault::add_to_redemption_snapshot`. Signer
    /// must equal the authority granted for `vault::add_to_redemption_snapshot`.
    /// `RedemptionProposal` PDAs to add are passed via
    /// `ctx.remaining_accounts` and forwarded to vault.
    #[instruction(discriminator = 22)]
    pub fn add_to_redemption_snapshot<'info>(
        ctx: Context<'info, AddToRedemptionSnapshot<'info>>,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<AddToRedemptionSnapshot>(ctx, (), expires_at)
    }

    /// Permission-gated proxy for `vault::seal_snapshot`. Signer must equal
    /// the authority granted for `vault::seal_snapshot`.
    #[instruction(discriminator = 23)]
    pub fn seal_snapshot<'info>(
        ctx: Context<'info, SealSnapshot<'info>>,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<SealSnapshot>(ctx, (), expires_at)
    }

    /// Permission-gated proxy for `vault::set_redemption_snapshot_totals`.
    /// Signer must equal the authority granted for
    /// `vault::set_redemption_snapshot_totals`.
    #[instruction(discriminator = 33)]
    pub fn set_redemption_snapshot_totals<'info>(
        ctx: Context<'info, SetRedemptionSnapshotTotals<'info>>,
        total_gross_stablecoin: u64,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<SetRedemptionSnapshotTotals>(ctx, total_gross_stablecoin, expires_at)
    }

    /// Permission-gated proxy for `vault::settle_from_snapshot`. Signer must
    /// equal the authority granted for `vault::settle_from_snapshot`.
    #[instruction(discriminator = 24)]
    pub fn settle_from_snapshot<'info>(
        ctx: Context<'info, SettleFromSnapshot<'info>>,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<SettleFromSnapshot>(ctx, (), expires_at)
    }

    /// Permission-gated proxy for `vault::finalize_redemption_snapshot`.
    /// Signer must equal the authority granted for
    /// `vault::finalize_redemption_snapshot`.
    #[instruction(discriminator = 25)]
    pub fn finalize_redemption_snapshot<'info>(
        ctx: Context<'info, FinalizeRedemptionSnapshot<'info>>,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<FinalizeRedemptionSnapshot>(ctx, (), expires_at)
    }

    /// Permission-gated proxy for `vault::discard_redemption_snapshot`.
    /// Signer must equal the authority granted for
    /// `vault::discard_redemption_snapshot`.
    #[instruction(discriminator = 26)]
    pub fn discard_redemption_snapshot<'info>(
        ctx: Context<'info, DiscardRedemptionSnapshot<'info>>,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<DiscardRedemptionSnapshot>(ctx, (), expires_at)
    }

    /// Permission-gated proxy for `vault::freeze_vtoken_account`. Signer must
    /// equal the authority granted for `vault::freeze_vtoken_account`.
    #[instruction(discriminator = 27)]
    pub fn freeze_vtoken_account<'info>(
        ctx: Context<'info, FreezeVtokenAccount<'info>>,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<FreezeVtokenAccount>(ctx, (), expires_at)
    }

    /// Drain lamports above the rent-exempt minimum from the `vault_authority`
    /// PDA to `vault_authority.rent_destination`. Permissionless; no-op when
    /// there is no excess. Vault closure refunds (from proposals, snapshots,
    /// whitelist entries) land on `vault_authority`; bundle this with any
    /// proxy that drives such a closure to sweep the refund in the same
    /// transaction.
    #[instruction(discriminator = 28)]
    pub fn reclaim_rent<'info>(ctx: Context<'info, ReclaimRent<'info>>) -> Result<()> {
        instructions::reclaim_rent::reclaim_rent(ctx)
    }

    /// Rotate `vault_authority.rent_destination` — the address that
    /// `reclaim_rent` drains accumulated lamports to. Admin-gated.
    #[instruction(discriminator = 29)]
    pub fn set_rent_destination<'info>(
        ctx: Context<'info, SetRentDestination<'info>>,
        new_destination: Pubkey,
    ) -> Result<()> {
        instructions::set_rent_destination::set_rent_destination(ctx, new_destination)
    }

    /// Retune `vault_authority.expiry_window_seconds` — the ceiling on how
    /// far ahead a proxied transaction's `expires_at` may be set (`0` = uncapped).
    /// Admin-gated.
    #[instruction(discriminator = 34)]
    pub fn set_expiry_window<'info>(
        ctx: Context<'info, SetExpiryWindow<'info>>,
        expiry_window_seconds: u32,
    ) -> Result<()> {
        instructions::set_expiry_window::set_expiry_window(ctx, expiry_window_seconds)
    }

    /// Permission-gated proxy for `vault::engage_emergency_stop`. Signer must
    /// equal the authority granted for `vault::engage_emergency_stop`.
    #[instruction(discriminator = 30)]
    pub fn engage_emergency_stop<'info>(
        ctx: Context<'info, EngageEmergencyStop<'info>>,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<EngageEmergencyStop>(ctx, (), expires_at)
    }

    /// Permission-gated proxy for `vault::lift_emergency_stop`. Signer must
    /// equal the authority granted for `vault::lift_emergency_stop`.
    #[instruction(discriminator = 31)]
    pub fn lift_emergency_stop<'info>(
        ctx: Context<'info, LiftEmergencyStop<'info>>,
        expires_at: i64,
    ) -> Result<()> {
        proxy_dispatch::<LiftEmergencyStop>(ctx, (), expires_at)
    }
}
