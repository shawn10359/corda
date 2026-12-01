//! Direct crossing between a deposit proposal and a redemption proposal.
//!
//! Instead of selling external assets for the redemption and deploying fresh
//! capital for a concurrent subscription, this instruction crosses the on-chain
//! stablecoin and escrowed vTokens already held by the vault.
//!
//! Economic semantics:
//! - Depositor contributes `stablecoin_amount` (drawn from their `pending_deposit`).
//! - At the vtoken price provided by the price oracle, this corresponds to
//!   `vtoken_count` vTokens.
//! - The depositor receives the post-entry-fee vToken amount from escrow.
//! - The entry-fee vToken amount is burned from escrow.
//! - The redeemer receives post-exit-fee stablecoin from `stablecoin_vault`.
//! - The fee recipient receives entry plus exit fees in stablecoin.
//! - Either remaining vTokens or stablecoin are left standing for generic settlement.
//! - The usual entry/exit fees apply to this transaction - it is purely an
//!   internal shortcut to make settlement more efficient, without observable
//!   difference in the settlement to the customers.

use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};

use crate::errors::VaultError;
use crate::events;
use crate::state::{
    DepositSnapshot, InvestmentProposal, ProposalStatus, RedemptionProposal, RedemptionSnapshot,
    Vault,
};
use crate::token_ops;

#[derive(Accounts)]
pub struct OffsetDepositRedemption<'info> {
    #[account(
        mut,
        constraint = vault.load()?.authority == authority.key() @ VaultError::Unauthorized,
        constraint = vault.load()?.vault_active() @ VaultError::VaultFrozen,
        constraint = vault.load()?.deposits_open() @ VaultError::DepositsPaused,
        constraint = vault.load()?.redemptions_open() @ VaultError::RedemptionsPaused,
    )]
    pub vault: AccountLoader<'info, Vault>,

    #[account(mut)]
    pub authority: Signer<'info>,

    #[account(
        mut,
        has_one = vault,
        constraint = deposit_proposal.status == ProposalStatus::Pending @ VaultError::ProposalAlreadyProcessed,
    )]
    pub deposit_proposal: Box<Account<'info, InvestmentProposal>>,

    #[account(
        mut,
        has_one = vault,
        constraint = redemption_proposal.status == ProposalStatus::Pending @ VaultError::ProposalAlreadyProcessed,
    )]
    pub redemption_proposal: Box<Account<'info, RedemptionProposal>>,

    /// CHECK: validated via deposit_proposal's has_one-style check below
    #[account(address = deposit_proposal.investor)]
    pub depositor: UncheckedAccount<'info>,

    /// CHECK: validated via redemption_proposal's has_one-style check below
    #[account(address = redemption_proposal.investor)]
    pub redeemer: UncheckedAccount<'info>,

    /// Depositor receives offset vTokens here.
    #[account(
        mut,
        token::mint = vtoken_mint,
        token::authority = depositor,
        token::token_program = token_program,
    )]
    pub depositor_vtoken: Box<Account<'info, TokenAccount>>,

    /// Redeemer receives stablecoin payout here.
    #[account(
        mut,
        token::mint = stablecoin_mint,
        token::authority = redeemer,
        token::token_program = token_program,
    )]
    pub redeemer_stablecoin: Box<Account<'info, TokenAccount>>,

    /// Fee recipient — pinned to the vault's `fee_recipient` field.
    #[account(
        mut,
        address = vault.load()?.fee_recipient,
        token::mint = stablecoin_mint,
        token::token_program = token_program,
    )]
    pub fee_recipient: Box<Account<'info, TokenAccount>>,

    /// Vault stablecoin — pays the redeemer's offset portion.
    #[account(mut, address = vault.load()?.stablecoin_vault)]
    pub stablecoin_vault: Box<Account<'info, TokenAccount>>,

    /// Vault's fee-escrow account — holds the deposit's entry fee. The offset
    /// portion is moved into `stablecoin_vault` here so the crossing funds the entry
    /// fee exactly as it would in the offramp→settle path.
    #[account(
        mut,
        seeds = [Vault::FEE_ESCROW_SEED, vault.key().as_ref()],
        bump,
        token::mint = stablecoin_mint,
        token::token_program = token_program,
    )]
    pub fee_escrow: Box<Account<'info, TokenAccount>>,

    /// vToken escrow — source of vTokens for the depositor.
    #[account(mut, address = vault.load()?.vtoken_vault)]
    pub vtoken_vault: Box<Account<'info, TokenAccount>>,

    #[account(address = vault.load()?.stablecoin_mint)]
    pub stablecoin_mint: Box<Account<'info, Mint>>,

    #[account(mut, address = vault.load()?.vtoken_mint)]
    pub vtoken_mint: Box<Account<'info, Mint>>,

    pub token_program: Program<'info, Token>,

    /// Deposit-side snapshot: required when the deposit is a member (prices the
    /// match and takes the `resolved_count` bump on full netting); otherwise an
    /// optional price override.
    #[account(mut, has_one = vault)]
    pub deposit_snapshot: Option<Box<Account<'info, crate::state::DepositSnapshot>>>,

    /// Redemption-side snapshot: required when the redemption is a member; takes
    /// the `resolved_count` bump on full match. `None` otherwise.
    #[account(mut, has_one = vault)]
    pub redemption_snapshot: Option<Box<Account<'info, RedemptionSnapshot>>>,
}

