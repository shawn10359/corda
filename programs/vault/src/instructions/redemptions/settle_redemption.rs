use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::errors::VaultError;
use crate::events;
use crate::state::{RedemptionProposal, Vault};
use crate::token_ops;

#[derive(Accounts)]
pub struct SettleRedemption<'info> {
    #[account(
        mut,
        constraint = vault.load()?.authority == authority.key() @ VaultError::Unauthorized,
        constraint = vault.load()?.vault_active() @ VaultError::VaultFrozen,
        constraint = vault.load()?.redemptions_open() @ VaultError::RedemptionsPaused,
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
        close = authority,
    )]
    pub proposal: Box<Account<'info, RedemptionProposal>>,

    /// CHECK: Validated via proposal's has_one = investor constraint
    pub investor: UncheckedAccount<'info>,

    /// Investor's stablecoin account - will receive stablecoin
    #[account(
        mut,
        token::mint = stablecoin_mint,
        token::authority = investor,
        token::token_program = token_program
    )]
    pub investor_stablecoin: Box<Account<'info, TokenAccount>>,

    /// Vault's stablecoin token account
    #[account(
        mut,
        address = vault.load()?.stablecoin_vault
    )]
    pub stablecoin_vault: Box<Account<'info, TokenAccount>>,

    /// Stablecoin mint
    #[account(address = vault.load()?.stablecoin_mint)]
    pub stablecoin_mint: Box<Account<'info, Mint>>,

    /// Vault's vToken escrow account - locked vTokens will be burned from here
    #[account(
        mut,
        address = vault.load()?.vtoken_vault
    )]
    pub vtoken_vault: Box<Account<'info, TokenAccount>>,

    /// vToken mint - for burning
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

    pub token_program: Program<'info, Token>,

    /// The member's snapshot (required when the proposal has a `snapshot_id`);
    /// its `resolved_count` is bumped here. `None` for a non-member.
    #[account(mut, has_one = vault)]
    pub redemption_snapshot: Option<Box<Account<'info, crate::state::RedemptionSnapshot>>>,
}

pub fn settle_redemption(ctx: Context<SettleRedemption>, gross_stablecoin: u64) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require!(gross_stablecoin > 0, VaultError::MathOverflow);

    // Only the un-offset remainder is paid out / burned. Any `offset_vtokens`
    // already left the escrow via `offset_deposit_redemption` and the offset
    // stablecoin was already paid to the redeemer there.
    let remaining_vtokens = ctx
        .accounts
        .proposal
        .vtoken_amount
        .checked_sub(ctx.accounts.proposal.offset_vtokens)
        .ok_or(VaultError::MathOverflow)?;
    require!(remaining_vtokens > 0, VaultError::MathOverflow);

    let expected_outstanding_stablecoin = ctx.accounts.proposal.expected_stablecoin_amount;
    let vault_key = ctx.accounts.vault.key();

    require!(
        ctx.accounts.stablecoin_vault.amount >= gross_stablecoin,
        VaultError::InsufficientBalance
    );

    // 1. Caller supplies gross stablecoin; derive fee split + implied price, then
    //    verify the implied price is within the vault's tolerance band of
    //    the oracle. Oracle accounts come in via `remaining_accounts`.
    let (investor_payout, exit_fee, implied_price, vault_id, vault_bump) = {
        let vault = ctx.accounts.vault.load()?;
        let (investor_payout, exit_fee) = vault.compute_exit_fee(gross_stablecoin)?;
        let implied_price = Vault::derive_vtoken_price(gross_stablecoin, remaining_vtokens)?;
        let oracle_price = vault.get_vtoken_price_in_stablecoin(ctx.remaining_accounts)?;
        vault.check_price_tolerance(implied_price, oracle_price)?;
        (
            investor_payout,
            exit_fee,
            implied_price,
            vault.vault_id,
            vault.bump,
        )
    };

    let seeds = token_ops::vault_signer_seeds(vault_id, vault_bump);
    let signer_seeds: &[&[&[u8]]] = &[&[&seeds[0], &seeds[1], &seeds[2]]];

    // 2. Pay investor
    token_ops::transfer_stablecoin(
        &ctx.accounts.stablecoin_vault,
        &ctx.accounts.stablecoin_mint,
        &ctx.accounts.investor_stablecoin,
        &ctx.accounts.token_program,
        &ctx.accounts.vault,
        investor_payout,
        signer_seeds,
    )?;

    // 3. Pay exit fee to fee recipient
    token_ops::transfer_stablecoin(
        &ctx.accounts.stablecoin_vault,
        &ctx.accounts.stablecoin_mint,
        &ctx.accounts.fee_recipient,
        &ctx.accounts.token_program,
        &ctx.accounts.vault,
        exit_fee,
        signer_seeds,
    )?;

    // 4. Burn remaining vTokens from escrow (offset ones already left)
    token_ops::burn_vtokens(
        &ctx.accounts.vtoken_vault,
        &ctx.accounts.vtoken_mint,
        &ctx.accounts.token_program,
        &ctx.accounts.vault,
        remaining_vtokens,
        signer_seeds,
    )?;

    // 5. Update vault state — only decrement outstanding by the remaining
    //    stablecoin expected for this proposal. If offsetting already consumed part
    //    of the outstanding volume, that was handled in offset_deposit_redemption.
    {
        let mut vault = ctx.accounts.vault.load_mut()?;
        vault.record_last_outbound(now, investor_payout);
        let remaining_expected =
            expected_outstanding_stablecoin.min(vault.outstanding_outbound_volume_stablecoin);
        vault.close_outstanding_outbound(remaining_expected)?;
        vault.sub_vtoken_to_redeem(remaining_vtokens)?;
    }

    // Members bump their snapshot's resolved_count on terminal settle. The
    // proposal PDA is still readable — Anchor closes it after the handler.
    if let Some(member_snapshot_id) = ctx.accounts.proposal.snapshot_id {
        let snapshot = ctx
            .accounts
            .redemption_snapshot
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

    // 6. Emit settled event — the proposal PDA is closed via `close = curator`.
    events::emit_redemption_settled(vault_core::events::RedemptionSettledPayload {
        vault: vault_key,
        investor: ctx.accounts.investor.key(),
        proposal_id: ctx.accounts.proposal.proposal_id,
        vtokens_burned: remaining_vtokens,
        stablecoin_paid: investor_payout,
        vtoken_price: implied_price,
        exit_fee,
        timestamp: now,
    });

    Ok(())
}
