use anchor_lang::prelude::*;
use anchor_spl::token::{transfer_checked, Mint, Token, TokenAccount, TransferChecked};

use crate::errors::VaultError;
use crate::events;
use crate::state::{InvestmentProposal, ProposalStatus, Vault};

#[derive(Accounts)]
pub struct TransferToTokenizer<'info> {
    #[account(
        mut,
        constraint = vault.load()?.authority == authority.key() @ VaultError::Unauthorized,
        constraint = vault.load()?.vault_active() @ VaultError::VaultFrozen,
        constraint = vault.load()?.deposits_open() @ VaultError::DepositsPaused,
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
        // idempotent: already-accepted proposals are a no-op
        constraint = proposal.status == ProposalStatus::Pending || proposal.status == ProposalStatus::Accepted @ VaultError::ProposalAlreadyProcessed
    )]
    pub proposal: Box<Account<'info, InvestmentProposal>>,

    /// Vault's stablecoin token account (source)
    #[account(
        mut,
        address = vault.load()?.stablecoin_vault
    )]
    pub stablecoin_vault: Account<'info, TokenAccount>,

    /// External offramp stablecoin token account (destination) — pinned to the
    /// vault's `offramp_destination` so a compromised curator cannot redirect.
    #[account(
        mut,
        address = vault.load()?.offramp_destination,
        token::mint = stablecoin_mint,
        token::token_program = token_program
    )]
    pub destination: Account<'info, TokenAccount>,

    /// Stablecoin mint
    #[account(address = vault.load()?.stablecoin_mint)]
    pub stablecoin_mint: Account<'info, Mint>,

    pub token_program: Program<'info, Token>,
}

pub fn transfer_to_tokenizer(ctx: Context<TransferToTokenizer>) -> Result<()> {
    let proposal = &mut ctx.accounts.proposal;
    if proposal.status == ProposalStatus::Accepted {
        // Idempotent: safe to retry without transferring twice.
        return Ok(());
    }

    let stablecoin_decimals = ctx.accounts.stablecoin_mint.decimals;
    // `amount` is the gross remaining principal, tracked by the vault's
    // committed-volume counters. Only the net (gross minus the still-escrowed
    // entry fee) is physically in `stablecoin_vault` and offramped — the fee stays in
    // fee-escrow until settlement, so it can never leave via the tokenizer.
    let amount = proposal
        .stablecoin_amount
        .checked_sub(proposal.netted_stablecoin)
        .ok_or(VaultError::MathOverflow)?;
    require!(amount > 0, VaultError::FullyNettedDeposit);
    let escrow_remaining = proposal
        .entry_fee
        .checked_sub(proposal.entry_fee_paid)
        .ok_or(VaultError::MathOverflow)?;
    let net_offramp = amount
        .checked_sub(escrow_remaining)
        .ok_or(VaultError::MathOverflow)?;

    let vault_key = ctx.accounts.vault.key();
    let (vault_id, vault_bump) = {
        let vault = ctx.accounts.vault.load()?;
        (vault.vault_id, vault.bump)
    };

    require!(
        ctx.accounts.stablecoin_vault.amount >= net_offramp,
        VaultError::InsufficientBalance
    );

    // Build signer seeds for vault PDA
    let vault_id_bytes = vault_id.to_le_bytes();
    let seeds = &[Vault::SEED_PREFIX, vault_id_bytes.as_ref(), &[vault_bump]];
    let signer_seeds = &[&seeds[..]];

    // Transfer stablecoin from vault to destination
    transfer_checked(
        CpiContext::new_with_signer(
            ctx.accounts.token_program.key(),
            TransferChecked {
                from: ctx.accounts.stablecoin_vault.to_account_info(),
                mint: ctx.accounts.stablecoin_mint.to_account_info(),
                to: ctx.accounts.destination.to_account_info(),
                authority: ctx.accounts.vault.to_account_info(),
            },
            signer_seeds,
        ),
        net_offramp,
        stablecoin_decimals,
    )?;

    let now = Clock::get()?.unix_timestamp;
    proposal.status = ProposalStatus::Accepted;
    proposal.updated_at = now;

    {
        let mut vault = ctx.accounts.vault.load_mut()?;
        // Decrement pending_deposit_stablecoin because the stablecoin has left the vault.
        vault.sub_pending_deposit(amount)?;
        // Track offramped-but-unsettled stablecoin as bookkeeping.
        vault.add_pending_offramped(amount)?;
    }

    events::emit_stablecoin_offramped(vault_key, proposal.proposal_id, amount, now);

    Ok(())
}
