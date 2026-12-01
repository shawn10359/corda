use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::errors::VaultError;
use crate::events;
use crate::state::{ProposalStatus, RedemptionProposal, RedemptionSnapshot, Vault};
use crate::token_ops;

// =============================================================================
// 1. CREATE SNAPSHOT — creates an empty snapshot PDA
// =============================================================================

#[derive(Accounts)]
#[instruction(snapshot_id: u64)]
pub struct CreateRedemptionSnapshot<'info> {
    #[account(
        mut,
        constraint = vault.load()?.authority == authority.key() @ VaultError::Unauthorized,
        constraint = vault.load()?.vault_active() @ VaultError::VaultFrozen,
        constraint = vault.load()?.redemptions_open() @ VaultError::RedemptionsPaused,
    )]
    pub vault: AccountLoader<'info, Vault>,

    pub authority: Signer<'info>,

    /// Rent payer for the snapshot PDA. Distinct from `authority` because
    /// under RBAC the authority is a program-owned PDA and cannot be the
    /// source of `system_program::CreateAccount`.
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(
        init,
        payer = payer,
        space = RedemptionSnapshot::DISCRIMINATOR.len() + RedemptionSnapshot::INIT_SPACE,
        seeds = [
            RedemptionSnapshot::SEED_PREFIX,
            vault.key().as_ref(),
            snapshot_id.to_le_bytes().as_ref()
        ],
        bump
    )]
    pub snapshot: Box<Account<'info, RedemptionSnapshot>>,

    pub system_program: Program<'info, System>,
}

pub fn create_redemption_snapshot(
    ctx: Context<CreateRedemptionSnapshot>,
    snapshot_id: u64,
) -> Result<()> {
    let vault_key = ctx.accounts.vault.key();
    let snapshot = &mut ctx.accounts.snapshot;
    snapshot.bump = ctx.bumps.snapshot;
    snapshot.vault = vault_key;
    snapshot.snapshot_id = snapshot_id;
    snapshot.sealed = false;
    snapshot.total_vtokens = 0;
    snapshot.settled_vtokens = 0;
    snapshot.proposal_count = 0;
    snapshot.settled_count = 0;
    snapshot.resolved_count = 0;

    events::emit_redemption_snapshot_created(vault_key, snapshot_id, Clock::get()?.unix_timestamp);

    Ok(())
}

// =============================================================================
// 2. ADD TO REDEMPTION SNAPSHOT — incrementally adds proposals (chunked, ~20 per tx)
// =============================================================================

#[derive(Accounts)]
pub struct AddToRedemptionSnapshot<'info> {
    #[account(
        constraint = vault.load()?.authority == authority.key() @ VaultError::Unauthorized,
        constraint = vault.load()?.vault_active() @ VaultError::VaultFrozen,
    )]
    pub vault: AccountLoader<'info, Vault>,

    pub authority: Signer<'info>,

    #[account(
        mut,
        has_one = vault,
        constraint = !snapshot.sealed @ VaultError::ProposalAlreadyProcessed,
    )]
    pub snapshot: Box<Account<'info, RedemptionSnapshot>>,
    // Remaining accounts: RedemptionProposal PDAs to add
}