pub fn offset_deposit_redemption<'info>(
    ctx: Context<'info, OffsetDepositRedemption<'info>>,
    stablecoin_amount: u64,
) -> Result<()> {
    let clock = Clock::get()?;
    let now = clock.unix_timestamp;

    require!(stablecoin_amount > 0, VaultError::MathOverflow);

    // A member proposal must be offset with its own snapshot present (verified
    // here) so the terminal bump below can't be dodged. Ids captured for use
    // after the proposal PDAs are (potentially) closed.
    let deposit_snapshot_id = ctx.accounts.deposit_proposal.snapshot_id;
    let redemption_snapshot_id = ctx.accounts.redemption_proposal.snapshot_id;
    if let Some(sid) = deposit_snapshot_id {
        let snap = ctx
            .accounts
            .deposit_snapshot
            .as_ref()
            .ok_or(VaultError::ProposalNotInSnapshot)?;
        require!(snap.snapshot_id == sid, VaultError::ProposalNotInSnapshot);
    }
    if let Some(sid) = redemption_snapshot_id {
        let snap = ctx
            .accounts
            .redemption_snapshot
            .as_ref()
            .ok_or(VaultError::ProposalNotInSnapshot)?;
        require!(snap.snapshot_id == sid, VaultError::ProposalNotInSnapshot);
    }

    // Deposit-side remaining capacity.
    let deposit_remaining = ctx
        .accounts
        .deposit_proposal
        .stablecoin_amount
        .checked_sub(ctx.accounts.deposit_proposal.netted_stablecoin)
        .ok_or(VaultError::MathOverflow)?;
    require!(
        stablecoin_amount <= deposit_remaining,
        VaultError::NetAmountExceedsRemaining
    );

    // Snapshot the price + fee + signer-seed inputs we need from the vault now,
    // before the long stretch of CPI calls below. Keeping the AccountLoader
    // borrow scoped to this block avoids "already borrowed" runtime panics
    // when the same vault `AccountInfo` is passed into CPIs as authority.
    let vault_key = ctx.accounts.vault.key();
    let (price, settlement, redeemer_net_stablecoin, exit_fee, vault_id, vault_bump) = {
        let vault = ctx.accounts.vault.load()?;
        let price = resolve_price(
            vault_key,
            &vault,
            ctx.accounts.deposit_snapshot.as_deref(),
            ctx.remaining_accounts,
        )?;
        let settlement = vault.compute_investment_settlement(stablecoin_amount, price)?;
        let (redeemer_net_stablecoin, exit_fee) = vault.compute_exit_fee(stablecoin_amount)?;
        (
            price,
            settlement,
            redeemer_net_stablecoin,
            exit_fee,
            vault.vault_id,
            vault.bump,
        )
    };
    let vtoken_count_gross = Vault::stablecoin_to_vtokens(stablecoin_amount, price)?;
    require!(vtoken_count_gross > 0, VaultError::MathOverflow);

    // Redemption-side remaining capacity (in vTokens).
    let redemption_remaining = ctx
        .accounts
        .redemption_proposal
        .vtoken_amount
        .checked_sub(ctx.accounts.redemption_proposal.offset_vtokens)
        .ok_or(VaultError::MathOverflow)?;
    require!(
        vtoken_count_gross <= redemption_remaining,
        VaultError::NetAmountExceedsRemaining
    );

    // Apply entry/exit fees on the offset portion so the fund collects the
    // same revenue whether a trade is offset or settled via the normal
    // offramp→settle path.
    let entry_fee = settlement.fee_profit;
    let depositor_vt = settlement.investor_vtokens;
    let total_fee_stablecoin = entry_fee
        .checked_add(exit_fee)
        .ok_or(VaultError::MathOverflow)?;

    let seeds = token_ops::vault_signer_seeds(vault_id, vault_bump);
    let signer_seeds: &[&[&[u8]]] = &[&[&seeds[0], &seeds[1], &seeds[2]]];

    // Entry-fee escrow bookkeeping for this deposit. The offset slice's entry
    // fee is moved from escrow into `stablecoin_vault` so the payouts below fund the
    // entry fee exactly as the offramp→settle path would; residual dust from
    // floor-rounded per-slice fees is swept after the payouts on full netting.
    // Skip the CPI when the vault runs a 0% entry fee (nothing escrowed).
    if entry_fee > 0 {
        token_ops::transfer_stablecoin(
            &ctx.accounts.fee_escrow,
            &ctx.accounts.stablecoin_mint,
            &ctx.accounts.stablecoin_vault,
            &ctx.accounts.token_program,
            &ctx.accounts.vault,
            entry_fee,
            signer_seeds,
        )?;
    }

    // Redemption side: burn the redeemer's escrowed vTokens for the offset
    // portion. This is a primary-market burn against the fund's AUM, not a
    // transfer to the depositor's wallet.
    token_ops::burn_vtokens(
        &ctx.accounts.vtoken_vault,
        &ctx.accounts.vtoken_mint,
        &ctx.accounts.token_program,
        &ctx.accounts.vault,
        vtoken_count_gross,
        signer_seeds,
    )?;

    // Deposit side: mint fresh vTokens to the depositor for their net share.
    // Net supply change (`-vtoken_count_gross + depositor_vt`) matches what
    // a standalone settle_redemption + settle_investment pair would
    // produce at the same price.
    token_ops::mint_vtokens(
        &ctx.accounts.vtoken_mint,
        &ctx.accounts.depositor_vtoken,
        &ctx.accounts.token_program,
        &ctx.accounts.vault,
        depositor_vt,
        signer_seeds,
    )?;

    // stablecoin: vault → redeemer (post-exit-fee amount).
    token_ops::transfer_stablecoin(
        &ctx.accounts.stablecoin_vault,
        &ctx.accounts.stablecoin_mint,
        &ctx.accounts.redeemer_stablecoin,
        &ctx.accounts.token_program,
        &ctx.accounts.vault,
        redeemer_net_stablecoin,
        signer_seeds,
    )?;

    // Combined entry + exit fee to fee recipient. The entry portion was just
    // funded from escrow into stablecoin_vault above; the exit portion is backed by
    // the redemption side.
    if total_fee_stablecoin > 0 {
        token_ops::transfer_stablecoin(
            &ctx.accounts.stablecoin_vault,
            &ctx.accounts.stablecoin_mint,
            &ctx.accounts.fee_recipient,
            &ctx.accounts.token_program,
            &ctx.accounts.vault,
            total_fee_stablecoin,
            signer_seeds,
        )?;
    }

    // On full netting, sweep any residual escrowed entry fee (floor-rounding
    // dust across slices) to the fee recipient so this proposal's escrow zeroes.
    // Skip the CPI when there is no residual — a zero-amount transfer is pure
    // overhead, and the common single-full-match case leaves no rounding dust.
    let entry_fee_paid_before = ctx.accounts.deposit_proposal.entry_fee_paid;
    let deposit_entry_fee_total = ctx.accounts.deposit_proposal.entry_fee;
    let deposit_fully_netted = stablecoin_amount == deposit_remaining;
    if deposit_fully_netted {
        let residual_fee = deposit_entry_fee_total
            .checked_sub(
                entry_fee_paid_before
                    .checked_add(entry_fee)
                    .ok_or(VaultError::MathOverflow)?,
            )
            .ok_or(VaultError::MathOverflow)?;
        if residual_fee > 0 {
            token_ops::transfer_stablecoin(
                &ctx.accounts.fee_escrow,
                &ctx.accounts.stablecoin_mint,
                &ctx.accounts.fee_recipient,
                &ctx.accounts.token_program,
                &ctx.accounts.vault,
                residual_fee,
                signer_seeds,
            )?;
        }
    }

    // Update proposal counters.
    let deposit_proposal = &mut ctx.accounts.deposit_proposal;
    deposit_proposal.netted_stablecoin = deposit_proposal
        .netted_stablecoin
        .checked_add(stablecoin_amount)
        .ok_or(VaultError::MathOverflow)?;
    deposit_proposal.updated_at = now;
    deposit_proposal.entry_fee_paid = if deposit_fully_netted {
        deposit_entry_fee_total
    } else {
        entry_fee_paid_before
            .checked_add(entry_fee)
            .ok_or(VaultError::MathOverflow)?
    };
    if deposit_fully_netted {
        deposit_proposal.status = ProposalStatus::Settled;
    }

    let redemption_proposal = &mut ctx.accounts.redemption_proposal;
    redemption_proposal.offset_vtokens = redemption_proposal
        .offset_vtokens
        .checked_add(vtoken_count_gross)
        .ok_or(VaultError::MathOverflow)?;
    redemption_proposal.updated_at = now;
    let redemption_fully_offset =
        redemption_proposal.offset_vtokens == redemption_proposal.vtoken_amount;
    let redemption_proposal_id = redemption_proposal.proposal_id;

    let redemption_expected_outbound = redemption_proposal.expected_stablecoin_amount;

    // Update vault aggregate state.
    {
        let mut vault = ctx.accounts.vault.load_mut()?;

        // Deposit side: the offset portion is "settled" — drop pending_deposit
        // and reduce outstanding-inbound volume. Close the tx only if fully netted.
        vault.sub_pending_deposit(stablecoin_amount)?;
        vault.reduce_outstanding_inbound_volume(stablecoin_amount)?;
        if deposit_fully_netted {
            vault.outstanding_inbound_tx_count = vault
                .outstanding_inbound_tx_count
                .checked_sub(1)
                .ok_or(VaultError::MathOverflow)?;
        }

        // Redemption side: vTokens left escrow, so reduce vtoken_to_redeem by the
        // full gross amount (both the amount transferred to depositor AND the
        // burned exit-fee portion came out of escrow).
        vault.sub_vtoken_to_redeem(vtoken_count_gross)?;

        // Outstanding outbound: reduce by the offset stablecoin (what was expected out).
        // If fully offset, also close the tx count.
        let outbound_decrement =
            stablecoin_amount.min(vault.outstanding_outbound_volume_stablecoin);
        vault.outstanding_outbound_volume_stablecoin = vault
            .outstanding_outbound_volume_stablecoin
            .checked_sub(outbound_decrement)
            .ok_or(VaultError::MathOverflow)?;
        if redemption_fully_offset {
            vault.outstanding_outbound_tx_count = vault
                .outstanding_outbound_tx_count
                .checked_sub(1)
                .ok_or(VaultError::MathOverflow)?;
        }

        vault.record_last_outbound(now, stablecoin_amount);
    }

    // Bump resolved_count only on the fully-terminal transition of each side; a
    // partial match stays Pending and is counted later by its settle path.
    if deposit_fully_netted {
        if let Some(_sid) = deposit_snapshot_id {
            let snap = ctx
                .accounts
                .deposit_snapshot
                .as_mut()
                .ok_or(VaultError::ProposalNotInSnapshot)?;
            snap.resolved_count = snap
                .resolved_count
                .checked_add(1)
                .ok_or(VaultError::MathOverflow)?;
        }
    }
    if redemption_fully_offset {
        if let Some(_sid) = redemption_snapshot_id {
            let snap = ctx
                .accounts
                .redemption_snapshot
                .as_mut()
                .ok_or(VaultError::ProposalNotInSnapshot)?;
            snap.resolved_count = snap
                .resolved_count
                .checked_add(1)
                .ok_or(VaultError::MathOverflow)?;
        }
    }

    let deposit_proposal_id = ctx.accounts.deposit_proposal.proposal_id;
    events::emit_deposit_redemption_offset(
        vault_key,
        ctx.accounts.depositor.key(),
        ctx.accounts.redeemer.key(),
        deposit_proposal_id,
        redemption_proposal_id,
        stablecoin_amount,
        vtoken_count_gross,
        vtoken_count_gross,
        depositor_vt,
        redeemer_net_stablecoin,
        entry_fee,
        exit_fee,
        price,
        deposit_fully_netted,
        redemption_fully_offset,
        now,
    );

    // Close the redemption proposal PDA when fully offset — its job is done
    // and `settle_redemption` can't reach it (requires remaining_vtokens > 0).
    // Rent goes to the curator, matching the close-on-settle pattern.
    if redemption_fully_offset {
        ctx.accounts
            .redemption_proposal
            .close(ctx.accounts.authority.to_account_info())?;
    }

    // Mark `_` to quiet unused-expected warning (reads above retained for clarity).
    let _ = redemption_expected_outbound;

    Ok(())
}

