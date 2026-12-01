use anchor_lang::prelude::*;

use vault::cpi::accounts::SettleRedemption as VaultSettleRedemption;

use crate::gate::*;

#[derive(Accounts)]
pub struct SettleRedemption<'info> {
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

    /// CHECK: the `RedemptionProposal` PDA being settled.
    #[account(mut)]
    pub proposal: UncheckedAccount<'info>,

    /// CHECK: investor wallet bound to `proposal` via `has_one`.
    pub investor: UncheckedAccount<'info>,

    /// CHECK: investor's stablecoin account for `stablecoin_mint`; receives the
    /// redemption stablecoin.
    #[account(mut)]
    pub investor_stablecoin: UncheckedAccount<'info>,

    /// CHECK: vault's stablecoin token account; the redemption stablecoin is drawn from
    /// here.
    #[account(mut)]
    pub stablecoin_vault: UncheckedAccount<'info>,

    /// CHECK: must be the vault's configured stablecoin mint.
    pub stablecoin_mint: UncheckedAccount<'info>,

    /// CHECK: vault's vToken escrow; the escrowed vTokens are burned from
    /// here.
    #[account(mut)]
    pub vtoken_vault: UncheckedAccount<'info>,

    /// CHECK: must be the vault's configured vToken mint.
    #[account(mut)]
    pub vtoken_mint: UncheckedAccount<'info>,

    /// CHECK: stablecoin token account that receives the protocol fee.
    #[account(mut)]
    pub fee_recipient: UncheckedAccount<'info>,

    /// CHECK: the SPL Token / Token-2022 program owning `stablecoin_mint` and
    /// `vtoken_mint`.
    pub token_program: UncheckedAccount<'info>,

    /// CHECK: the member's `RedemptionSnapshot`, required (and written) when the
    /// proposal carries a `snapshot_id`. Pass `None` for non-batched settlements.
    #[account(mut)]
    pub redemption_snapshot: Option<UncheckedAccount<'info>>,
}

impl<'info> VaultIx<'info> for vault::instruction::SettleRedemption {
    type Accounts = VaultSettleRedemption<'info>;
    type Args = u64;
    fn cpi(ctx: CpiContext<'_, '_, '_, 'info, Self::Accounts>, args: Self::Args) -> Result<()> {
        vault::cpi::settle_redemption(ctx, args)
    }
}

impl<'info> VaultProxy<'info> for SettleRedemption<'info> {
    type VaultIx = vault::instruction::SettleRedemption;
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
    fn build_accounts(&self) -> VaultSettleRedemption<'info> {
        VaultSettleRedemption {
            vault: self.vault.to_account_info(),
            authority: self.vault_authority.to_account_info(),
            proposal: self.proposal.to_account_info(),
            investor: self.investor.to_account_info(),
            investor_stablecoin: self.investor_stablecoin.to_account_info(),
            stablecoin_vault: self.stablecoin_vault.to_account_info(),
            stablecoin_mint: self.stablecoin_mint.to_account_info(),
            vtoken_vault: self.vtoken_vault.to_account_info(),
            vtoken_mint: self.vtoken_mint.to_account_info(),
            fee_recipient: self.fee_recipient.to_account_info(),
            token_program: self.token_program.to_account_info(),
            redemption_snapshot: self
                .redemption_snapshot
                .as_ref()
                .map(|s| s.to_account_info()),
        }
    }
}