pub fn add_to_redemption_snapshot(ctx: Context<AddToRedemptionSnapshot>) -> Result<()> {
    let snapshot = &mut ctx.accounts.snapshot;
    let vault_key = ctx.accounts.vault.key();
    let snapshot_id = snapshot.snapshot_id;
    let now = Clock::get()?.unix_timestamp;

    for account_info in ctx.remaining_accounts.iter() {
        // The bytes below are trusted as a RedemptionProposal, so first
        // require the account to be owned by this program. Without this an
        // authority could inject an account it controls whose layout
        // deserializes into a valid-looking proposal (e.g. an inflated
        // `vtoken_amount`) and overstate the snapshot's `total_vtokens`.
        require!(
            account_info.owner == &crate::ID,
            VaultError::InvalidProposalOwner
        );

        let mut data = account_info.try_borrow_mut_data()?;
        // `try_deserialize` validates the account discriminator.
        let mut proposal = RedemptionProposal::try_deserialize(&mut &data[..])
            .map_err(|_| VaultError::ProposalAlreadyProcessed)?;

        require!(proposal.vault == vault_key, VaultError::Unauthorized);
        require!(
            proposal.status == ProposalStatus::Pending,
            VaultError::ProposalAlreadyProcessed
        );
        // Partially-offset proposals would break the pre-sealed totals:
        // the escrow has already released `offset_vtokens` to a depositor,
        // so the snapshot must see a clean, un-offset proposal.
        require!(
            proposal.offset_vtokens == 0,
            VaultError::ProposalAlreadyProcessed
        );
        // A proposal may only ever belong to one snapshot; re-adding it (to
        // this or another snapshot) would let it be settled more than once.
        require!(
            proposal.snapshot_id.is_none(),
            VaultError::ProposalAlreadyProcessed
        );

        // Record snapshot membership on the proposal so settlement can verify
        // the proposal was registered in the snapshot it is settled against.
        proposal.snapshot_id = Some(snapshot_id);
        proposal.try_serialize(&mut &mut data[..])?;

        snapshot.total_vtokens = snapshot
            .total_vtokens
            .checked_add(proposal.vtoken_amount)
            .ok_or(VaultError::MathOverflow)?;
        snapshot.proposal_count = snapshot
            .proposal_count
            .checked_add(1)
            .ok_or(VaultError::MathOverflow)?;

        events::emit_proposal_added_to_redemption_snapshot(
            vault_key,
            snapshot_id,
            proposal.proposal_id,
            proposal.vtoken_amount,
            now,
        );
    }

    Ok(())
}

// =============================================================================
// 3. SEAL SNAPSHOT — freezes state, computes all totals from one snapshot
// =============================================================================

#[derive(Accounts)]
pub struct SealSnapshot<'info> {
    #[account(
        mut,
        constraint = vault.load()?.authority == authority.key() @ VaultError::Unauthorized,
        constraint = vault.load()?.vault_active() @ VaultError::VaultFrozen,
    )]
    pub vault: AccountLoader<'info, Vault>,

    pub authority: Signer<'info>,

    #[account(
        mut,
        has_one = vault,
        constraint = !snapshot.sealed @ VaultError::ProposalAlreadyProcessed,
        constraint = snapshot.total_vtokens > 0 @ VaultError::MathOverflow,
    )]
    pub snapshot: Box<Account<'info, RedemptionSnapshot>>,
}

pub fn seal_snapshot(ctx: Context<SealSnapshot>) -> Result<()> {
    // Adds are closed; totals are pinned later by `set_redemption_snapshot_totals`.
    let now = Clock::get()?.unix_timestamp;
    let vault_key = ctx.accounts.vault.key();
    let snapshot = &mut ctx.accounts.snapshot;
    snapshot.sealed = true;
    events::emit_batch_snapshot_sealed(vault_core::events::BatchSnapshotSealedPayload {
        vault: vault_key,
        snapshot_id: snapshot.snapshot_id,
        total_vtokens: snapshot.total_vtokens,
        proposal_count: snapshot.proposal_count as u64,
        timestamp: now,
    });
    Ok(())
}

// =============================================================================
// 3b. SET REDEMPTION SNAPSHOT TOTALS — bind the batch stablecoin payout to the
//     oracle. Splitting this from `seal_snapshot` lets the authority pick a
//     `total_gross_stablecoin` after the proposal set is frozen, while the on-chain
//     tolerance check still anchors the result to the oracle.
// =============================================================================

#[derive(Accounts)]
pub struct SetRedemptionSnapshotTotals<'info> {
    #[account(
        mut,
        constraint = vault.load()?.authority == authority.key() @ VaultError::Unauthorized,
        constraint = vault.load()?.vault_active() @ VaultError::VaultFrozen,
        constraint = vault.load()?.redemptions_open() @ VaultError::RedemptionsPaused,
    )]
    pub vault: AccountLoader<'info, Vault>,

    pub authority: Signer<'info>,

    #[account(
        mut,
        has_one = vault,
        constraint = snapshot.sealed @ VaultError::Unauthorized,
        constraint = !snapshot.priced @ VaultError::ProposalAlreadyProcessed,
    )]
    pub snapshot: Box<Account<'info, RedemptionSnapshot>>,
}

