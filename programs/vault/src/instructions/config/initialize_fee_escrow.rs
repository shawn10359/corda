use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::state::Vault;

/// Creates the vault's fee-escrow token account, a PDA at
/// `["fee_escrow", vault]` owned by the vault. Entry fees are held here from
/// subscription until settlement (or refund) so `transfer_to_tokenizer` can
/// never offramp fee stablecoin.
///
/// Split out of `initialize_vault` on purpose: there the `vault` account is
/// created via `init`, and the off-chain Solana client codegen can't derive a
/// PDA whose seed references a not-yet-supplied account. Here `vault` is a
/// caller-supplied account, so the seed resolves. Must be called once per vault
/// after `initialize_vault` and before any deposit. Permissionless — the
/// account's mint and authority are fully pinned to the vault, so only the exact
/// escrow account can ever be created.
#[derive(Accounts)]
pub struct InitializeFeeEscrow<'info> {
    pub vault: AccountLoader<'info, Vault>,

    /// Rent payer for the escrow token account.
    #[account(mut)]
    pub payer: Signer<'info>,

    /// Stablecoin mint — pinned to the vault's configured mint.
    #[account(address = vault.load()?.stablecoin_mint)]
    pub stablecoin_mint: Box<Account<'info, Mint>>,

    #[account(
        init,
        payer = payer,
        seeds = [Vault::FEE_ESCROW_SEED, vault.key().as_ref()],
        bump,
        token::mint = stablecoin_mint,
        token::authority = vault,
        token::token_program = token_program,
    )]
    pub fee_escrow: Box<Account<'info, TokenAccount>>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn initialize_fee_escrow(_ctx: Context<InitializeFeeEscrow>) -> Result<()> {
    Ok(())
}
