use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::errors::VaultError;
use crate::events;
use crate::state::{DepositSnapshot, InvestmentProposal, ProposalStatus, Vault};
use crate::token_ops;

// =============================================================================
// 1. CREATE DEPOSIT SNAPSHOT — creates an empty snapshot PDA
// =============================================================================

#[derive(Accounts)]
#[instruction(snapshot_id: u64)]
pub struct CreateDepositSnapshot<'info> {
    #[account(
        mut,
        constraint = vault.load()?.authority == authority.key() @ VaultError::Unauthorized,
        constraint = vault.load()?.vault_active() @ VaultError::VaultFrozen,
        constraint = vault.load()?.deposits_open() @ VaultError::DepositsPaused,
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
        space = DepositSnapshot::DISCRIMINATOR.len() + DepositSnapshot::INIT_SPACE,
        seeds = [
            DepositSnapshot::SEED_PREFIX,
            vault.key().as_ref(),
            snapshot_id.to_le_bytes().as_ref()
        ],
        bump
    )]
    pub snapshot: Box<Account<'info, DepositSnapshot>>,

    pub system_program: Program<'info, System>,
}

pub fn create_deposit_snapshot(
    ctx: Context<CreateDepositSnapshot>,
    snapshot_id: u64,
) -> Result<()> {
    let vault_key = ctx.accounts.vault.key();
    let snapshot = &mut ctx.accounts.snapshot;
    snapshot.bump = ctx.bumps.snapshot;
    snapshot.vault = vault_key;
    snapshot.snapshot_id = snapshot_id;
    snapshot.sealed = false;
    snapshot.total_stablecoin = 0;
    snapshot.settled_stablecoin = 0;
    snapshot.proposal_count = 0;
    snapshot.settled_count = 0;
    snapshot.resolved_count = 0;

    events::emit_deposit_snapshot_created(vault_key, snapshot_id, Clock::get()?.unix_timestamp);

    Ok(())
}

// =============================================================================
// 2. ADD TO DEPOSIT SNAPSHOT — incrementally adds proposals (chunked, ~20 per tx)
// =============================================================================

#[derive(Accounts)]
pub struct AddToDepositSnapshot<'info> {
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
    pub snapshot: Box<Account<'info, DepositSnapshot>>,
    // Remaining accounts: InvestmentProposal PDAs to add
}

pub fn add_to_deposit_snapshot(ctx: Context<AddToDepositSnapshot>) -> Result<()> {
    let snapshot = &mut ctx.accounts.snapshot;
    let vault_key = ctx.accounts.vault.key();
    let snapshot_id = snapshot.snapshot_id;
    let now = Clock::get()?.unix_timestamp;

    for account_info in ctx.remaining_accounts.iter() {
        // The bytes below are trusted as an InvestmentProposal, so first
        // require the account to be owned by this program. Without this an
        // authority could inject an account it controls whose layout
        // deserializes into a valid-looking proposal (e.g. an inflated
        // `stablecoin_amount`) and overstate the snapshot's `total_stablecoin`.
        require!(
            account_info.owner == &crate::ID,
            VaultError::InvalidProposalOwner
        );

        let mut data = account_info.try_borrow_mut_data()?;
        // `try_deserialize` validates the account discriminator.
        let mut proposal = InvestmentProposal::try_deserialize(&mut &data[..])
            .map_err(|_| VaultError::ProposalAlreadyProcessed)?;

        require!(proposal.vault == vault_key, VaultError::Unauthorized);
        require!(
            proposal.status == ProposalStatus::Pending,
            VaultError::ProposalAlreadyProcessed
        );
        // Partially-offset proposals would double-count via settle_from_
        // deposit_snapshot's per-proposal distribution (it reads the full
        // `stablecoin_amount`, not the remainder). Keep offset proposals out of
        // snapshots — mirrors the offset_vtokens guard on the redemption
        // side.
        require!(
            proposal.netted_stablecoin == 0,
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

        snapshot.total_stablecoin = snapshot
            .total_stablecoin
            .checked_add(proposal.stablecoin_amount)
            .ok_or(VaultError::MathOverflow)?;
        snapshot.proposal_count = snapshot
            .proposal_count
            .checked_add(1)
            .ok_or(VaultError::MathOverflow)?;

        events::emit_proposal_added_to_deposit_snapshot(
            vault_key,
            snapshot_id,
            proposal.proposal_id,
            proposal.stablecoin_amount,
            now,
        );
    }

    Ok(())
}

// =============================================================================
// 3. SEAL DEPOSIT SNAPSHOT — freezes state, computes all totals
// =============================================================================

#[derive(Accounts)]
pub struct SealDepositSnapshot<'info> {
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
        constraint = snapshot.total_stablecoin > 0 @ VaultError::MathOverflow,
    )]
    pub snapshot: Box<Account<'info, DepositSnapshot>>,
}