pub fn set_redemption_snapshot_totals<'info>(
    ctx: Context<'info, SetRedemptionSnapshotTotals<'info>>,
    total_gross_stablecoin: u64,
) -> Result<()> {
    require!(total_gross_stablecoin > 0, VaultError::MathOverflow);
    let now = Clock::get()?.unix_timestamp;
    let vault_key = ctx.accounts.vault.key();
    let snapshot_total_vtokens = ctx.accounts.snapshot.total_vtokens;

    let (total_payout, total_exit_fee, implied_price) = {
        let vault = ctx.accounts.vault.load()?;
        let (total_payout, total_exit_fee) = vault.compute_exit_fee(total_gross_stablecoin)?;
        let implied_price =
            Vault::derive_vtoken_price(total_gross_stablecoin, snapshot_total_vtokens)?;
        let oracle_price = vault.get_vtoken_price_in_stablecoin(ctx.remaining_accounts)?;
        vault.check_price_tolerance(implied_price, oracle_price)?;
        (total_payout, total_exit_fee, implied_price)
    };

    let snapshot = &mut ctx.accounts.snapshot;
    snapshot.vtoken_price = implied_price;
    snapshot.total_gross = total_gross_stablecoin;
    snapshot.total_exit_fee = total_exit_fee;
    snapshot.total_stablecoin_payout = total_payout;
    snapshot.priced = true;

    events::emit_batch_snapshot_priced(vault_core::events::BatchSnapshotPricedPayload {
        vault: vault_key,
        snapshot_id: snapshot.snapshot_id,
        vtoken_price: implied_price,
        total_gross_stablecoin,
        total_stablecoin_payout: total_payout,
        total_exit_fee,
        timestamp: now,
    });

    Ok(())
}

// =============================================================================
// 4. SETTLE FROM SNAPSHOT — distributes proportional payout per proposal
//
// Redeems only the un-offset remainder (`vtoken_amount - offset_vtokens`), so
// a proposal partially crossed via offset_deposit_redemption after being added
// to the snapshot is not double-burned/double-paid. A proposal that is *fully*
// offset has its PDA closed by the match, so it can no longer be settled here;
// such a snapshot must be closed via `discard_redemption_snapshot` rather than
// `finalize_redemption_snapshot`, since `settled_count` cannot reach
// `proposal_count`.
// =============================================================================

#[derive(Accounts)]
pub struct SettleFromSnapshot<'info> {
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
        has_one = vault,
        constraint = snapshot.sealed @ VaultError::Unauthorized,
        constraint = snapshot.priced @ VaultError::SnapshotNotPriced,
        // Never settle more proposals than were registered in the snapshot.
        // Without this an authority could settle arbitrary pending proposals
        // of the vault and overshoot `proposal_count`, which would also DoS
        // `finalize_redemption_snapshot` (it requires settled == proposal_count).
        constraint = snapshot.settled_count < snapshot.proposal_count @ VaultError::SnapshotFullySettled,
    )]
    pub snapshot: Box<Account<'info, RedemptionSnapshot>>,

    #[account(
        mut,
        has_one = vault,
        has_one = investor,
        // The proposal must have been registered in this exact snapshot.
        constraint = proposal.snapshot_id == Some(snapshot.snapshot_id) @ VaultError::ProposalNotInSnapshot,
        close = authority,
    )]
    pub proposal: Box<Account<'info, RedemptionProposal>>,

    /// CHECK: Validated via proposal's has_one = investor constraint
    pub investor: UncheckedAccount<'info>,

    #[account(
        mut,
        token::mint = stablecoin_mint,
        token::authority = investor,
        token::token_program = token_program
    )]
    pub investor_stablecoin: Box<Account<'info, TokenAccount>>,

    #[account(mut, address = vault.load()?.stablecoin_vault)]
    pub stablecoin_vault: Box<Account<'info, TokenAccount>>,

    #[account(address = vault.load()?.stablecoin_mint)]
    pub stablecoin_mint: Box<Account<'info, Mint>>,

    #[account(mut, address = vault.load()?.vtoken_vault)]
    pub vtoken_vault: Box<Account<'info, TokenAccount>>,

    #[account(mut, address = vault.load()?.vtoken_mint)]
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
}

