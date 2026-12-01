//! Which instructions a custody wallet or a multisig signs.
//!
//! This comes from this phase's settings, not the curator-backend chart, because that chart
//! is applied later: on a first deploy its config does not exist yet.

use std::collections::{BTreeMap, BTreeSet};

use anchor_lang::prelude::Pubkey;
use serde::Deserialize;
use solana_common::json::Base58Pubkey;

use crate::error::{Error, Result};

/// Instructions that cannot be custodied, and why.
///
/// This mirrors `Custodiable::LocalOnly` in the curator backend
/// (`apps/curator-ui/backend/src/instructions.rs`). It is repeated rather than
/// shared because that classification is the backend's own policy and this tool
/// does not depend on the backend crate; the pair is small and the backend
/// refuses to start on a violation, so a disagreement fails closed at the next
/// rollout rather than going unnoticed.
const LOCAL_ONLY: [(&str, &str); 2] = [
    (
        "add_to_vtoken_whitelist",
        "KYC whitelisting is automated by the investor webhook, which has no operator in the \
         loop to carry a transaction to a custodian",
    ),
    (
        "remove_from_vtoken_whitelist",
        "KYC revocation is automated by the investor webhook, which has no operator in the loop \
         to carry a transaction to a custodian",
    ),
];

/// A custody wallet. Read from the settings file as a `custodiedSigners` value.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct CustodiedSigner {
    pub address: Base58Pubkey,
}

/// A multisig a proxied instruction is proposed to. Read from the settings file as a
/// `squadsSigners` value.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct SquadsSigner {
    pub multisig: Base58Pubkey,
    /// Which of the multisig's vaults executes the operation. One byte, because Squads
    /// rejects anything above 255; 0 is the vault a multisig is created with.
    #[serde(default)]
    pub vault_index: u8,
}

impl SquadsSigner {
    /// The address rbac grants the permission to: the vault PDA the proposal's inner
    /// instruction executes under.
    pub fn vault(&self) -> Pubkey {
        program_clients::squads::vault_pda(*self.multisig, self.vault_index)
    }
}

/// Who rbac grants one proxied instruction to.
#[derive(Debug, Clone, Copy)]
pub enum Grantee {
    /// A wallet outside the cluster.
    Custody(CustodiedSigner),
    /// A multisig outside the cluster, granted to the vault PDA its proposals run under.
    Squads(SquadsSigner),
    /// The whitelist signer curator-backend mounts.
    WhitelistSigner(Pubkey),
}

impl Grantee {
    /// The address rbac records for the instruction.
    pub fn address(self) -> Pubkey {
        match self {
            Self::Custody(signer) => *signer.address,
            Self::Squads(signer) => signer.vault(),
            Self::WhitelistSigner(address) => address,
        }
    }
}

/// Resolve who rbac grants each proxied instruction to.
///
/// No instruction may appear in both `custodied_signers` and `squads_signers`. An instruction
/// named in neither, and not local-only, is left out, so rbac keeps `Pubkey::default()` for it
/// and its proxy refuses every caller.
///
/// Checked before anything is created, so a name that turns out to be a typo cannot leave a
/// vault standing with a permission granted to an address nobody holds.
pub fn resolve(
    custodied_signers: &BTreeMap<String, CustodiedSigner>,
    squads_signers: &BTreeMap<String, SquadsSigner>,
    proxied_discriminators: &BTreeMap<String, u8>,
    vtoken_whitelist: Pubkey,
) -> Result<BTreeMap<String, Grantee>> {
    let mut grants = named_grantees(custodied_signers, squads_signers)?;
    check_proxied(&grants, proxied_discriminators)?;
    check_local_only_not_named(&grants)?;
    for (name, _) in LOCAL_ONLY {
        if proxied_discriminators.contains_key(name) {
            grants.insert(name.to_owned(), Grantee::WhitelistSigner(vtoken_whitelist));
        }
    }
    Ok(grants)
}

/// The two settings as one map of instruction name to grantee.
///
/// One instruction is granted to one address, so naming it in both settings is a
/// contradiction rather than a precedence question.
fn named_grantees(
    custodied_signers: &BTreeMap<String, CustodiedSigner>,
    squads_signers: &BTreeMap<String, SquadsSigner>,
) -> Result<BTreeMap<String, Grantee>> {
    let named = custodied_signers
        .iter()
        .map(|(name, signer)| (name, Grantee::Custody(*signer)))
        .chain(
            squads_signers
                .iter()
                .map(|(name, signer)| (name, Grantee::Squads(*signer))),
        );
    let mut grantees = BTreeMap::new();
    let mut duplicated = BTreeSet::new();
    for (name, grantee) in named {
        if grantees.insert(name.clone(), grantee).is_some() {
            duplicated.insert(name.as_str());
        }
    }
    if duplicated.is_empty() {
        Ok(grantees)
    } else {
        Err(Error::precondition(format!(
            "{} named in both custodiedSigners and squadsSigners",
            duplicated.into_iter().collect::<Vec<_>>().join(", "),
        )))
    }
}