pub fn seal_deposit_snapshot<'info>(ctx: Context<'info, SealDepositSnapshot>) -> Result<()> {
    // Adds are closed; totals are pinned later by `set_deposit_snapshot_totals`.
    let now = Clock::get()?.unix_timestamp;
    let vault_key = ctx.accounts.vault.key();
    let snapshot = &mut ctx.accounts.snapshot;
    snapshot.sealed = true;
    events::emit_batch_deposit_snapshot_sealed(vault_core::events::BatchDepositSealedPayload {
        vault: vault_key,
        snapshot_id: snapshot.snapshot_id,
        total_stablecoin: snapshot.total_stablecoin,
        proposal_count: snapshot.proposal_count as u64,
        timestamp: now,
    });
    Ok(())
}

// =============================================================================
// 3b. SET DEPOSIT SNAPSHOT TOTALS — bind the batch vToken allocation to the
//     oracle. Splitting this from `seal_deposit_snapshot` lets the authority
//     pick a `total_vtokens_to_mint` after the proposal set is frozen, while
//     the on-chain tolerance check still anchors the result to the oracle.
// =============================================================================

#[derive(Accounts)]
pub struct SetDepositSnapshotTotals<'info> {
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
        has_one = vault,
        constraint = snapshot.sealed @ VaultError::Unauthorized,
        constraint = !snapshot.priced @ VaultError::ProposalAlreadyProcessed,
    )]
    pub snapshot: Box<Account<'info, DepositSnapshot>>,
}

pub fn set_deposit_snapshot_totals<'info>(
    ctx: Context<'info, SetDepositSnapshotTotals<'info>>,
    total_vtokens_to_mint: u64,
) -> Result<()> {
    require!(total_vtokens_to_mint > 0, VaultError::MathOverflow);
    let now = Clock::get()?.unix_timestamp;
    let vault_key = ctx.accounts.vault.key();
    let snapshot_total_stablecoin = ctx.accounts.snapshot.total_stablecoin;

    let (total_entry_fee, implied_price) = {
        let vault = ctx.accounts.vault.load()?;
        let (investor_net, total_entry_fee) = vault.compute_entry_fee(snapshot_total_stablecoin)?;
        let implied_price = Vault::derive_vtoken_price(investor_net, total_vtokens_to_mint)?;
        let oracle_price = vault.get_vtoken_price_in_stablecoin(ctx.remaining_accounts)?;
        vault.check_price_tolerance(implied_price, oracle_price)?;
        (total_entry_fee, implied_price)
    };

    let snapshot = &mut ctx.accounts.snapshot;
    snapshot.vtoken_price = implied_price;
    snapshot.total_vtokens_to_mint = total_vtokens_to_mint;
    snapshot.total_entry_fee = total_entry_fee;
    snapshot.priced = true;

    events::emit_batch_deposit_snapshot_priced(
        vault_core::events::BatchDepositSnapshotPricedPayload {
            vault: vault_key,
            snapshot_id: snapshot.snapshot_id,
            vtoken_price: implied_price,
            total_vtokens_to_mint,
            total_entry_fee,
            timestamp: now,
        },
    );

    Ok(())
}

// =============================================================================
// 4. SETTLE FROM DEPOSIT SNAPSHOT — distributes proportional vTokens per proposal
//
// Settles only the un-netted remainder (`stablecoin_amount - netted_stablecoin`), so a
// proposal partially crossed via offset_deposit_redemption after being added to
// the snapshot is not double-counted. A proposal that is *fully* netted becomes
// `Settled` and can no longer be settled here; such a snapshot must be closed
// via `discard_deposit_snapshot` rather than `finalize_deposit_snapshot`, since
// `settled_count` cannot reach `proposal_count`.
// =============================================================================

#[derive(Accounts)]
pub struct SettleFromDepositSnapshot<'info> {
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
        constraint = snapshot.sealed @ VaultError::Unauthorized,
        constraint = snapshot.priced @ VaultError::SnapshotNotPriced,
        // Never settle more proposals than were registered in the snapshot.
        // Without this an authority could settle arbitrary pending proposals
        // of the vault and overshoot `proposal_count`, which would also DoS
        // `finalize_deposit_snapshot` (it requires settled == proposal_count).
        constraint = snapshot.settled_count < snapshot.proposal_count @ VaultError::SnapshotFullySettled,
    )]
    pub snapshot: Box<Account<'info, DepositSnapshot>>,

    #[account(
        mut,
        has_one = vault,
        has_one = investor,
        constraint = proposal.status == ProposalStatus::Pending @ VaultError::ProposalAlreadyProcessed,
        // The proposal must have been registered in this exact snapshot.
        constraint = proposal.snapshot_id == Some(snapshot.snapshot_id) @ VaultError::ProposalNotInSnapshot,
    )]
    pub proposal: Box<Account<'info, InvestmentProposal>>,

    /// CHECK: Validated via proposal's has_one = investor constraint
    pub investor: UncheckedAccount<'info>,

    #[account(
        mut,
        token::mint = vtoken_mint,
        token::authority = investor,
        token::token_program = token_program
    )]
    pub investor_vtoken: Box<Account<'info, TokenAccount>>,

    #[account(mut, address = vault.load()?.stablecoin_vault)]
    pub stablecoin_vault: Box<Account<'info, TokenAccount>>,

    #[account(address = vault.load()?.stablecoin_mint)]
    pub stablecoin_mint: Box<Account<'info, Mint>>,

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
}