pub fn settle_from_snapshot(ctx: Context<SettleFromSnapshot>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    // Redeem only the portion not already crossed via
    // offset_deposit_redemption. The offset vTokens already left escrow (were
    // burned) and were paid out during the match, so burning/paying the full
    // `vtoken_amount` here would over-burn escrow and over-pay the investor.
    let full_vtokens = ctx.accounts.proposal.vtoken_amount;
    let offset_vtokens = ctx.accounts.proposal.offset_vtokens;
    let expected_stablecoin_amount = ctx.accounts.proposal.expected_stablecoin_amount;
    let vtoken_amount = full_vtokens
        .checked_sub(offset_vtokens)
        .ok_or(VaultError::MathOverflow)?;
    let snapshot = &ctx.accounts.snapshot;

    // 1. Compute this proposal's proportional share from batch totals
    let (payout, vault_id, vault_bump) = {
        let vault = ctx.accounts.vault.load()?;
        let payout = vault.compute_proportional_payout(
            snapshot.total_stablecoin_payout,
            snapshot.total_exit_fee,
            snapshot.total_vtokens,
            vtoken_amount,
        )?;
        (payout, vault.vault_id, vault.bump)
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
        payout.investor_payout,
        signer_seeds,
    )?;

    // 3. Pay exit fee to fee recipient
    token_ops::transfer_stablecoin(
        &ctx.accounts.stablecoin_vault,
        &ctx.accounts.stablecoin_mint,
        &ctx.accounts.fee_recipient,
        &ctx.accounts.token_program,
        &ctx.accounts.vault,
        payout.exit_fee_share,
        signer_seeds,
    )?;

    // 4. Burn vTokens from escrow
    token_ops::burn_vtokens(
        &ctx.accounts.vtoken_vault,
        &ctx.accounts.vtoken_mint,
        &ctx.accounts.token_program,
        &ctx.accounts.vault,
        vtoken_amount,
        signer_seeds,
    )?;

    // 5. Update snapshot progress
    let snapshot = &mut ctx.accounts.snapshot;
    snapshot.settled_vtokens = snapshot
        .settled_vtokens
        .checked_add(vtoken_amount)
        .ok_or(VaultError::MathOverflow)?;
    snapshot.settled_count = snapshot
        .settled_count
        .checked_add(1)
        .ok_or(VaultError::MathOverflow)?;
    // Terminal resolution — also count it toward the discard threshold.
    snapshot.resolved_count = snapshot
        .resolved_count
        .checked_add(1)
        .ok_or(VaultError::MathOverflow)?;
    // 6. Update vault state. Record outbound volume and reduce `vtoken_to_redeem`
    //    by the actual amount burned. Only the un-offset share of this
    //    proposal's expected outbound is still outstanding —
    //    offset_deposit_redemption already reduced the volume for the offset
    //    portion. Reduce by the remaining share (saturating, mirroring the match
    //    path) and close the tx count once, since the proposal completes here.
    //    Using the full `expected_stablecoin_amount` after a partial match would
    //    underflow the volume counter or over-decrement it.
    {
        let mut vault = ctx.accounts.vault.load_mut()?;
        vault.record_last_outbound(now, payout.investor_payout);
        let remaining_expected = (expected_stablecoin_amount as u128)
            .checked_mul(vtoken_amount as u128)
            .ok_or(VaultError::MathOverflow)?
            .checked_div(full_vtokens as u128)
            .ok_or(VaultError::MathOverflow)? as u64;
        let outbound_decrement =
            remaining_expected.min(vault.outstanding_outbound_volume_stablecoin);
        vault.outstanding_outbound_volume_stablecoin = vault
            .outstanding_outbound_volume_stablecoin
            .checked_sub(outbound_decrement)
            .ok_or(VaultError::MathOverflow)?;
        vault.outstanding_outbound_tx_count = vault
            .outstanding_outbound_tx_count
            .checked_sub(1)
            .ok_or(VaultError::MathOverflow)?;
        vault.sub_vtoken_to_redeem(vtoken_amount)?;
    }

    // 7. Proposal PDA closed via `close = curator`.

    events::emit_redemption_settled(vault_core::events::RedemptionSettledPayload {
        vault: ctx.accounts.vault.key(),
        investor: ctx.accounts.investor.key(),
        proposal_id: ctx.accounts.proposal.proposal_id,
        vtokens_burned: vtoken_amount,
        stablecoin_paid: payout.investor_payout,
        vtoken_price: snapshot.vtoken_price,
        exit_fee: payout.exit_fee_share,
        timestamp: now,
    });

    Ok(())
}

