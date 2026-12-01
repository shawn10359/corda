use anchor_lang::{prelude::Pubkey, Discriminator};
use bff_core::redact_urls;
use program_clients::{rbac, vault, vault::accounts::Vault, ZeroCopyAccountExt};
use rbac::accounts::VaultAuthority;
use solana_common::json::Base58Pubkey;
use solana_rpc_client::rpc_client::RpcClient;
use vault_core::state::{DepositSnapshot, RedemptionSnapshot, VaultWhitelistEntry};

use super::error::ContractError;
use crate::config::CuratorContractSettings;

pub(super) struct SettleDepositSnapshotAccounts {
    pub(super) snapshot: Pubkey,
    pub(super) proposal: Pubkey,
    pub(super) investor: Pubkey,
    pub(super) investor_vtoken: Pubkey,
}

pub(super) struct SettleRedemptionSnapshotAccounts {
    pub(super) snapshot: Pubkey,
    pub(super) proposal: Pubkey,
    pub(super) investor: Pubkey,
    pub(super) investor_stablecoin: Pubkey,
}

pub(super) struct RejectInvestmentAccounts {
    pub(super) proposal: Pubkey,
    pub(super) investor: Pubkey,
    pub(super) investor_stablecoin: Pubkey,
}

pub(super) struct SettleInvestmentAccounts {
    pub(super) proposal: Pubkey,
    pub(super) investor: Pubkey,
    pub(super) investor_vtoken: Pubkey,
    pub(super) deposit_snapshot: Option<Pubkey>,
}

pub(super) struct SettleRedemptionAccounts {
    pub(super) proposal: Pubkey,
    pub(super) investor: Pubkey,
    pub(super) investor_stablecoin: Pubkey,
    pub(super) redemption_snapshot: Option<Pubkey>,
}

pub(super) struct CancelRedemptionProposalAccounts {
    pub(super) proposal: Pubkey,
    pub(super) investor: Pubkey,
    pub(super) investor_vtoken: Pubkey,
}

pub(super) struct OffsetDepositRedemptionAccounts {
    pub(super) deposit_proposal: Pubkey,
    pub(super) redemption_proposal: Pubkey,
    pub(super) depositor: Pubkey,
    pub(super) redeemer: Pubkey,
    pub(super) depositor_vtoken: Pubkey,
    pub(super) redeemer_stablecoin: Pubkey,
    pub(super) deposit_snapshot: Option<Pubkey>,
    pub(super) redemption_snapshot: Option<Pubkey>,
}

pub fn vault_authority_pda(settings: &CuratorContractSettings, vault: Pubkey) -> Pubkey {
    rbac::vault_authority_pda(settings.rbac_program_id, vault)
}

pub(super) fn fee_escrow_pda(settings: &CuratorContractSettings, vault: Pubkey) -> Pubkey {
    vault::fee_escrow_pda(settings.vault_program_id, vault)
}

pub(super) fn deposit_snapshot_pda(
    settings: &CuratorContractSettings,
    vault: Pubkey,
    snapshot_id: u64,
) -> Pubkey {
    snapshot_pda(settings, DepositSnapshot::SEED_PREFIX, vault, snapshot_id)
}

pub(super) fn redemption_snapshot_pda(
    settings: &CuratorContractSettings,
    vault: Pubkey,
    snapshot_id: u64,
) -> Pubkey {
    snapshot_pda(
        settings,
        RedemptionSnapshot::SEED_PREFIX,
        vault,
        snapshot_id,
    )
}

pub(super) fn snapshot_pda(
    settings: &CuratorContractSettings,
    seed_prefix: &[u8],
    vault: Pubkey,
    snapshot_id: u64,
) -> Pubkey {
    Pubkey::find_program_address(
        &[
            seed_prefix,
            vault.as_ref(),
            snapshot_id.to_le_bytes().as_ref(),
        ],
        &settings.vault_program_id,
    )
    .0
}

/// Read from chain rather than configured: `reclaim_rent` constrains its
/// `rent_destination` to equal this stored value, so rotating the destination cannot
/// break the operations that sweep to it.
pub(super) fn read_rent_destination(
    rpc: &RpcClient,
    vault_authority: Pubkey,
) -> Result<Pubkey, ContractError> {
    Ok(read_vault_authority(rpc, vault_authority)?.rent_destination)
}

