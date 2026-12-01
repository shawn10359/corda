use anchor_lang::prelude::*;
use anchor_spl::token::TokenAccount;
use oracle_wrapper::state::oracle_wrapper::OracleWrapperConfig;
use vault_core::errors::VaultError::InvalidOracleConfig;

use crate::errors::VaultError;
use crate::instructions::AssetType::{StableCoin, VToken};
use crate::state::Vault;
use vault_core::constants::*;

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub enum AssetType {
    StableCoin,
    VToken,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct OracleWrapperUpdate {
    pub oracle_wrapper_config: Pubkey,
    pub price_feed: Pubkey,
    pub asset_type: AssetType,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone)]
pub struct UpdateVaultConfigParams {
    pub compliance_authority: Option<Pubkey>,
    pub min_investment: Option<u64>,
    pub entry_fee_bps: Option<u16>,
    pub exit_fee_bps: Option<u16>,
    /// New maximum deviation (bps) between caller-supplied implied price and
    /// the oracle. Capped by `PRICE_TOLERANCE_MAX_BPS`.
    pub price_tolerance_bps: Option<u16>,
    pub oracle_wrapper: Option<OracleWrapperUpdate>,
}

#[derive(Accounts)]
pub struct UpdateVaultConfig<'info> {
    // `vault_active` is intentionally *not* required here: admins must be able
    // to rotate the curator / compliance authority / fee recipient / offramp
    // destination while the kill switch is engaged, so an incident response
    // can replace a compromised key without first lifting the freeze.
    #[account(
        mut,
        constraint = vault.load()?.authority == authority.key() @ VaultError::Unauthorized,
    )]
    pub vault: AccountLoader<'info, Vault>,

    pub authority: Signer<'info>,

    /// New fee recipient. Supplying it sets `vault.fee_recipient`; the
    /// `token::mint` constraint pins it to the vault's stablecoin mint, mirroring
    /// the check `initialize_vault` applies to the same account.
    #[account(token::mint = vault.load()?.stablecoin_mint)]
    pub fee_recipient: Option<Account<'info, TokenAccount>>,

    /// New destination `transfer_to_tokenizer` offramps to. Supplying it sets
    /// `vault.offramp_destination`; validated as a stablecoin token account like
    /// `fee_recipient`.
    #[account(token::mint = vault.load()?.stablecoin_mint)]
    pub offramp_destination: Option<Account<'info, TokenAccount>>,

    /// New oracle wrapper for sourcing vtoken or stable coin prices. This
    /// needs to be set when updating the oracle wrapper in the parameters.
    pub oracle_wrapper_config: Option<Account<'info, OracleWrapperConfig>>,
}

pub fn update_vault_config(
    ctx: Context<UpdateVaultConfig>,
    params: UpdateVaultConfigParams,
) -> Result<()> {
    let mut vault = ctx.accounts.vault.load_mut()?;

    if let Some(compliance_authority) = params.compliance_authority {
        require!(
            compliance_authority != Pubkey::default(),
            VaultError::ComplianceAuthorityNotConfigured
        );
        vault.compliance_authority = compliance_authority;
    }

    if let Some(min_investment) = params.min_investment {
        vault.min_investment = min_investment;
    }

    if let Some(entry_fee_bps) = params.entry_fee_bps {
        require!(
            entry_fee_bps <= ENTRY_FEE_MAX_BPS,
            VaultError::InvalidFeeConfiguration
        );
        vault.entry_fee_bps = entry_fee_bps;
    }
    if let Some(exit_fee_bps) = params.exit_fee_bps {
        require!(
            exit_fee_bps <= EXIT_FEE_MAX_BPS,
            VaultError::InvalidFeeConfiguration
        );
        vault.exit_fee_bps = exit_fee_bps;
    }
    if let Some(price_tolerance_bps) = params.price_tolerance_bps {
        require!(
            price_tolerance_bps <= PRICE_TOLERANCE_MAX_BPS,
            VaultError::InvalidFeeConfiguration
        );
        vault.price_tolerance_bps = price_tolerance_bps;
    }

    if let Some(fee_recipient) = &ctx.accounts.fee_recipient {
        vault.fee_recipient = fee_recipient.key();
    }
    if let Some(offramp_destination) = &ctx.accounts.offramp_destination {
        vault.offramp_destination = offramp_destination.key();
    }

    if let Some(oracle_wrapper_update) = params.oracle_wrapper {
        let oracle_wrapper_account = ctx
            .accounts
            .oracle_wrapper_config
            .clone()
            .ok_or(InvalidOracleConfig)?;
        require_eq!(
            oracle_wrapper_update.oracle_wrapper_config,
            oracle_wrapper_account.key(),
            InvalidOracleConfig
        );
        require_eq!(
            oracle_wrapper_update.price_feed,
            oracle_wrapper_account.price_feed,
            InvalidOracleConfig
        );
        match oracle_wrapper_update.asset_type {
            StableCoin => {
                vault.stablecoin_oracle_wrapper_config =
                    oracle_wrapper_update.oracle_wrapper_config;
                vault.stablecoin_price_feed = oracle_wrapper_update.price_feed;
            }
            VToken => {
                vault.vtoken_oracle_wrapper_config = oracle_wrapper_update.oracle_wrapper_config;
                vault.vtoken_price_feed = oracle_wrapper_update.price_feed;
            }
        }
    }
    Ok(())
}