pub fn settle_from_deposit_snapshot(ctx: Context<SettleFromDepositSnapshot>) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    // Settle only the portion not already crossed via offset_deposit_redemption.
    // The netted portion was already minted/fee-charged and its
    // pending_deposit + inbound-volume were reduced during the match, so
    // settling the full `stablecoin_amount` here would double-count it.
    let stablecoin_amount = ctx
        .accounts
        .proposal
        .stablecoin_amount
        .checked_sub(ctx.accounts.proposal.netted_stablecoin)
        .ok_or(VaultError::MathOverflow)?;
    let snapshot = &ctx.accounts.snapshot;

    // 1. Compute this proposal's proportional share from batch totals.
    //    Drop the load borrow before the CPIs below — they pass
    //    `vault.to_account_info()` and the SBF runtime mut-borrows it during
    //    invoke; an active `Ref<Vault>` would collide with AccountBorrowFailed.
    let (deposit, vault_id, vault_bump) = {
        let vault = ctx.accounts.vault.load()?;
        let deposit = vault.compute_proportional_deposit(
            snapshot.total_vtokens_to_mint,
            snapshot.total_entry_fee,
            snapshot.total_stablecoin,
            stablecoin_amount,
        )?;
        (deposit, vault.vault_id, vault.bump)
    };

    let seeds = token_ops::vault_signer_seeds(vault_id, vault_bump);
    let signer_seeds: &[&[&[u8]]] = &[&[&seeds[0], &seeds[1], &seeds[2]]];

    // 2. Mint proportional vTokens to investor
    token_ops::mint_vtokens(
        &ctx.accounts.vtoken_mint,
        &ctx.accounts.investor_vtoken,
        &ctx.accounts.token_program,
        &ctx.accounts.vault,
        deposit.investor_vtokens,
        signer_seeds,
    )?;

    // 4. Release this proposal's escrowed entry fee to the recipient. Snapshot
    //    proposals are never netted (enforced in add_to_deposit_snapshot), so
    //    the full escrowed fee is released here. The proportional
    //    `deposit.entry_fee_share` remains only as informational batch output.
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

    // 5. Update snapshot progress
    let snapshot = &mut ctx.accounts.snapshot;
    snapshot.settled_stablecoin = snapshot
        .settled_stablecoin
        .checked_add(stablecoin_amount)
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

    // 6. Update vault state
    {
        let mut vault = ctx.accounts.vault.load_mut()?;
        vault.sub_pending_deposit(stablecoin_amount)?;
        vault.close_outstanding_inbound(stablecoin_amount)?;
    }

    // 7. Mark proposal settled
    ctx.accounts.proposal.status = ProposalStatus::Settled;
    ctx.accounts.proposal.updated_at = now;

    events::emit_investment_settled(vault_core::events::InvestmentSettledPayload {
        vault: ctx.accounts.vault.key(),
        investor: ctx.accounts.investor.key(),
        proposal_id: ctx.accounts.proposal.proposal_id,
        stablecoin_amount,
        vtokens_minted: deposit.investor_vtokens,
        vtoken_price: snapshot.vtoken_price,
        fee_profit: entry_fee,
        timestamp: now,
    });

    Ok(())
}

// =============================================================================
// 5. FINALIZE DEPOSIT SNAPSHOT — closes snapshot PDA
// =============================================================================

#[derive(Accounts)]
pub struct FinalizeDepositSnapshot<'info> {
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
    pub snapshot: Box<Account<'info, DepositSnapshot>>,
}

pub fn finalize_deposit_snapshot(ctx: Context<FinalizeDepositSnapshot>) -> Result<()> {
    let snapshot = &ctx.accounts.snapshot;

    events::emit_batch_deposit_finalized(
        ctx.accounts.vault.key(),
        snapshot.snapshot_id,
        snapshot.total_stablecoin,
        snapshot.settled_count as u64,
        Clock::get()?.unix_timestamp,
    );

    Ok(())
}

// =============================================================================
// 6. DISCARD SNAPSHOT — close an audit-only deposit snapshot. Used when the
//    batch was handled via offset_deposit_redemption + per-proposal settlement
//    instead of settle_from_deposit_snapshot, so the snapshot is a pure audit
//    artifact and vault counters were updated through the per-proposal path.
//    Requires `resolved_count == proposal_count`, so a snapshot with
//    still-Pending members cannot be discarded.
// =============================================================================

#[derive(Accounts)]
pub struct DiscardDepositSnapshot<'info> {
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
    pub snapshot: Box<Account<'info, DepositSnapshot>>,
}

pub fn discard_deposit_snapshot(ctx: Context<DiscardDepositSnapshot>) -> Result<()> {
    let snapshot = &ctx.accounts.snapshot;

    events::emit_deposit_snapshot_discarded(
        ctx.accounts.vault.key(),
        snapshot.snapshot_id,
        snapshot.total_stablecoin,
        snapshot.proposal_count as u64,
        snapshot.resolved_count as u64,
        Clock::get()?.unix_timestamp,
    );

    Ok(())
}
