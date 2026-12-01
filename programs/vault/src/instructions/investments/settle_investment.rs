use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::errors::VaultError;
use crate::events;
use crate::state::{InvestmentProposal, ProposalStatus, Vault};
use crate::token_ops;

#[derive(Accounts)]
pub struct SettleInvestment<'info> {
    #[account(
        mut,
        constraint = vault.load()?.authority == authority.key() @ VaultError::Unauthorized,
        constraint = vault.load()?.vault_active() @ VaultError::VaultFrozen,
        constraint = vault.load()?.deposits_open() @ VaultError::DepositsPaused,
    )]
    pub vault: AccountLoader<'info, Vault>,

    /// Authorized to settle proposals.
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
        constraint = proposal.status == ProposalStatus::Pending || proposal.status == ProposalStatus::Accepted @ VaultError::ProposalAlreadyProcessed
    )]
    pub proposal: Box<Account<'info, InvestmentProposal>>,

    /// CHECK: Validated via proposal's has_one = investor constraint
    pub investor: UncheckedAccount<'info>,

    /// Investor's vToken account to receive shares
    #[account(
        mut,
        token::mint = vtoken_mint,
        token::authority = investor,
        token::token_program = token_program
    )]
    pub investor_vtoken: Box<Account<'info, TokenAccount>>,

    /// Vault's stablecoin token account
    #[account(
        mut,
        address = vault.load()?.stablecoin_vault
    )]
    pub stablecoin_vault: Box<Account<'info, TokenAccount>>,

    /// Stablecoin mint
    #[account(address = vault.load()?.stablecoin_mint)]
    pub stablecoin_mint: Box<Account<'info, Mint>>,

    /// vToken mint
    #[account(
        mut,
        address = vault.load()?.vtoken_mint
    )]
    pub vtoken_mint: Box<Account<'info, Mint>>,

    /// Fee recipient — pinned to the vault's `fee_recipient` field.
    #[account(
        mut,
        address = vault.load()?.fee_recipient,
        token::mint = stablecoin_mint,
        token::token_program = token_program,
    )]
    pub fee_recipient: Box<Account<'info, TokenAccount>>,

    /// Vault's fee-escrow account — source of the entry fee released here.
    #[account(
        mut,
        seeds = [Vault::FEE_ESCROW_SEED, vault.key().as_ref()],
        bump,
        token::mint = stablecoin_mint,
        token::token_program = token_program,
    )]
    pub fee_escrow: Box<Account<'info, TokenAccount>>,

    pub token_program: Program<'info, Token>,

    /// The member's snapshot (required when the proposal has a `snapshot_id`);
    /// its `resolved_count` is bumped here. `None` for a non-member.
    #[account(mut, has_one = vault)]
    pub deposit_snapshot: Option<Box<Account<'info, crate::state::DepositSnapshot>>>,
}

pub fn settle_investment<'info>(
    ctx: Context<'info, SettleInvestment<'info>>,
    investor_vtokens: u64,
) -> Result<()> {
    let clock = Clock::get()?;
    let now = clock.unix_timestamp;

    require!(investor_vtokens > 0, VaultError::MathOverflow);

    let was_pending = ctx.accounts.proposal.status == ProposalStatus::Pending;
    let proposal_stablecoin_amount = ctx.accounts.proposal.stablecoin_amount;
    let netted_stablecoin = ctx.accounts.proposal.netted_stablecoin;
    let remaining_stablecoin = proposal_stablecoin_amount
        .checked_sub(netted_stablecoin)
        .ok_or(VaultError::MathOverflow)?;

    // 1. Caller supplies vtoken allocation; we derive fee + implied price and
    //    verify the implied price is within the vault's tolerance band of the
    //    oracle. Oracle accounts come in via `remaining_accounts`.
    let vault_key = ctx.accounts.vault.key();
    let (implied_price, vault_id, vault_bump) = {
        let vault = ctx.accounts.vault.load()?;
        let (investor_net, _entry_fee) = vault.compute_entry_fee(remaining_stablecoin)?;
        let implied_price = Vault::derive_vtoken_price(investor_net, investor_vtokens)?;
        let oracle_price = vault.get_vtoken_price_in_stablecoin(ctx.remaining_accounts)?;
        vault.check_price_tolerance(implied_price, oracle_price)?;
        (implied_price, vault.vault_id, vault.bump)
    };

    let seeds = token_ops::vault_signer_seeds(vault_id, vault_bump);
    let signer_seeds: &[&[&[u8]]] = &[&[&seeds[0], &seeds[1], &seeds[2]]];

    // 2. Mint vTokens to investor
    token_ops::mint_vtokens(
        &ctx.accounts.vtoken_mint,
        &ctx.accounts.investor_vtoken,
        &ctx.accounts.token_program,
        &ctx.accounts.vault,
        investor_vtokens,
        signer_seeds,
    )?;

    // 4. Release this proposal's remaining escrowed entry fee to the recipient.
    //    The fee was collected into fee-escrow at subscription, so it is always
    //    fully available here — no balance cap, and the emitted `fee_profit` is
    //    exactly what was paid.
    let entry_fee = ctx
        .accounts
        .proposal
        .entry_fee
        .checked_sub(ctx.accounts.proposal.entry_fee_paid)
        .ok_or(VaultError::MathOverflow)?;
    // Skip the CPI when the vault runs a 0% entry fee (nothing escrowed).
    if entry_fee > 0 {
        token_ops::transfer_stablecoin(
            &ctx.accounts.fee_escrow,
            &ctx.accounts.stablecoin_mint,
            &ctx.accounts.fee_recipient,
            &ctx.accounts.token_program,
            &ctx.accounts.vault,
            entry_fee,
            signer_seeds,
        )?;
    }
    ctx.accounts.proposal.entry_fee_paid = ctx.accounts.proposal.entry_fee;

    // 5. Update vault state
    {
        let mut vault = ctx.accounts.vault.load_mut()?;
        if was_pending {
            vault.sub_pending_deposit(remaining_stablecoin)?;
        } else {
            vault.sub_pending_offramped(remaining_stablecoin)?;
        }
        vault.close_outstanding_inbound(remaining_stablecoin)?;
    }

    // 6. Mark proposal settled
    ctx.accounts.proposal.status = ProposalStatus::Settled;
    ctx.accounts.proposal.updated_at = clock.unix_timestamp;

    // 7. Members bump their snapshot's resolved_count on terminal settle.
    if let Some(member_snapshot_id) = ctx.accounts.proposal.snapshot_id {
        let snapshot = ctx
            .accounts
            .deposit_snapshot
            .as_mut()
            .ok_or(VaultError::ProposalNotInSnapshot)?;
        require!(
            snapshot.snapshot_id == member_snapshot_id,
            VaultError::ProposalNotInSnapshot
        );
        snapshot.resolved_count = snapshot
            .resolved_count
            .checked_add(1)
            .ok_or(VaultError::MathOverflow)?;
    }

    events::emit_investment_settled(vault_core::events::InvestmentSettledPayload {
        vault: vault_key,
        investor: ctx.accounts.investor.key(),
        proposal_id: ctx.accounts.proposal.proposal_id,
        stablecoin_amount: proposal_stablecoin_amount,
        vtokens_minted: investor_vtokens,
        vtoken_price: implied_price,
        fee_profit: entry_fee,
        timestamp: now,
    });

    Ok(())
}
