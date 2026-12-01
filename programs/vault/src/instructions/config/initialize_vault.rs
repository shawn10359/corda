use anchor_lang::prelude::*;
use anchor_spl::token::{Mint, Token, TokenAccount};
use oracle_wrapper::state::oracle_wrapper::OracleWrapperConfig;

use crate::errors::VaultError;
use crate::state::{ProtocolConfig, Vault};
use vault_core::constants::*;

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct InitializeVaultParams {
    pub vault_id: u64,
    pub compliance_authority: Pubkey,
    pub min_investment: u64,
    pub entry_fee_bps: u16,
    pub exit_fee_bps: u16,
    /// Max allowed deviation between caller-supplied implied vToken price and
    /// the live oracle price, in basis points. Capped by
    /// `PRICE_TOLERANCE_MAX_BPS`.
    pub price_tolerance_bps: u16,
    pub vtoken_oracle_wrapper_config: Pubkey,
    pub vtoken_feed: Pubkey,
    pub stablecoin_oracle_wrapper_config: Pubkey,
    pub stablecoin_feed: Pubkey,
}

#[derive(Accounts)]
#[instruction(params: InitializeVaultParams)]
pub struct InitializeVault<'info> {
    #[account(
        init,
        payer = payer,
        space = Vault::DISCRIMINATOR.len() + std::mem::size_of::<Vault>(),
        seeds = [Vault::SEED_PREFIX, &params.vault_id.to_le_bytes()],
        bump
    )]
    pub vault: AccountLoader<'info, Vault>,

    /// Funds creation of the vault account. This is separate from the initial
    /// vault authority so the authority key does not need to hold SOL.
    #[account(mut)]
    pub payer: Signer<'info>,

    /// Initial vault authority. Gates every privileged instruction until
    /// `set_authority` rotates the authority (typically to an RBAC-program
    /// PDA). Must match the `init_authority` pinned in `ProtocolConfig`.
    pub authority: Signer<'info>,

    /// Protocol config PDA. Pins who may initialize vaults; bootstrapped by
    /// the program upgrade authority via `initialize_protocol_config`.
    #[account(
        seeds = [ProtocolConfig::SEED_PREFIX],
        bump = config.bump,
        constraint = config.init_authority == authority.key() @ VaultError::Unauthorized,
    )]
    pub config: Account<'info, ProtocolConfig>,

    /// Stablecoin mint — legacy SPL Token, pinned via `mint::token_program`
    /// + the `Program<Token>` constraint on `token_program` below.
    #[account(
        mint::token_program = token_program
    )]
    pub stablecoin_mint: Box<Account<'info, Mint>>,

    /// vToken mint — legacy SPL Token, vault shares.
    #[account(
        mint::token_program = token_program
    )]
    pub vtoken_mint: Box<Account<'info, Mint>>,

    /// Vault's stablecoin token account
    #[account(
        token::mint = stablecoin_mint,
        token::authority = vault,
        token::token_program = token_program
    )]
    pub stablecoin_vault: Box<Account<'info, TokenAccount>>,

    /// Vault's vToken escrow token account for locked vTokens awaiting redemption
    #[account(
        token::mint = vtoken_mint,
        token::authority = vault,
        token::token_program = token_program
    )]
    pub vtoken_vault: Box<Account<'info, TokenAccount>>,

    /// Pinned fee recipient token account — receives entry/exit fees at
    /// every settlement. Validated by on-chain `address = vault.load()?.fee_recipient`
    /// in every settle instruction.
    #[account(
        token::mint = stablecoin_mint,
        token::token_program = token_program,
    )]
    pub fee_recipient: Box<Account<'info, TokenAccount>>,

    /// Pinned offramp destination token account where
    /// `transfer_to_tokenizer` moves vault stablecoin.
    #[account(
        token::mint = stablecoin_mint,
        token::token_program = token_program,
    )]
    pub offramp_destination: Box<Account<'info, TokenAccount>>,

    /// vToken price oracle config. Address-pinned to
    /// `params.vtoken_oracle_wrapper_config`; validated in the handler as an
    /// `oracle_wrapper::OracleWrapper` (owner + discriminator) whose
    /// `price_feed` is `params.vtoken_feed`.
    /// CHECK: validated in `initialize_vault`.
    #[account(
        address = params.vtoken_oracle_wrapper_config @ VaultError::InvalidOracleConfig,
        constraint = vtoken_oracle_config.price_feed == params.vtoken_feed @ VaultError::InvalidOracleConfig,
     )]
    pub vtoken_oracle_config: Box<Account<'info, OracleWrapperConfig>>,

    /// stablecoin price oracle config — same validation, against
    /// `params.stablecoin_oracle_wrapper_config` / `params.stablecoin_feed`.
    /// CHECK: validated in `initialize_vault`.
    #[account(
        address = params.stablecoin_oracle_wrapper_config @ VaultError::InvalidOracleConfig,
        constraint = stablecoin_oracle_config.price_feed == params.stablecoin_feed @ VaultError::InvalidOracleConfig,
    )]
    pub stablecoin_oracle_config: Box<Account<'info, OracleWrapperConfig>>,

    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