fn check_proxied(
    grants: &BTreeMap<String, Grantee>,
    proxied_discriminators: &BTreeMap<String, u8>,
) -> Result<()> {
    let unknown: Vec<&str> = grants
        .keys()
        .filter(|name| !proxied_discriminators.contains_key(*name))
        .map(String::as_str)
        .collect();
    if unknown.is_empty() {
        Ok(())
    } else {
        Err(Error::precondition(format!(
            "instructions rbac does not proxy: {}. The proxied instructions are: {}",
            unknown.join(", "),
            proxied_discriminators
                .keys()
                .cloned()
                .collect::<Vec<_>>()
                .join(", "),
        )))
    }
}

fn check_local_only_not_named(grants: &BTreeMap<String, Grantee>) -> Result<()> {
    match LOCAL_ONLY
        .iter()
        .find(|(name, _)| grants.contains_key(*name))
    {
        Some((name, reason)) => Err(Error::precondition(format!(
            "`{name}` must be signed locally: {reason}"
        ))),
        None => Ok(()),
    }
}

/// Group `grants` by address, so instructions going to the same key are granted
/// in one batch instead of one transaction each. Each batch is sorted, so a
/// re-run sends the same grants in the same order.
pub fn grants_by_authority(
    grants: &BTreeMap<String, Grantee>,
    proxied: &BTreeMap<String, u8>,
) -> BTreeMap<Pubkey, Vec<u8>> {
    let mut batches: BTreeMap<Pubkey, Vec<u8>> = BTreeMap::new();
    for (name, grantee) in grants {
        batches
            .entry(grantee.address())
            .or_default()
            .push(proxied[name]);
    }
    for discriminators in batches.values_mut() {
        discriminators.sort_unstable();
    }
    batches
}

#[cfg(test)]
mod tests {
    // The happy path is covered by the CI smoke test (helm/protocol-init/values-ci.yaml).
    use super::*;
    use rstest::{fixture, rstest};

    fn proxied() -> BTreeMap<String, u8> {
        named([
            ("add_to_vtoken_whitelist", 6u8),
            ("engage_emergency_stop", 30),
            ("pause", 3),
            ("remove_from_vtoken_whitelist", 7),
            ("update_vault_config", 5),
        ])
    }

    fn named<T>(entries: impl IntoIterator<Item = (&'static str, T)>) -> BTreeMap<String, T> {
        entries
            .into_iter()
            .map(|(name, value)| (name.to_owned(), value))
            .collect()
    }

    fn signer(address: Pubkey) -> CustodiedSigner {
        CustodiedSigner {
            address: address.into(),
        }
    }

    #[fixture]
    fn squads_signer() -> SquadsSigner {
        SquadsSigner {
            multisig: Pubkey::new_unique().into(),
            vault_index: 0,
        }
    }

    struct Setup {
        custodied: BTreeMap<String, CustodiedSigner>,
        squads: BTreeMap<String, SquadsSigner>,
        whitelist: Pubkey,
    }

    fn setup() -> Setup {
        Setup {
            custodied: BTreeMap::new(),
            squads: BTreeMap::new(),
            whitelist: Pubkey::new_unique(),
        }
    }

    fn with_custodied(name: &'static str, signer: CustodiedSigner) -> Setup {
        Setup {
            custodied: named([(name, signer)]),
            ..setup()
        }
    }

    fn with_squads(name: &'static str, squad: SquadsSigner) -> Setup {
        Setup {
            squads: named([(name, squad)]),
            ..setup()
        }
    }

    impl Setup {
        fn resolve(&self) -> Result<BTreeMap<String, Grantee>> {
            resolve(&self.custodied, &self.squads, &proxied(), self.whitelist)
        }

        fn rejected(&self) -> String {
            self.resolve().expect_err("rejected").to_string()
        }
    }

    #[rstest]
    #[case::custodied(with_custodied("pausee", signer(Pubkey::new_unique())))]
    #[case::squads(with_squads("pausee", squads_signer()))]
    fn rejects_an_instruction_rbac_does_not_proxy(#[case] setup: Setup) {
        let error = setup.rejected();
        assert!(error.contains("pausee"), "{error}");
        assert!(
            error.contains("update_vault_config"),
            "lists the valid names: {error}"
        );
    }

    #[test]
    fn leaves_an_instruction_named_nowhere_ungranted() {
        let grants = with_custodied("pause", signer(Pubkey::new_unique()))
            .resolve()
            .expect("resolved");
        assert_eq!(
            grants.keys().map(String::as_str).collect::<Vec<_>>(),
            [
                "add_to_vtoken_whitelist",
                "pause",
                "remove_from_vtoken_whitelist"
            ],
        );
    }

    #[test]
    fn rejects_an_instruction_named_in_both_settings() {
        let error = Setup {
            squads: named([("pause", squads_signer())]),
            ..with_custodied("pause", signer(Pubkey::new_unique()))
        }
        .rejected();
        assert!(error.contains("pause"), "{error}");
        assert!(error.contains("named in both"), "{error}");
    }

    #[rstest]
    #[case::custodied(with_custodied("add_to_vtoken_whitelist", signer(Pubkey::new_unique())))]
    #[case::squads(with_squads("add_to_vtoken_whitelist", squads_signer()))]
    fn rejects_moving_a_local_only_instruction_off_the_whitelist_signer(#[case] setup: Setup) {
        let error = setup.rejected();
        assert!(
            error.contains("`add_to_vtoken_whitelist` must be signed locally"),
            "{error}"
        );
    }
}
