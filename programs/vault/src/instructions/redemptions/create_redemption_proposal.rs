use crate::attestation::{verify_attestation, AttestationVerification, AttestationWitness};
use crate::errors::VaultError;
use crate::events;
use crate::state::{ProposalStatus, RedemptionProposal, Vault, VaultWhitelistEntry};
use anchor_lang::prelude::*;
use anchor_spl::token::{transfer_checked, Mint, Token, TokenAccount, TransferChecked};
use vault_core::attestation::AttestationAction;

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct CreateRedemptionParams {
    pub vtoken_amount: u64,
    pub proposal_id: u64,
    pub attestation_witness: AttestationWitness,
}

#[derive(Accounts)]
#[instruction(params: CreateRedemptionParams)]
pub struct CreateRedemptionProposal<'info> {
    #[account(
        mut,
        constraint = vault.load()?.vault_active() @ VaultError::VaultFrozen,
        constraint = !vault.load()?.is_redemptions_paused() @ VaultError::RedemptionsPaused,
    )]
    pub vault: AccountLoader<'info, Vault>,

    #[account(
        init,
        payer = payer,
        space = RedemptionProposal::DISCRIMINATOR.len() + RedemptionProposal::INIT_SPACE,
        seeds = [
            RedemptionProposal::SEED_PREFIX,
            vault.key().as_ref(),
            investor.key().as_ref(),
            params.proposal_id.to_le_bytes().as_ref()
        ],
        bump
    )]
    pub proposal: Box<Account<'info, RedemptionProposal>>,

    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(mut)]
    pub investor: Signer<'info>,

    /// vToken mint (read-only — no longer burning)
    #[account(
        address = vault.load()?.vtoken_mint
    )]
    pub vtoken_mint: Account<'info, Mint>,

    /// Investor's vToken account - tokens will be locked (transferred to escrow)
    #[account(
        mut,
        token::mint = vtoken_mint,
        token::authority = investor,
        token::token_program = token_program,
        constraint = investor_vtoken.amount >= params.vtoken_amount @ VaultError::InsufficientBalance
    )]
    pub investor_vtoken: Box<Account<'info, TokenAccount>>,

    /// Vault's vToken escrow account for locked vTokens
    #[account(
        mut,
        address = vault.load()?.vtoken_vault
    )]
    pub vtoken_vault: Box<Account<'info, TokenAccount>>,

    /// Vault's stablecoin token account
    #[account(
        address = vault.load()?.stablecoin_vault
    )]
    pub stablecoin_vault: Box<Account<'info, TokenAccount>>,

    /// Whitelist entry for the investor — its existence is the whitelist signal.
    /// The `owner` constraint maps the missing-PDA case to `NotWhitelisted`.
    #[account(
        seeds = [
            VaultWhitelistEntry::SEED_PREFIX,
            vtoken_mint.key().as_ref(),
            investor.key().as_ref()
        ],
        bump = whitelist_entry.bump,
        owner = crate::ID @ VaultError::NotWhitelisted,
    )]
    pub whitelist_entry: Box<Account<'info, VaultWhitelistEntry>>,

    /// CHECK: Instructions sysvar used to verify Ed25519 attestation.
    #[account(address = solana_instructions_sysvar::ID)]
    pub instructions_sysvar: UncheckedAccount<'info>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

pub fn create_redemption_proposal(
    ctx: Context<CreateRedemptionProposal>,
    params: CreateRedemptionParams,
) -> Result<()> {
    // Validate minimum redemption amount
    require!(params.vtoken_amount > 0, VaultError::BelowMinimumInvestment);

    let clock = Clock::get()?;
    let now = clock.unix_timestamp;
    let vault_key = ctx.accounts.vault.key();

    let nav = {
        let vault = ctx.accounts.vault.load()?;
        verify_attestation(AttestationVerification {
            instructions_sysvar: &ctx.accounts.instructions_sysvar.to_account_info(),
            vault_key,
            vault: &vault,
            investor: ctx.accounts.investor.key(),
            action: AttestationAction::Redemption,
            amount: params.vtoken_amount,
            request_id: params.proposal_id,
            now_unix: now,
            witness: params.attestation_witness,
        })?;
        vault.get_vtoken_price_in_stablecoin(ctx.remaining_accounts)?
    };
    require!(nav > 0, VaultError::InvalidNav);

    // Track outstanding outbound volume in stablecoin at creation-time NAV.
    let expected_stablecoin_amount = Vault::vtokens_to_stablecoin(params.vtoken_amount, nav)?;

    // Initialize proposal
    let proposal = &mut ctx.accounts.proposal;
    proposal.bump = ctx.bumps.proposal;
    proposal.vault = vault_key;
    proposal.investor = ctx.accounts.investor.key();
    proposal.vtoken_amount = params.vtoken_amount;
    proposal.expected_stablecoin_amount = expected_stablecoin_amount;
    proposal.created_at = clock.unix_timestamp;
    proposal.updated_at = clock.unix_timestamp;
    proposal.status = ProposalStatus::Pending;
    proposal.proposal_id = params.proposal_id;
    proposal.offset_vtokens = 0;
    proposal.snapshot_id = None;

    // Transfer vTokens from investor to vault escrow (lock, not burn)
    let vtoken_decimals = ctx.accounts.vtoken_mint.decimals;
    transfer_checked(
        CpiContext::new(
            ctx.accounts.token_program.key(),
            TransferChecked {
                from: ctx.accounts.investor_vtoken.to_account_info(),
                mint: ctx.accounts.vtoken_mint.to_account_info(),
                to: ctx.accounts.vtoken_vault.to_account_info(),
                authority: ctx.accounts.investor.to_account_info(),
            },
        ),
        params.vtoken_amount,
        vtoken_decimals,
    )?;

    // Update vault state
    {
        let mut vault = ctx.accounts.vault.load_mut()?;
        vault.add_vtoken_to_redeem(params.vtoken_amount)?;
        vault.open_outstanding_outbound(expected_stablecoin_amount)?;
    }

    events::emit_redemption_created(
        vault_key,
        ctx.accounts.investor.key(),
        params.proposal_id,
        params.vtoken_amount,
        expected_stablecoin_amount,
        now,
    );

    Ok(())
}
