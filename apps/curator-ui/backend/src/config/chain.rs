//! Checking the configured signers against the chain they will submit to.
//!
//! Kept apart from parsing so the config tests run without a validator. These checks run at
//! startup, so a mismatch is a boot failure.

use std::collections::BTreeMap;
use std::num::NonZeroU32;

use super::signers::{
    ttl_minutes_to_seconds, BackendSigningSettings, InstructionSigner, SignerWindow, SquadsRoute,
    BLOCKHASH_BOUNDED_TTL_MINUTES,
};
use super::CuratorContractSettings;
use crate::contract;
use crate::instructions::VaultInstruction;
use anchor_lang::prelude::Pubkey;
use program_clients::rbac::accounts::VaultAuthority;
use program_clients::squads::squads_multisig::accounts::Multisig;
use solana_rpc_client::rpc_client::RpcClient;

impl BackendSigningSettings {
    pub fn validate_against_chain(
        &self,
        rpc: &RpcClient,
        contract: &CuratorContractSettings,
    ) -> Result<(), String> {
        let vault_authority = contract::vault_authority_pda(contract, contract.vault_address);
        let authority = contract::read_vault_authority(rpc, vault_authority)
            .map_err(|error| format!("read the on-chain grants: {error}"))?;
        let signers = self.validate_grants(vault_authority, &authority)?;
        let multisigs: BTreeMap<Pubkey, (SquadsRoute, u64)> = signers
            .iter()
            .filter_map(|(signer, ttl_minutes)| Some((signer.squads_route()?, *ttl_minutes)))
            .map(|(squads_route, ttl_minutes)| (squads_route.multisig, (squads_route, ttl_minutes)))
            .collect();
        for (squads_route, ttl_minutes) in multisigs.into_values() {
            let multisig_account =
                Multisig::fetch(rpc, squads_route.multisig).map_err(|error| {
                    format!(
                        "multisig {}: {}",
                        squads_route.multisig,
                        bff_core::redact_urls(error)
                    )
                })?;
            check_squad(&squads_route, &multisig_account, ttl_minutes)?;
        }
        Ok(())
    }

    /// Refuses a grant on `authority` this config cannot sign for, or whose signer's window
    /// does not fit its expiry window. Returns the signer of every granted instruction, with
    /// its window in minutes.
    pub(super) fn validate_grants(
        &self,
        vault_authority: Pubkey,
        authority: &VaultAuthority,
    ) -> Result<Vec<(InstructionSigner, u64)>, String> {
        let expiry_window_seconds = authority.expiry_window_seconds();
        let mut signers = Vec::new();
        let mut refused = Vec::new();
        for &instruction in VaultInstruction::ALL {
            let grant = authority.granted_authority(instruction.discriminator());
            let checked = match self.instruction_signer(instruction, grant) {
                Ok(None) => continue,
                Ok(Some(signer)) => self
                    .window(&signer)
                    .ttl_minutes(expiry_window_seconds)
                    .map(|ttl_minutes| (signer, ttl_minutes)),
                Err(reason) => Err(reason),
            };
            match checked {
                Ok(signer) => signers.push(signer),
                Err(reason) => refused.push(format!("`{}`: {reason}", instruction.config_key())),
            }
        }
        if !refused.is_empty() {
            return Err(format!(
                "the grants on vault_authority {vault_authority} do not match this config: {}",
                refused.join("; ")
            ));
        }
        Ok(signers)
    }
}

impl SignerWindow {
    pub fn ttl_minutes(self, expiry_window_seconds: Option<NonZeroU32>) -> Result<u64, String> {
        let ceiling_minutes = expiry_window_seconds.map(|seconds| u64::from(seconds.get()) / 60);
        match (self, ceiling_minutes) {
            (Self::Blockhash, _) => Ok(BLOCKHASH_BOUNDED_TTL_MINUTES),
            (Self::Deadline(minutes), Some(ceiling_minutes)) if minutes > ceiling_minutes => {
                Err(format!(
                    "the signer's {minutes} minute validity window is wider than the \
                     {ceiling_minutes} minute expiry window on the vault authority. Shorten it, \
                     or raise the ceiling with `set_expiry_window`."
                ))
            }
            (Self::Deadline(minutes), _) => Ok(minutes),
            (Self::AuthorityCeiling, Some(ceiling_minutes)) => Ok(ceiling_minutes),
            (Self::AuthorityCeiling, None) => Err(
                "the vault authority has no expiry window, but a multisig signer takes the \
                 longest window it allows. Set one with `set_expiry_window`."
                    .to_string(),
            ),
        }
    }
}

