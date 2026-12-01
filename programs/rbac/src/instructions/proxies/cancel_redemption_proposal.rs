use anchor_lang::prelude::*;

use vault::cpi::accounts::CancelRedemptionProposal as VaultCancelRedemptionProposal;

use crate::gate::*;

#[derive(Accounts)]
pub struct CancelRedemptionProposal<'info> {
    /// RBAC config PDA for `vault` (at `[b"vault_authority", vault]`). Its
    /// `permissions[<vault_ix_discriminator>]` entry must equal `signer.key()`
    /// or the proxy fails.
    #[account(
        mut,
        seeds = [VaultAuthority::SEED_PREFIX, vault.key().as_ref()],
        bump = vault_authority.load()?.bump,
        has_one = vault @ RbacError::WrongBinding,
    )]
    pub vault_authority: AccountLoader<'info, VaultAuthority>,

    #[account(mut)]
    pub vault: AccountLoader<'info, Vault>,

    /// Must equal the authority granted for the underlying vault instruction
    /// via `set_vault_ix_permission`.
    pub signer: Signer<'info>,

    pub vault_program: Program<'info, VaultProgram>,

    /// CHECK: the un-offset `RedemptionProposal` PDA being cancelled. Vault
    /// rejects proposals that have already been partially offset.
    #[account(mut)]
    pub proposal: UncheckedAccount<'info>,

    /// CHECK: the investor wallet bound to `proposal` via `has_one`.
    pub investor: UncheckedAccount<'info>,

    /// CHECK: investor's vToken account for `vtoken_mint`; receives the
    /// refunded vTokens released from escrow.
    #[account(mut)]
    pub investor_vtoken: UncheckedAccount<'info>,

    /// CHECK: vault's vToken escrow account; the refund is drawn from here.
    #[account(mut)]
    pub vtoken_vault: UncheckedAccount<'info>,

    /// CHECK: must be the vault's configured vToken mint.
    pub vtoken_mint: UncheckedAccount<'info>,

    /// CHECK: the SPL Token / Token-2022 program owning `vtoken_mint`.
    pub token_program: UncheckedAccount<'info>,
}

impl<'info> VaultIx<'info> for vault::instruction::CancelRedemptionProposal {
    type Accounts = VaultCancelRedemptionProposal<'info>;
    type Args = ();
    fn cpi(ctx: CpiContext<'_, '_, '_, 'info, Self::Accounts>, _: ()) -> Result<()> {
        vault::cpi::cancel_redemption_proposal(ctx)
    }
}

impl<'info> VaultProxy<'info> for CancelRedemptionProposal<'info> {
    type VaultIx = vault::instruction::CancelRedemptionProposal;
    fn vault_authority(&self) -> &AccountLoader<'info, VaultAuthority> {
        &self.vault_authority
    }
    fn vault_program(&self) -> &Program<'info, VaultProgram> {
        &self.vault_program
    }
    fn signer(&self) -> &Signer<'info> {
        &self.signer
    }
    fn vault_key(&self) -> Pubkey {
        self.vault.key()
    }
    fn build_accounts(&self) -> VaultCancelRedemptionProposal<'info> {
        VaultCancelRedemptionProposal {
            vault: self.vault.to_account_info(),
            authority: self.vault_authority.to_account_info(),
            proposal: self.proposal.to_account_info(),
            investor: self.investor.to_account_info(),
            investor_vtoken: self.investor_vtoken.to_account_info(),
            vtoken_vault: self.vtoken_vault.to_account_info(),
            vtoken_mint: self.vtoken_mint.to_account_info(),
            token_program: self.token_program.to_account_info(),
        }
    }
}