pub fn read_vault_authority(
    rpc: &RpcClient,
    vault_authority: Pubkey,
) -> Result<VaultAuthority, ContractError> {
    let account = rpc.get_account(&vault_authority).map_err(|error| {
        format!(
            "read vault_authority {vault_authority}: {}",
            redact_urls(&error)
        )
    })?;
    decode_vault_authority(&account.data)
        .map_err(|error| format!("decode vault_authority {vault_authority}: {error}").into())
}

/// Deserialized with the generated client, so the layout comes from the IDL rather
/// than byte offsets maintained here.
pub fn decode_vault_authority(data: &[u8]) -> Result<VaultAuthority, String> {
    VaultAuthority::try_decode(data)
        .map_err(|error| format!("not an rbac vault authority: {error}"))
}

pub(super) fn read_vault(rpc: &RpcClient, vault: Pubkey) -> Result<Vault, ContractError> {
    let account = rpc
        .get_account(&vault)
        .map_err(|error| format!("read account {vault}: {}", redact_urls(&error)))?;
    Vault::try_decode(&account.data)
        .map_err(|error| format!("decode vault {vault}: {error}").into())
}

pub(super) fn whitelist_entry_pda(
    settings: &CuratorContractSettings,
    vtoken_mint: Pubkey,
    owner: Pubkey,
) -> Pubkey {
    Pubkey::find_program_address(
        &[
            VaultWhitelistEntry::SEED_PREFIX,
            vtoken_mint.as_ref(),
            owner.as_ref(),
        ],
        &settings.vault_program_id,
    )
    .0
}

/// Whether a whitelist entry the vault program itself created stands at
/// `whitelist_entry`.
///
/// Asking only whether an account is there gives the wrong answer in both
/// directions: anyone can send lamports to the address before the entry exists,
/// and that leaves a system-owned account holding no data. The program tells the
/// two apart — `init` takes such an account over, while `close` rejects it with
/// `AccountOwnedByWrongProgram` — so the owner and the discriminator are what
/// decide it here too.
pub(super) fn read_whitelist_entry_exists(
    rpc: &RpcClient,
    settings: &CuratorContractSettings,
    whitelist_entry: Pubkey,
) -> Result<bool, ContractError> {
    // `get_account_with_commitment` keeps a node that did not answer an error,
    // rather than reporting it as an address with nothing on it.
    let account = rpc
        .get_account_with_commitment(&whitelist_entry, rpc.commitment())
        .map_err(|error| {
            format!(
                "read whitelist entry {whitelist_entry}: {}",
                redact_urls(&error)
            )
        })?
        .value;
    Ok(account.is_some_and(|account| {
        is_whitelist_entry(&account.owner, &account.data, &settings.vault_program_id)
    }))
}

fn is_whitelist_entry(owner: &Pubkey, data: &[u8], vault_program_id: &Pubkey) -> bool {
    owner == vault_program_id && data.starts_with(VaultWhitelistEntry::DISCRIMINATOR)
}

pub(super) fn non_empty_pubkeys(
    field: &str,
    values: &[Base58Pubkey],
) -> Result<Vec<Pubkey>, ContractError> {
    if values.is_empty() {
        return Err(ContractError::invalid(format!(
            "{field} must include at least one Solana pubkey"
        )));
    }
    Ok(values.iter().map(|value| **value).collect())
}

#[cfg(test)]
mod tests {
    use anchor_lang::solana_program::system_program;

    use super::*;

    /// CORDASC-14: an investor who pre-funds the address before the entry is
    /// created leaves a system-owned account there. Counting that as an entry
    /// made whitelisting skip the wallet and revocation abort on it.
    #[test]
    fn only_the_vault_programs_own_account_is_a_whitelist_entry() {
        let vault_program = Pubkey::new_unique();
        let entry = VaultWhitelistEntry::DISCRIMINATOR;

        assert!(is_whitelist_entry(&vault_program, entry, &vault_program));
        assert!(
            !is_whitelist_entry(&system_program::ID, &[], &vault_program),
            "a pre-funded address holds no entry"
        );
        assert!(
            !is_whitelist_entry(&Pubkey::new_unique(), entry, &vault_program),
            "another program's account is not this vault's entry"
        );
        assert!(
            !is_whitelist_entry(&vault_program, &[0u8; 8], &vault_program),
            "the vault program owns accounts that are not whitelist entries"
        );
    }
}
