use anchor_lang::prelude::*;
use anchor_spl::token::{transfer_checked, Mint, Token, TokenAccount, TransferChecked};

use crate::errors::VaultError;
use crate::events;
use crate::state::{RedemptionProposal, Vault};

#[derive(Accounts)]
pub struct CancelRedemptionProposal<'info> {
    #[account(
        mut,
        constraint = vault.load()?.authority == authority.key() @ VaultError::Unauthorized,
        constraint = vault.load()?.vault_active() @ VaultError::VaultFrozen,
    )]
    pub vault: AccountLoader<'info, Vault>,

    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        mut,
        seeds = [
            RedemptionProposal::SEED_PREFIX,
            vault.key().as_ref(),
            proposal.investor.as_ref(),
            proposal.proposal_id.to_le_bytes().as_ref()
        ],
        bump = proposal.bump,
        has_one = vault,
        has_one = investor,
        constraint = proposal.offset_vtokens == 0 @ VaultError::CannotCancelOffsetRedemption,
        constraint = proposal.snapshot_id.is_none() @ VaultError::CannotCancelBatchedRedemption,
        close = authority,
    )]
    pub proposal: Box<Account<'info, RedemptionProposal>>,

    /// CHECK: Validated via proposal's has_one = investor constraint
    pub investor: UncheckedAccount<'info>,

    /// Investor's vToken account — locked vTokens are returned here.
    #[account(
        mut,
        token::mint = vtoken_mint,
        token::authority = investor,
        token::token_program = token_program,
    )]
    pub investor_vtoken: Box<Account<'info, TokenAccount>>,

    /// Vault's vToken escrow account (source of the refund).
    #[account(
        mut,
        address = vault.load()?.vtoken_vault,
    )]
    pub vtoken_vault: Box<Account<'info, TokenAccount>>,

    /// vToken mint
    #[account(address = vault.load()?.vtoken_mint)]
    pub vtoken_mint: Box<Account<'info, Mint>>,

    pub token_program: Program<'info, Token>,
}

pub fn cancel_redemption_proposal(ctx: Context<CancelRedemptionProposal>) -> Result<()> {
    let vtoken_amount = ctx.accounts.proposal.vtoken_amount;
    let expected_stablecoin_amount = ctx.accounts.proposal.expected_stablecoin_amount;
    let vault_key = ctx.accounts.vault.key();
    let (vault_id_bytes, vault_bump) = {
        let vault = ctx.accounts.vault.load()?;
        (vault.vault_id.to_le_bytes(), vault.bump)
    };
    let seeds = &[Vault::SEED_PREFIX, vault_id_bytes.as_ref(), &[vault_bump]];
    let signer_seeds = &[&seeds[..]];

    // Return vTokens from escrow to the investor
    let vtoken_decimals = ctx.accounts.vtoken_mint.decimals;
    transfer_checked(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.key(),
            TransferChecked {
                from: ctx.accounts.vtoken_vault.to_account_info(),
                mint: ctx.accounts.vtoken_mint.to_account_info(),
                to: ctx.accounts.investor_vtoken.to_account_info(),
                authority: ctx.accounts.vault.to_account_info(),
            },
            signer_seeds,
        ),
        vtoken_amount,
        vtoken_decimals,
    )?;

    // Release outstanding bookkeeping
    {
        let mut vault = ctx.accounts.vault.load_mut()?;
        vault.sub_vtoken_to_redeem(vtoken_amount)?;
        let release = expected_stablecoin_amount.min(vault.outstanding_outbound_volume_stablecoin);
        vault.close_outstanding_outbound(release)?;
    }

    let now = Clock::get()?.unix_timestamp;
    let proposal_id = ctx.accounts.proposal.proposal_id;

    events::emit_redemption_cancelled(
        vault_key,
        ctx.accounts.investor.key(),
        proposal_id,
        vtoken_amount,
        now,
    );

    Ok(())
}