// The vault's fee-escrow PDA (`["fee_escrow", vault]`) is created by a separate
// `initialize_fee_escrow` instruction rather than here. In `initialize_vault`
// the `vault` account is created via `init`, and the Solana client codegen
// can't derive a PDA whose seed references a not-yet-supplied `vault`; splitting
// it out lets the seed resolve against a caller-supplied `vault`.

pub fn initialize_vault(
    ctx: Context<InitializeVault>,
    params: InitializeVaultParams,
) -> Result<()> {
    require!(
        params.entry_fee_bps <= ENTRY_FEE_MAX_BPS,
        VaultError::InvalidFeeConfiguration
    );
    require!(
        params.exit_fee_bps <= EXIT_FEE_MAX_BPS,
        VaultError::InvalidFeeConfiguration
    );
    require!(
        params.price_tolerance_bps <= PRICE_TOLERANCE_MAX_BPS,
        VaultError::InvalidFeeConfiguration
    );
    require!(
        params.compliance_authority != Pubkey::default(),
        VaultError::ComplianceAuthorityNotConfigured
    );

    // Protocol precision assumptions require stablecoin to have exactly 6 decimals.
    require!(
        ctx.accounts.stablecoin_mint.decimals == STABLECOIN_DECIMALS,
        VaultError::InvalidStablecoinMintDecimals
    );

    // The same assumption binds the vToken mint: `stablecoin_to_vtokens` scales only
    // by `PRICE_PRECISION`, so a vToken mint with different decimals would
    // mis-issue shares by a factor of ten per decimal on every settlement.
    require!(
        ctx.accounts.vtoken_mint.decimals == VTOKEN_DECIMALS,
        VaultError::InvalidVtokenMintDecimals
    );

    let vault_key = ctx.accounts.vault.key();

    require!(
        ctx.accounts.vtoken_mint.mint_authority.contains(&vault_key),
        VaultError::InvalidVtokenMintAuthority
    );

    require!(
        ctx.accounts
            .vtoken_mint
            .freeze_authority
            .contains(&vault_key),
        VaultError::InvalidVtokenFreezeAuthority
    );

    // Zero-copy accounts created via `init` start out zeroed, so we only need
    // to write the fields whose initial value differs from zero.
    {
        let mut vault = ctx.accounts.vault.load_init()?;
        vault.bump = ctx.bumps.vault;
        vault.vault_id = params.vault_id;
        vault.authority = ctx.accounts.authority.key();
        vault.compliance_authority = params.compliance_authority;
        vault.stablecoin_mint = ctx.accounts.stablecoin_mint.key();
        vault.vtoken_mint = ctx.accounts.vtoken_mint.key();
        vault.stablecoin_vault = ctx.accounts.stablecoin_vault.key();
        vault.vtoken_vault = ctx.accounts.vtoken_vault.key();
        vault.fee_recipient = ctx.accounts.fee_recipient.key();
        vault.offramp_destination = ctx.accounts.offramp_destination.key();
        vault.min_investment = params.min_investment;
        vault.entry_fee_bps = params.entry_fee_bps;
        vault.exit_fee_bps = params.exit_fee_bps;
        vault.price_tolerance_bps = params.price_tolerance_bps;
        vault.vtoken_oracle_wrapper_config = params.vtoken_oracle_wrapper_config;
        vault.vtoken_price_feed = params.vtoken_feed;
        vault.stablecoin_oracle_wrapper_config = params.stablecoin_oracle_wrapper_config;
        vault.stablecoin_price_feed = params.stablecoin_feed;
        // A new vault is closed to investors until someone opens it with `resume`
        vault.deposits_paused = 1;
        vault.redemptions_paused = 1;
    }

    Ok(())
}
