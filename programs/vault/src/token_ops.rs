use anchor_lang::prelude::*;
use anchor_spl::token::{
    burn, mint_to, transfer_checked, Burn, Mint, MintTo, Token, TokenAccount, TransferChecked,
};

use crate::state::Vault;

/// Build the vault PDA signer seeds for CPI calls.
///
/// Caller passes `vault_id` and `bump` as primitives so the seeds can be
/// constructed without holding an `AccountLoader` borrow on the vault for
/// the duration of the CPI.
pub fn vault_signer_seeds(vault_id: u64, bump: u8) -> [Vec<u8>; 3] {
    [
        Vault::SEED_PREFIX.to_vec(),
        vault_id.to_le_bytes().to_vec(),
        vec![bump],
    ]
}

/// Transfer stablecoin from the vault to a destination account.
pub fn transfer_stablecoin<'info>(
    stablecoin_vault: &Account<'info, TokenAccount>,
    stablecoin_mint: &Account<'info, Mint>,
    destination: &Account<'info, TokenAccount>,
    token_program: &Program<'info, Token>,
    vault_authority: &AccountLoader<'info, Vault>,
    amount: u64,
    signer_seeds: &[&[&[u8]]],
) -> Result<()> {
    if amount > 0 {
        transfer_checked(
            CpiContext::new_with_signer(
                token_program.key(),
                TransferChecked {
                    from: stablecoin_vault.to_account_info(),
                    mint: stablecoin_mint.to_account_info(),
                    to: destination.to_account_info(),
                    authority: vault_authority.to_account_info(),
                },
                signer_seeds,
            ),
            amount,
            stablecoin_mint.decimals,
        )?;
    }
    Ok(())
}

/// Burn vTokens from the escrow vault.
pub fn burn_vtokens<'info>(
    vtoken_vault: &Account<'info, TokenAccount>,
    vtoken_mint: &Account<'info, Mint>,
    token_program: &Program<'info, Token>,
    vault_authority: &AccountLoader<'info, Vault>,
    amount: u64,
    signer_seeds: &[&[&[u8]]],
) -> Result<()> {
    burn(
        CpiContext::new_with_signer(
            token_program.key(),
            Burn {
                mint: vtoken_mint.to_account_info(),
                from: vtoken_vault.to_account_info(),
                authority: vault_authority.to_account_info(),
            },
            signer_seeds,
        ),
        amount,
    )
}

/// Mint vTokens to an investor's token account.
pub fn mint_vtokens<'info>(
    vtoken_mint: &Account<'info, Mint>,
    destination: &Account<'info, TokenAccount>,
    token_program: &Program<'info, Token>,
    vault_authority: &AccountLoader<'info, Vault>,
    amount: u64,
    signer_seeds: &[&[&[u8]]],
) -> Result<()> {
    mint_to(
        CpiContext::new_with_signer(
            token_program.key(),
            MintTo {
                mint: vtoken_mint.to_account_info(),
                to: destination.to_account_info(),
                authority: vault_authority.to_account_info(),
            },
            signer_seeds,
        ),
        amount,
    )
}
