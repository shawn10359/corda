use anchor_lang::prelude::*;
use anchor_spl::token::{transfer_checked, Mint, Token, TokenAccount, TransferChecked};

use crate::errors::VaultError;
use crate::events;
use crate::state::{InvestmentProposal, ProposalStatus, Vault};

#[derive(Accounts)]
pub struct RejectInvestment<'info> {
    #[account(
        mut,
        constraint = vault.load()?.authority == authority.key() @ VaultError::Unauthorized,
        constraint = vault.load()?.vault_active() @ VaultError::VaultFrozen,
    )]
    pub vault: AccountLoader<'info, Vault>,

    pub authority: Signer<'info>,

    #[account(
        mut,
        seeds = [
            InvestmentProposal::SEED_PREFIX,
            vault.key().as_ref(),
            proposal.investor.as_ref(),
            proposal.proposal_id.to_le_bytes().as_ref()
        ],
        bump = proposal.bump,
        has_one = vault,
        has_one = investor,
        constraint = proposal.status == ProposalStatus::Pending @ VaultError::ProposalAlreadyProcessed,
        constraint = proposal.netted_stablecoin == 0 @ VaultError::CannotRejectNettedProposal,
        constraint = proposal.snapshot_id.is_none() @ VaultError::CannotRejectBatchedInvestment
    )]
    pub proposal: Box<Account<'info, InvestmentProposal>>,

    /// CHECK: Validated via proposal's has_one = investor constraint
    pub investor: UncheckedAccount<'info>,

    /// Investor's stablecoin token account (refund destination)
    #[account(
        mut,
        token::mint = stablecoin_mint,
        token::authority = investor,
        token::token_program = token_program
    )]
    pub investor_stablecoin: Box<Account<'info, TokenAccount>>,

    /// Vault's stablecoin token account (net-principal refund source)
    #[account(
        mut,
        address = vault.load()?.stablecoin_vault
    )]
    pub stablecoin_vault: Box<Account<'info, TokenAccount>>,

    /// Vault's fee-escrow account (entry-fee refund source)
    #[account(
        mut,
        seeds = [Vault::FEE_ESCROW_SEED, vault.key().as_ref()],
        bump,
        token::mint = stablecoin_mint,
        token::token_program = token_program,
    )]
    pub fee_escrow: Box<Account<'info, TokenAccount>>,

    /// Stablecoin mint
    #[account(address = vault.load()?.stablecoin_mint)]
    pub stablecoin_mint: Box<Account<'info, Mint>>,

    pub token_program: Program<'info, Token>,
}

pub fn reject_investment(ctx: Context<RejectInvestment>) -> Result<()> {
    let proposal = &mut ctx.accounts.proposal;
    let vault_key = ctx.accounts.vault.key();

    // The proposal is un-netted (enforced by the account constraint), so the
    // full entry fee is still escrowed. Refund the net principal from the vault
    // and the entry fee from escrow — the investor is made whole (gross).
    let stablecoin_refund_amount = proposal.stablecoin_amount;
    let entry_fee = proposal.entry_fee;
    let net_refund = stablecoin_refund_amount
        .checked_sub(entry_fee)
        .ok_or(VaultError::MathOverflow)?;

    // Snapshot vault PDA seeds before any CPI/load_mut so we don't hold a
    // borrow across the transfer_checked CPI below (the CPI also needs to
    // touch the vault account info as authority).
    let (vault_id_bytes, vault_bump) = {
        let vault = ctx.accounts.vault.load()?;
        (vault.vault_id.to_le_bytes(), vault.bump)
    };
    let seeds = &[Vault::SEED_PREFIX, vault_id_bytes.as_ref(), &[vault_bump]];
    let signer_seeds = &[&seeds[..]];

    // Refund net principal from the vault, then the entry fee from escrow.
    let stablecoin_decimals = ctx.accounts.stablecoin_mint.decimals;
    transfer_checked(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.key(),
            TransferChecked {
                from: ctx.accounts.stablecoin_vault.to_account_info(),
                mint: ctx.accounts.stablecoin_mint.to_account_info(),
                to: ctx.accounts.investor_stablecoin.to_account_info(),
                authority: ctx.accounts.vault.to_account_info(),
            },
            signer_seeds,
        ),
        net_refund,
        stablecoin_decimals,
    )?;
    if entry_fee > 0 {
        transfer_checked(
            CpiContext::new_with_signer(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.fee_escrow.to_account_info(),
                    mint: ctx.accounts.stablecoin_mint.to_account_info(),
                    to: ctx.accounts.investor_stablecoin.to_account_info(),
                    authority: ctx.accounts.vault.to_account_info(),
                },
                signer_seeds,
            ),
            entry_fee,
            stablecoin_decimals,
        )?;
    }

    let now = Clock::get()?.unix_timestamp;
    proposal.status = ProposalStatus::Rejected;
    proposal.updated_at = now;

    {
        let mut vault = ctx.accounts.vault.load_mut()?;
        vault.close_outstanding_inbound(stablecoin_refund_amount)?;
        vault.sub_pending_deposit(stablecoin_refund_amount)?;
    }

    events::emit_investment_rejected(
        vault_key,
        ctx.accounts.investor.key(),
        proposal.proposal_id,
        stablecoin_refund_amount,
        now,
    );

    Ok(())
}