// =============================================================================
// 5. FINALIZE SNAPSHOT — updates vault state, closes snapshot
// =============================================================================

#[derive(Accounts)]
pub struct FinalizeRedemptionSnapshot<'info> {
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
        has_one = vault,
        constraint = snapshot.sealed @ VaultError::Unauthorized,
        constraint = snapshot.settled_count == snapshot.proposal_count @ VaultError::InsufficientBalance,
        close = authority,
    )]
    pub snapshot: Box<Account<'info, RedemptionSnapshot>>,
}

pub fn finalize_redemption_snapshot(ctx: Context<FinalizeRedemptionSnapshot>) -> Result<()> {
    // `vtoken_to_redeem` is reduced per settlement in `settle_from_snapshot`;
    // finalize only closes the snapshot (`close = authority`) and emits the
    // batch audit event.
    let snapshot = &ctx.accounts.snapshot;

    events::emit_batch_redemption_finalized(
        ctx.accounts.vault.key(),
        snapshot.snapshot_id,
        snapshot.total_vtokens,
        snapshot.settled_count as u64,
        Clock::get()?.unix_timestamp,
    );

    Ok(())
}

// =============================================================================
// 6. DISCARD SNAPSHOT — close an audit-only snapshot without touching vault
//    counters. Intended for flows where settlement happened outside the
//    snapshot (e.g. offset_deposit_redemption + per-proposal settles), so the
//    snapshot is purely a batch audit record.
//    Requires `resolved_count == proposal_count`, so a snapshot with
//    still-Pending members cannot be discarded.
// =============================================================================

#[derive(Accounts)]
pub struct DiscardRedemptionSnapshot<'info> {
    #[account(
        constraint = vault.load()?.authority == authority.key() @ VaultError::Unauthorized,
        constraint = vault.load()?.vault_active() @ VaultError::VaultFrozen,
    )]
    pub vault: AccountLoader<'info, Vault>,

    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        mut,
        has_one = vault,
        constraint = snapshot.resolved_count == snapshot.proposal_count @ VaultError::SnapshotNotFullyResolved,
        close = authority,
    )]
    pub snapshot: Box<Account<'info, RedemptionSnapshot>>,
}

pub fn discard_redemption_snapshot(ctx: Context<DiscardRedemptionSnapshot>) -> Result<()> {
    // Closes the PDA (rent to curator) with no other side effects. Used when
    // the batch was handled via offset_deposit_redemption + per-proposal
    // settlement rather than settle_from_snapshot — so vault counters have
    // already been updated by the per-proposal path and the snapshot is a
    // pure audit artifact.
    let snapshot = &ctx.accounts.snapshot;

    events::emit_redemption_snapshot_discarded(
        ctx.accounts.vault.key(),
        snapshot.snapshot_id,
        snapshot.total_vtokens,
        snapshot.proposal_count as u64,
        snapshot.resolved_count as u64,
        Clock::get()?.unix_timestamp,
    );

    Ok(())
}