/// Checks that `account`, the multisig `route` names, lets the route's proposer propose
/// and has a time lock shorter than `ttl_minutes`.
pub fn check_squad(
    route: &SquadsRoute,
    account: &Multisig,
    ttl_minutes: u64,
) -> Result<(), String> {
    let multisig = route.multisig;
    account
        .check_can_propose(route.proposer)
        .map_err(|error| format!("multisig {multisig}: {error}"))?;
    let window_seconds = ttl_minutes_to_seconds(ttl_minutes);
    if i64::from(account.time_lock) >= window_seconds {
        return Err(format!(
            "multisig {multisig} has a {}s time lock, which is not shorter than the \
             {window_seconds}s its proposal stays valid, so the proposal would expire before \
             it could execute",
            account.time_lock
        ));
    }
    Ok(())
}

#[cfg(test)]
mod signer_window_ttl_minutes {
    use super::*;

    const THIRTY_DAYS: Option<NonZeroU32> = NonZeroU32::new(30 * 24 * 60 * 60);
    const ONE_HOUR: Option<NonZeroU32> = NonZeroU32::new(60 * 60);

    #[test]
    fn authority_ceiling_takes_the_whole_expiry_window() {
        assert_eq!(
            SignerWindow::AuthorityCeiling.ttl_minutes(THIRTY_DAYS),
            Ok(30 * 24 * 60)
        );
    }

    #[test]
    fn an_uncapped_authority_refuses_only_authority_ceiling() {
        let error = SignerWindow::AuthorityCeiling
            .ttl_minutes(None)
            .expect_err("no ceiling to take");
        assert!(error.contains("no expiry window"), "{error}");
        assert!(
            error.contains("set_expiry_window"),
            "names the fix: {error}"
        );

        assert_eq!(
            SignerWindow::Deadline(100_000).ttl_minutes(None),
            Ok(100_000)
        );
        assert_eq!(
            SignerWindow::Blockhash.ttl_minutes(None),
            Ok(BLOCKHASH_BOUNDED_TTL_MINUTES)
        );
    }

    #[test]
    fn a_deadline_wider_than_the_ceiling_is_refused() {
        let error = SignerWindow::Deadline(240)
            .ttl_minutes(ONE_HOUR)
            .expect_err("240 minutes does not fit in a 60 minute ceiling");
        assert!(error.contains("240 minute"), "{error}");
        assert!(error.contains("60 minute"), "{error}");
        assert!(
            error.contains("set_expiry_window"),
            "names the fix: {error}"
        );

        assert_eq!(
            SignerWindow::Deadline(60).ttl_minutes(ONE_HOUR),
            Ok(60),
            "a window equal to the ceiling fits"
        );
    }
}

#[cfg(test)]
mod squad_checks {
    use program_clients::squads::squads_multisig::types::{Member, Permissions};
    use rstest::rstest;

    use super::*;

    const ONE_DAY_MINUTES: u64 = 24 * 60;

    fn multisig_with(proposer: Pubkey, permissions: Permissions, time_lock: u32) -> Multisig {
        Multisig {
            create_key: Pubkey::new_unique(),
            config_authority: Pubkey::default(),
            threshold: 1,
            time_lock,
            transaction_index: 0,
            stale_transaction_index: 0,
            rent_collector: None,
            bump: 255,
            members: vec![Member {
                key: proposer,
                permissions,
            }],
        }
    }

    fn route_for(proposer: Pubkey) -> SquadsRoute {
        SquadsRoute {
            multisig: Pubkey::new_unique(),
            vault_index: 0,
            proposer,
        }
    }

    #[test]
    fn a_usable_multisig_passes() {
        let proposer = Pubkey::new_unique();
        let account = multisig_with(proposer, Permissions::INITIATE, 60 * 60);
        assert!(check_squad(&route_for(proposer), &account, ONE_DAY_MINUTES).is_ok());
    }

