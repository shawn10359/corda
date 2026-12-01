//! `initialize_vault`, its fee escrow, and the authority rotation the vault
//! offers before rbac takes over.

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::solana_program::system_program;
use program_clients::{vault as vault_client, ZeroCopyAccountExt};
use solana_keypair::{Keypair, Signer};
use solana_rpc_client::rpc_client::RpcClient;

use crate::rpc::{build_ix, send, send_once};
use crate::{OracleIds, ProgramIds, Result};
use solana_common::account_exists;
use vault_client::accounts::Vault;

/// Everything `initialize_vault` records that isn't an address it derives.
#[derive(Clone, Copy, Debug)]
pub struct VaultParams {
    pub vault_id: u64,
    pub oracle_ids: OracleIds,
    /// The only key the vault accepts compliance attestations from.
    pub compliance_authority: Pubkey,
    pub min_investment: u64,
    pub entry_fee_bps: u16,
    pub exit_fee_bps: u16,
    pub price_tolerance_bps: u16,
}

/// The token accounts the vault is initialized against.
#[derive(Clone, Copy, Debug)]
pub struct VaultTokenAccounts {
    pub stablecoin_mint: Pubkey,
    pub vtoken_mint: Pubkey,
    pub stablecoin_vault: Pubkey,
    pub vtoken_vault: Pubkey,
    pub fee_recipient: Pubkey,
    pub offramp_destination: Pubkey,
}

pub fn initialize_vault_ix(
    ids: &ProgramIds,
    params: &VaultParams,
    accounts: &VaultTokenAccounts,
    payer: Pubkey,
    authority: Pubkey,
    vtoken_feed_account: Pubkey,
    stablecoin_feed_account: Pubkey,
) -> Instruction {
    let vtoken_oracle = ids.oracle_pdas(params.oracle_ids.vtoken);
    let stablecoin_oracle = ids.oracle_pdas(params.oracle_ids.stablecoin);
    build_ix(
        ids.vault,
        vault_client::client::accounts::InitializeVault {
            vault: ids.vault_pda(params.vault_id),
            payer,
            authority,
            config: ids.protocol_config_pda(),
            stablecoin_mint: accounts.stablecoin_mint,
            vtoken_mint: accounts.vtoken_mint,
            stablecoin_vault: accounts.stablecoin_vault,
            vtoken_vault: accounts.vtoken_vault,
            fee_recipient: accounts.fee_recipient,
            offramp_destination: accounts.offramp_destination,
            vtoken_oracle_config: vtoken_oracle.config,
            stablecoin_oracle_config: stablecoin_oracle.config,
            token_program: spl_token::ID,
            system_program: system_program::ID,
        },
        vault_client::client::args::InitializeVault {
            params: vault_client::types::InitializeVaultParams {
                vault_id: params.vault_id,
                compliance_authority: params.compliance_authority,
                min_investment: params.min_investment,
                entry_fee_bps: params.entry_fee_bps,
                exit_fee_bps: params.exit_fee_bps,
                price_tolerance_bps: params.price_tolerance_bps,
                vtoken_oracle_wrapper_config: vtoken_oracle.config,
                vtoken_feed: vtoken_feed_account,
                stablecoin_oracle_wrapper_config: stablecoin_oracle.config,
                stablecoin_feed: stablecoin_feed_account,
            },
        },
    )
}

pub fn initialize_fee_escrow_ix(
    ids: &ProgramIds,
    vault: Pubkey,
    stablecoin_mint: Pubkey,
    payer: Pubkey,
) -> Instruction {
    build_ix(
        ids.vault,
        vault_client::client::accounts::InitializeFeeEscrow {
            vault,
            payer,
            stablecoin_mint,
            fee_escrow: ids.fee_escrow_pda(vault),
            token_program: spl_token::ID,
            system_program: system_program::ID,
        },
        vault_client::client::args::InitializeFeeEscrow {},
    )
}

pub fn set_authority_ix(
    ids: &ProgramIds,
    vault: Pubkey,
    authority: Pubkey,
    new_authority: Pubkey,
) -> Instruction {
    build_ix(
        ids.vault,
        vault_client::client::accounts::SetAuthority {
            vault,
            authority,
            new_authority,
        },
        vault_client::client::args::SetAuthority {},
    )
}

/// Initialize the vault and create its fee escrow, unless the vault is already
/// there. `authority` must be the key recorded in the protocol config, while
/// `payer` funds both account creations. The two go in one transaction because
/// the escrow's `vault` seed resolves against the vault the first instruction
/// creates.
///
/// A vault that exists but has no escrow (a run that died between the two) is
/// completed rather than skipped, since no deposit can be taken without it.
#[allow(clippy::too_many_arguments)]
pub fn ensure_vault(
    client: &RpcClient,
    ids: &ProgramIds,
    params: &VaultParams,
    accounts: &VaultTokenAccounts,
    payer: &Keypair,
    authority: &Keypair,
    vtoken_feed_account: Pubkey,
    stablecoin_feed_account: Pubkey,
) -> Result<Pubkey> {
    let vault = ids.vault_pda(params.vault_id);
    let mut instructions = Vec::new();
    if !account_exists(client, vault)? {
        instructions.push(initialize_vault_ix(
            ids,
            params,
            accounts,
            payer.pubkey(),
            authority.pubkey(),
            vtoken_feed_account,
            stablecoin_feed_account,
        ));
    }
    if !account_exists(client, ids.fee_escrow_pda(vault))? {
        instructions.push(initialize_fee_escrow_ix(
            ids,
            vault,
            accounts.stablecoin_mint,
            payer.pubkey(),
        ));
    }
    if !instructions.is_empty() {
        send(client, &instructions, payer, &[authority])?;
    }
    Ok(vault)
}

/// The vault account, or `None` when nothing has been initialized at `vault` yet.
pub fn read(client: &RpcClient, vault: Pubkey) -> Result<Option<Vault>> {
    let Some(account) = client
        .get_account_with_commitment(&vault, client.commitment())
        .map_err(|e| crate::SetupError::Rpc(format!("{e:?}")))?
        .value
    else {
        return Ok(None);
    };
    Vault::try_decode(&account.data)
        .map(Some)
        .map_err(|e| crate::SetupError::Precondition(format!("{vault} is not a Vault: {e}")))
}

/// The vToken mint the vault was initialized against, or `None` when the vault
/// does not exist yet.
pub fn vtoken_mint(client: &RpcClient, vault: Pubkey) -> Result<Option<Pubkey>> {
    Ok(read(client, vault)?.map(|vault| vault.vtoken_mint))
}

/// Hand the vault's authority to `new_authority`. Both sign: the incoming
/// authority proves the key is reachable.
pub fn set_vault_authority(
    client: &RpcClient,
    ids: &ProgramIds,
    vault: Pubkey,
    authority: &Keypair,
    new_authority: &Keypair,
) -> Result<()> {
    let ix = set_authority_ix(ids, vault, authority.pubkey(), new_authority.pubkey());
    send_once(client, &[ix], authority, &[new_authority])
}
