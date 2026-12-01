use anchor_lang::solana_program::program_pack::Pack;
use anchor_lang::solana_program::pubkey::Pubkey;
use program_clients::{rbac, vault, ZeroCopyAccountExt};
use rbac::accounts::VaultAuthority;
use solana_rpc_client::rpc_client::RpcClient;
use spl_token::state::Account as TokenAccount;
use vault::accounts::Vault;

pub fn read_vault_authority(
    rpc_client: &RpcClient,
    rbac_program: Pubkey,
    vault_authority: Pubkey,
) -> Result<VaultAuthority, String> {
    let account = rpc_client
        .get_account(&vault_authority)
        .map_err(|e| format!("read the rbac vault authority {vault_authority}: {e}"))?;
    if account.owner != rbac_program {
        return Err(format!(
            "{vault_authority} is owned by {}, not the rbac program {rbac_program}",
            account.owner
        ));
    }
    VaultAuthority::try_decode(&account.data)
        .map_err(|e| format!("{vault_authority} is not an rbac vault authority: {e}"))
}

pub fn read_vault(rpc_client: &RpcClient, vault: Pubkey) -> Result<(Pubkey, Vault), String> {
    let account = rpc_client
        .get_account(&vault)
        .map_err(|e| format!("read the vault {vault}: {e}"))?;
    let decoded =
        Vault::try_decode(&account.data).map_err(|e| format!("{vault} is not a vault: {e}"))?;
    Ok((account.owner, decoded))
}

pub fn chain_time(rpc_client: &RpcClient) -> Result<i64, String> {
    let slot = rpc_client
        .get_slot()
        .map_err(|e| format!("read the current slot: {e}"))?;
    rpc_client
        .get_block_time(slot)
        .map_err(|e| format!("read the cluster's time: {e}"))
}

pub fn read_token_account(
    rpc_client: &RpcClient,
    token_account: Pubkey,
) -> Result<TokenAccount, String> {
    let account = rpc_client
        .get_account(&token_account)
        .map_err(|e| format!("read the token account {token_account}: {e}"))?;
    if account.owner != spl_token::ID {
        return Err(format!(
            "{token_account} is owned by {}, not the SPL Token program",
            account.owner
        ));
    }
    TokenAccount::unpack(&account.data)
        .map_err(|e| format!("{token_account} is not a token account: {e}"))
}