/// Resolve the vToken price for a match or settle call.
///
/// If a sealed `DepositSnapshot` is provided and belongs to `vault`, returns
/// its frozen price — pinning the operation to the cycle anchor even if
/// the vtoken price changed between seal and execute. Otherwise returns
/// the live price from the oracle.
///
/// Caller passes a `&Vault` that they obtained via `AccountLoader::load()`,
/// keeping the borrow scoped to the snapshot resolution. We can't take the
/// `AccountLoader` here because callers already hold the scoped `Vault`
/// borrow needed to access oracle configuration.
pub(crate) fn resolve_price<'c: 'info, 'info>(
    vault_key: Pubkey,
    vault: &Vault,
    snapshot: Option<&Account<'info, DepositSnapshot>>,
    remaining_accounts: &'c [AccountInfo<'info>],
) -> Result<u64> {
    if let Some(snap) = snapshot {
        require!(snap.vault == vault_key, VaultError::Unauthorized);
        require!(snap.sealed, VaultError::Unauthorized);
        require!(snap.vtoken_price > 0, VaultError::InvalidNav);
        Ok(snap.vtoken_price)
    } else {
        let price = vault.get_vtoken_price_in_stablecoin(remaining_accounts)?;
        require!(price > 0, VaultError::InvalidNav);
        Ok(price)
    }
}
