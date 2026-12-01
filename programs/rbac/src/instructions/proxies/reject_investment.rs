use anchor_lang::prelude::*;

use vault::cpi::accounts::RejectInvestment as VaultRejectInvestment;

use crate::gate::*;

#[derive(Accounts)]
pub struct RejectInvestment<'info> {
    /// RBAC config PDA for `vault` (at `[b"vault_authority", vault]`). Its
    /// `permissions[<vault_ix_discriminator>]` entry must equal `signer.key()`
    /// or the proxy fails.
    #[account(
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

    /// CHECK: the pending `InvestmentProposal` PDA being rejected.
    #[account(mut)]
    pub proposal: UncheckedAccount<'info>,

    /// CHECK: investor wallet bound to `proposal` via `has_one`.
    pub investor: UncheckedAccount<'info>,

    /// CHECK: investor's stablecoin account for `stablecoin_mint`; receives the refund.
    #[account(mut)]
    pub investor_stablecoin: UncheckedAccount<'info>,

    /// CHECK: vault's stablecoin token account; the net-principal refund is drawn
    /// from here.
    #[account(mut)]
    pub stablecoin_vault: UncheckedAccount<'info>,

    /// CHECK: the vault's fee-escrow PDA; the entry-fee refund is drawn from here.
    #[account(mut)]
    pub fee_escrow: UncheckedAccount<'info>,

    /// CHECK: must be the vault's configured stablecoin mint.
    pub stablecoin_mint: UncheckedAccount<'info>,

    /// CHECK: the SPL Token / Token-2022 program owning `stablecoin_mint`.
    pub token_program: UncheckedAccount<'info>,
}

impl<'info> VaultIx<'info> for vault::instruction::RejectInvestment {
    type Accounts = VaultRejectInvestment<'info>;
    type Args = ();
    fn cpi(ctx: CpiContext<'_, '_, '_, 'info, Self::Accounts>, _: ()) -> Result<()> {
        vault::cpi::reject_investment(ctx)
    }
}

impl<'info> VaultProxy<'info> for RejectInvestment<'info> {
    type VaultIx = vault::instruction::RejectInvestment;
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
    fn build_accounts(&self) -> VaultRejectInvestment<'info> {
        VaultRejectInvestment {
            vault: self.vault.to_account_info(),
            authority: self.vault_authority.to_account_info(),
            proposal: self.proposal.to_account_info(),
            investor: self.investor.to_account_info(),
            investor_stablecoin: self.investor_stablecoin.to_account_info(),
            stablecoin_vault: self.stablecoin_vault.to_account_info(),
            fee_escrow: self.fee_escrow.to_account_info(),
            stablecoin_mint: self.stablecoin_mint.to_account_info(),
            token_program: self.token_program.to_account_info(),
        }
    }
}