    #[test]
    fn a_proposer_without_initiate_is_refused() {
        let proposer = Pubkey::new_unique();
        let account = multisig_with(proposer, Permissions::VOTE, 0);
        let error =
            check_squad(&route_for(proposer), &account, ONE_DAY_MINUTES).expect_err("refused");
        assert!(error.contains("cannot propose"), "{error}");
    }

    #[rstest]
    #[case::equal(24 * 60 * 60)]
    #[case::longer(7 * 24 * 60 * 60)]
    fn a_time_lock_not_under_the_window_is_refused(#[case] time_lock: u32) {
        let proposer = Pubkey::new_unique();
        let account = multisig_with(proposer, Permissions::INITIATE, time_lock);
        let error =
            check_squad(&route_for(proposer), &account, ONE_DAY_MINUTES).expect_err("refused");
        assert!(
            error.contains(&format!("{time_lock}s time lock")),
            "{error}"
        );
        assert!(error.contains("86400s"), "{error}");
    }
}

#[cfg(test)]
mod validate_grants {
    use bytemuck::Zeroable;
    use rstest::rstest;
    use solana_keypair::{Keypair, Signer};

    use super::super::signers::{RawCustodyWallet, RawSquad};
    use super::super::tests::{shared_nonce_authority, shared_payer, shared_signer};
    use super::*;

    const ONE_HOUR_SECONDS: u32 = 60 * 60;

    #[test]
    fn closed_and_whitelist_grants_pass() {
        let authority = mock_vault_authority(
            &[
                (VaultInstruction::AddToVtokenWhitelist, shared_signer().1),
                (
                    VaultInstruction::RemoveFromVtokenWhitelist,
                    shared_signer().1,
                ),
            ],
            0,
        );
        settings(&[], &[])
            .validate_grants(Pubkey::new_unique(), &authority)
            .expect("valid");
    }

    #[test]
    fn every_unsignable_grant_is_named() {
        let unlisted = Keypair::new().pubkey();
        let authority = mock_vault_authority(
            &[
                (VaultInstruction::Pause, unlisted),
                (VaultInstruction::Resume, unlisted),
            ],
            0,
        );
        let error = settings(&[], &[])
            .validate_grants(Pubkey::new_unique(), &authority)
            .expect_err("refused");
        assert!(
            error.contains(&format!("`pause`: granted to wallet {unlisted}")),
            "{error}"
        );
        assert!(error.contains("`resume`"), "{error}");
    }

    #[rstest]
    #[case::wider_than_the_ceiling(ONE_HOUR_SECONDS, 240, false)]
    #[case::within_the_ceiling(4 * ONE_HOUR_SECONDS, 240, true)]
    #[case::uncapped(0, 240, true)]
    fn a_granted_custody_wallets_window_must_fit_the_expiry_window(
        #[case] expiry_window_seconds: u32,
        #[case] window_minutes: u64,
        #[case] fits: bool,
    ) {
        let custody_wallet = Keypair::new().pubkey();
        let authority = mock_vault_authority(
            &[(VaultInstruction::Pause, custody_wallet)],
            expiry_window_seconds,
        );
        let result = settings(
            &[RawCustodyWallet::new(custody_wallet, window_minutes)],
            &[],
        )
        .validate_grants(Pubkey::new_unique(), &authority);
        assert_eq!(result.is_ok(), fits, "{result:?}");
    }

    #[test]
    fn an_ungranted_custody_wallets_window_is_not_checked() {
        let authority = mock_vault_authority(&[], ONE_HOUR_SECONDS);
        settings(&[RawCustodyWallet::new(Keypair::new().pubkey(), 240)], &[])
            .validate_grants(Pubkey::new_unique(), &authority)
            .expect("valid");
    }

    fn settings(
        custody_wallets: &[RawCustodyWallet],
        squads: &[RawSquad],
    ) -> BackendSigningSettings {
        BackendSigningSettings::from_raw(
            &shared_nonce_authority().0,
            &shared_payer().0,
            &shared_signer().0,
            custody_wallets,
            squads,
        )
        .expect("settings")
    }

    fn mock_vault_authority(
        grants: &[(VaultInstruction, Pubkey)],
        expiry_window_seconds: u32,
    ) -> VaultAuthority {
        let mut authority = VaultAuthority::zeroed();
        for &(instruction, grant) in grants {
            authority.permissions[usize::from(instruction.discriminator())] = grant;
        }
        authority.expiry_window_seconds = expiry_window_seconds;
        authority
    }
}
