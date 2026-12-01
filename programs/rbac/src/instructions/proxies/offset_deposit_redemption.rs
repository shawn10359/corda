use anchor_lang::prelude::*;

use vault::cpi::accounts::OffsetDepositRedemption as VaultOffsetDepositRedemption;

use crate::gate::*;

#[derive(Accounts)]
pub struct OffsetDepositRedemption<'info> {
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

    /// CHECK: the deposit-side `InvestmentProposal` PDA.
    #[account(mut)]
    pub deposit_proposal: UncheckedAccount<'info>,

    /// CHECK: the redemption-side `RedemptionProposal` PDA.
    #[account(mut)]
    pub redemption_proposal: UncheckedAccount<'info>,

    /// CHECK: depositor wallet bound to `deposit_proposal` via `has_one`.
    pub depositor: UncheckedAccount<'info>,

    /// CHECK: redeemer wallet bound to `redemption_proposal` via `has_one`.
    pub redeemer: UncheckedAccount<'info>,

    /// CHECK: depositor's vToken account for `vtoken_mint`; receives the
    /// vTokens released from the redemption escrow.
    #[account(mut)]
    pub depositor_vtoken: UncheckedAccount<'info>,

    /// CHECK: redeemer's stablecoin account for `stablecoin_mint`; receives the offset
    /// stablecoin minus the protocol fee.
    #[account(mut)]
    pub redeemer_stablecoin: UncheckedAccount<'info>,

    /// CHECK: stablecoin token account that receives the protocol fee.
    #[account(mut)]
    pub fee_recipient: UncheckedAccount<'info>,

    /// CHECK: vault's stablecoin token account; the offset stablecoin is drawn from
    /// here.
    #[account(mut)]
    pub stablecoin_vault: UncheckedAccount<'info>,

    /// CHECK: the vault's fee-escrow PDA; the offset entry fee is funded from here.
    #[account(mut)]
    pub fee_escrow: UncheckedAccount<'info>,

    /// CHECK: vault's vToken escrow; vTokens released to the depositor come
    /// from here.
    #[account(mut)]
    pub vtoken_vault: UncheckedAccount<'info>,

    /// CHECK: must be the vault's configured stablecoin mint.
    pub stablecoin_mint: UncheckedAccount<'info>,

    /// CHECK: must be the vault's configured vToken mint.
    #[account(mut)]
    pub vtoken_mint: UncheckedAccount<'info>,

    /// CHECK: the SPL Token / Token-2022 program owning `stablecoin_mint` and
    /// `vtoken_mint`.
    pub token_program: UncheckedAccount<'info>,

    /// CHECK: the deposit-side `DepositSnapshot`. Required (and written) when the
    /// deposit proposal carries a `snapshot_id`; otherwise optional price source.
    #[account(mut)]
    pub deposit_snapshot: Option<UncheckedAccount<'info>>,

    /// CHECK: the redemption-side `RedemptionSnapshot`, required (and written)
    /// when the redemption proposal carries a `snapshot_id`. `None` otherwise.
    #[account(mut)]
    pub redemption_snapshot: Option<UncheckedAccount<'info>>,
}

impl<'info> VaultIx<'info> for vault::instruction::OffsetDepositRedemption {
    type Accounts = VaultOffsetDepositRedemption<'info>;
    type Args = u64;
    fn cpi(ctx: CpiContext<'_, '_, '_, 'info, Self::Accounts>, args: Self::Args) -> Result<()> {
        vault::cpi::offset_deposit_redemption(ctx, args)
    }
}

impl<'info> VaultProxy<'info> for OffsetDepositRedemption<'info> {
    type VaultIx = vault::instruction::OffsetDepositRedemption;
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
    fn build_accounts(&self) -> VaultOffsetDepositRedemption<'info> {
        VaultOffsetDepositRedemption {
            vault: self.vault.to_account_info(),
            authority: self.vault_authority.to_account_info(),
            deposit_proposal: self.deposit_proposal.to_account_info(),
            redemption_proposal: self.redemption_proposal.to_account_info(),
            depositor: self.depositor.to_account_info(),
            redeemer: self.redeemer.to_account_info(),
            depositor_vtoken: self.depositor_vtoken.to_account_info(),
            redeemer_stablecoin: self.redeemer_stablecoin.to_account_info(),
            fee_recipient: self.fee_recipient.to_account_info(),
            stablecoin_vault: self.stablecoin_vault.to_account_info(),
            fee_escrow: self.fee_escrow.to_account_info(),
            vtoken_vault: self.vtoken_vault.to_account_info(),
            stablecoin_mint: self.stablecoin_mint.to_account_info(),
            vtoken_mint: self.vtoken_mint.to_account_info(),
            token_program: self.token_program.to_account_info(),
            deposit_snapshot: self.deposit_snapshot.as_ref().map(|s| s.to_account_info()),
            redemption_snapshot: self
                .redemption_snapshot
                .as_ref()
                .map(|s| s.to_account_info()),
        }
    }
}
