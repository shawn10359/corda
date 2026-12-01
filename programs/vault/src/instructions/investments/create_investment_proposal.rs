use crate::attestation::{verify_attestation, AttestationVerification, AttestationWitness};
use crate::errors::VaultError;
use crate::events;
use crate::state::{InvestmentProposal, ProposalStatus, Vault, VaultWhitelistEntry};
use anchor_lang::prelude::*;
use anchor_spl::token::{transfer_checked, Mint, Token, TokenAccount, TransferChecked};
use vault_core::attestation::AttestationAction;

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct CreateProposalParams {
    pub stablecoin_amount: u64,
    pub proposal_id: u64,
    pub attestation_witness: AttestationWitness,
}

#[derive(Accounts)]
#[instruction(params: CreateProposalParams)]
pub struct CreateInvestmentProposal<'info> {
    #[account(
        mut,
        constraint = vault.load()?.vault_active() @ VaultError::VaultFrozen,
        constraint = !vault.load()?.is_deposits_paused() @ VaultError::DepositsPaused,
    )]
    pub vault: AccountLoader<'info, Vault>,

    #[account(
        init,
        payer = payer,
        space = InvestmentProposal::DISCRIMINATOR.len() + InvestmentProposal::INIT_SPACE,
        seeds = [
            InvestmentProposal::SEED_PREFIX,
            vault.key().as_ref(),
            investor.key().as_ref(),
            params.proposal_id.to_le_bytes().as_ref()
        ],
        bump
    )]
    pub proposal: Box<Account<'info, InvestmentProposal>>,

    /// Pays rent for the proposal PDA. For investor-initiated flows this is the
    /// investor themself; for program-signed flows a separate human wallet can
    /// front the rent.
    #[account(mut)]
    pub payer: Signer<'info>,

    #[account(mut)]
    pub investor: Signer<'info>,

    /// Investor's stablecoin token account (source for transfer)
    #[account(
        mut,
        token::mint = stablecoin_mint,
        token::token_program = token_program
    )]
    pub investor_stablecoin: Box<Account<'info, TokenAccount>>,

    /// Vault's stablecoin token account (destination for the net principal)
    #[account(
        mut,
        address = vault.load()?.stablecoin_vault
    )]
    pub stablecoin_vault: Box<Account<'info, TokenAccount>>,

    /// Vault's fee-escrow stablecoin account (destination for the entry fee)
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

    /// vToken mint — used only to seed the whitelist PDA below.
    #[account(address = vault.load()?.vtoken_mint)]
    pub vtoken_mint: Box<Account<'info, Mint>>,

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

pub fn create_investment_proposal(
    ctx: Context<CreateInvestmentProposal>,
    params: CreateProposalParams,
) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    let mut vault = ctx.accounts.vault.load_mut()?;
    let vault_key = ctx.accounts.vault.key();

    verify_attestation(AttestationVerification {
        instructions_sysvar: &ctx.accounts.instructions_sysvar.to_account_info(),
        vault_key,
        vault: &vault,
        investor: ctx.accounts.investor.key(),
        action: AttestationAction::Investment,
        amount: params.stablecoin_amount,
        request_id: params.proposal_id,
        now_unix: now,
        witness: params.attestation_witness,
    })?;

    // Validate minimum investment amount (on the gross deposit)
    require!(
        params.stablecoin_amount >= vault.min_investment,
        VaultError::BelowMinimumInvestment
    );

    // Split the deposit: the entry fee is escrowed immediately (so it can never
    // be offramped by transfer_to_tokenizer), the net principal goes to the
    // vault. The fee is released to fee_recipient on settlement, or refunded to
    // the investor on rejection — see settle_investment / reject_investment.
    let (investor_net, entry_fee) = vault.compute_entry_fee(params.stablecoin_amount)?;

    let proposal = &mut ctx.accounts.proposal;
    proposal.bump = ctx.bumps.proposal;
    proposal.vault = vault_key;
    proposal.investor = ctx.accounts.investor.key();
    proposal.stablecoin_amount = params.stablecoin_amount;
    proposal.created_at = now;
    proposal.updated_at = now;
    proposal.status = ProposalStatus::Pending;
    proposal.proposal_id = params.proposal_id;
    proposal.netted_stablecoin = 0;
    proposal.snapshot_id = None;
    proposal.entry_fee = entry_fee;
    proposal.entry_fee_paid = 0;

    // Transfer net principal from investor to the vault, and the entry fee to
    // the vault's fee-escrow account, at proposal creation.
    let stablecoin_decimals = ctx.accounts.stablecoin_mint.decimals;
    transfer_checked(
        CpiContext::new(
            ctx.accounts.token_program.key(),
            TransferChecked {
                from: ctx.accounts.investor_stablecoin.to_account_info(),
                mint: ctx.accounts.stablecoin_mint.to_account_info(),
                to: ctx.accounts.stablecoin_vault.to_account_info(),
                authority: ctx.accounts.investor.to_account_info(),
            },
        ),
        investor_net,
        stablecoin_decimals,
    )?;
    if entry_fee > 0 {
        transfer_checked(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                TransferChecked {
                    from: ctx.accounts.investor_stablecoin.to_account_info(),
                    mint: ctx.accounts.stablecoin_mint.to_account_info(),
                    to: ctx.accounts.fee_escrow.to_account_info(),
                    authority: ctx.accounts.investor.to_account_info(),
                },
            ),
            entry_fee,
            stablecoin_decimals,
        )?;
    }

    // Track pending deposit stablecoin (gross committed amount).
    vault.add_pending_deposit(params.stablecoin_amount)?;
    vault.record_last_inbound(now, params.stablecoin_amount);
    vault.open_outstanding_inbound(params.stablecoin_amount)?;

    events::emit_deposit_created(
        vault_key,
        ctx.accounts.investor.key(),
        params.proposal_id,
        params.stablecoin_amount,
        now,
    );

    Ok(())
}
