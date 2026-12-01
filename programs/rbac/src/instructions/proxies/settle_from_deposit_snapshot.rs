use anchor_lang::prelude::*;

use vault::cpi::accounts::SettleFromDepositSnapshot as VaultSettleFromDepositSnapshot;

use crate::gate::*;

#[derive(Accounts)]
pub struct SettleFromDepositSnapshot<'info> {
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

    /// CHECK: the sealed `DepositSnapshot` containing `proposal`. Vault
    /// increments its `settled_count`.
    #[account(mut)]
    pub snapshot: UncheckedAccount<'info>,

    /// CHECK: the `InvestmentProposal` PDA being settled from `snapshot`.
    #[account(mut)]
    pub proposal: UncheckedAccount<'info>,

    /// CHECK: investor wallet bound to `proposal` via `has_one`.
    pub investor: UncheckedAccount<'info>,

    /// CHECK: investor's vToken account for `vtoken_mint`; receives the
    /// minted vTokens.
    #[account(mut)]
    pub investor_vtoken: UncheckedAccount<'info>,

    /// CHECK: vault's stablecoin token account; the proposal's stablecoin settles here.
    #[account(mut)]
    pub stablecoin_vault: UncheckedAccount<'info>,

    /// CHECK: must be the vault's configured stablecoin mint.
    pub stablecoin_mint: UncheckedAccount<'info>,

    /// CHECK: must be the vault's configured vToken mint.
    #[account(mut)]
    pub vtoken_mint: UncheckedAccount<'info>,

    /// CHECK: stablecoin token account that receives the protocol fee.
    #[account(mut)]
    pub fee_recipient: UncheckedAccount<'info>,

    /// CHECK: the vault's fee-escrow PDA; the entry fee is released from here.
    #[account(mut)]
    pub fee_escrow: UncheckedAccount<'info>,

    /// CHECK: the SPL Token / Token-2022 program owning `stablecoin_mint` and
    /// `vtoken_mint`.
    pub token_program: UncheckedAccount<'info>,
}

impl<'info> VaultIx<'info> for vault::instruction::SettleFromDepositSnapshot {
    type Accounts = VaultSettleFromDepositSnapshot<'info>;
    type Args = ();
    fn cpi(ctx: CpiContext<'_, '_, '_, 'info, Self::Accounts>, _: ()) -> Result<()> {
        vault::cpi::settle_from_deposit_snapshot(ctx)
    }
}

impl<'info> VaultProxy<'info> for SettleFromDepositSnapshot<'info> {
    type VaultIx = vault::instruction::SettleFromDepositSnapshot;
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
    fn build_accounts(&self) -> VaultSettleFromDepositSnapshot<'info> {
        VaultSettleFromDepositSnapshot {
            vault: self.vault.to_account_info(),
            authority: self.vault_authority.to_account_info(),
            snapshot: self.snapshot.to_account_info(),
            proposal: self.proposal.to_account_info(),
            investor: self.investor.to_account_info(),
            investor_vtoken: self.investor_vtoken.to_account_info(),
            stablecoin_vault: self.stablecoin_vault.to_account_info(),
            stablecoin_mint: self.stablecoin_mint.to_account_info(),
            vtoken_mint: self.vtoken_mint.to_account_info(),
            fee_recipient: self.fee_recipient.to_account_info(),
            fee_escrow: self.fee_escrow.to_account_info(),
            token_program: self.token_program.to_account_info(),
        }
    }
}
