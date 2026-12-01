//! The two vToken whitelist instructions, which the backend signs itself.
//!
//! Both are [`Custodiable::LocalOnly`]: the KYC webhook drives them with no operator in
//! the loop to carry a transaction to a custodian, so they are signed with the vToken
//! whitelist key and a grant of either to anything else is refused. Every other proxied instruction is built by [`super::prepare`] and handed
//! out unsigned for the granted wallet to authorize.

use anchor_lang::prelude::Pubkey;
use solana_rpc_client::rpc_client::RpcClient;

use crate::config::{BackendSigningSettings, CuratorContractSettings};

use super::accounts::{read_vault, read_whitelist_entry_exists, whitelist_entry_pda};
use super::builders::{prepare_add_to_vtoken_whitelist, prepare_remove_from_vtoken_whitelist};
use super::error::ContractError;
use super::rpc::rpc_client;
use super::signing::submit_local;
use super::types::{
    BackendAddToVtokenWhitelistRequest, BackendRemoveFromVtokenWhitelistRequest,
    SignedCuratorTransaction,
};

pub fn execute_add_to_vtoken_whitelist_transaction(
    settings: &CuratorContractSettings,
    signing: &BackendSigningSettings,
    request: BackendAddToVtokenWhitelistRequest,
) -> Result<SignedCuratorTransaction, ContractError> {
    let owner = *request.owner_address;
    submit_local(settings, signing, |settings, rpc, signer| {
        prepare_add_to_vtoken_whitelist(settings, rpc, signer, owner)
    })
}

pub fn execute_remove_from_vtoken_whitelist_transaction(
    settings: &CuratorContractSettings,
    signing: &BackendSigningSettings,
    request: BackendRemoveFromVtokenWhitelistRequest,
) -> Result<SignedCuratorTransaction, ContractError> {
    let owner = *request.owner_address;
    submit_local(settings, signing, |settings, rpc, signer| {
        prepare_remove_from_vtoken_whitelist(settings, rpc, signer, owner)
    })
}

/// A vault's vToken whitelist, opened for reading.
///
/// Holds the RPC client and the vToken mint the entry addresses derive from, so a
/// run over an investor's wallets pays for the connection and the vault read once
/// rather than per wallet.
pub struct VtokenWhitelist<'a> {
    settings: &'a CuratorContractSettings,
    rpc: RpcClient,
    vtoken_mint: Pubkey,
}

impl<'a> VtokenWhitelist<'a> {
    pub fn open(settings: &'a CuratorContractSettings) -> Result<Self, ContractError> {
        let rpc = rpc_client(settings);
        let vtoken_mint = read_vault(&rpc, settings.vault_address)?.vtoken_mint;
        Ok(Self {
            settings,
            rpc,
            vtoken_mint,
        })
    }

    /// Whether `owner` is whitelisted, so a caller can tell an entry it has to
    /// close from an address with nothing to close.
    pub fn entry_exists(&self, owner: Pubkey) -> Result<bool, ContractError> {
        read_whitelist_entry_exists(
            &self.rpc,
            self.settings,
            whitelist_entry_pda(self.settings, self.vtoken_mint, owner),
        )
    }
}
