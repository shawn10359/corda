//! Checking that the programs on chain expose the interface this binary was
//! built against, before it writes any state.
//!
//! The pipeline publishes the IDLs it just built and deployed; the binary
//! carries the ones its bindings were generated from. Comparing the two catches
//! a tool run against programs it does not match, which otherwise surfaces as a
//! failed instruction half way through the sequence. It is deliberately not a
//! commit check: a fixed tool run against programs deployed from an older commit
//! is legitimate, and equal commits would not prove the deployed program is what
//! that commit builds.

use std::collections::BTreeMap;

use anchor_lang_idl_spec::Idl;
use program_clients::{oracle_wrapper, oracle_wrapper_local, rbac, vault};

use crate::cluster::Cluster;
use crate::error::{Error, Result};

/// Which oracle interface the deployment is expected to expose. `local-mode`
/// carries an admin-set price and the instructions to move it; the production
/// build has neither.
pub fn oracle_idl(local_mode: bool) -> &'static str {
    if local_mode {
        oracle_wrapper_local::IDL
    } else {
        oracle_wrapper::IDL
    }
}

pub fn check(cluster: &Cluster, config_map: &str, oracle_local_mode: bool) -> Result<()> {
    let published = cluster.require_config_map(config_map)?;
    let programs = [
        ("vault.json", vault::IDL),
        ("rbac.json", rbac::IDL),
        ("oracle_wrapper.json", oracle_idl(oracle_local_mode)),
    ];
    for (entry, embedded) in programs {
        let deployed = published.get(entry).ok_or_else(|| {
            Error::precondition(format!(
                "configmap {config_map} has no `{entry}`; it should carry the IDLs of the deployed programs"
            ))
        })?;
        compare(entry, embedded, deployed).map_err(|difference| {
            Error::precondition(format!(
                "{entry}: the deployed program does not match the interface protocol-init was built against — {difference}"
            ))
        })?;
    }
    println!("preflight: deployed interfaces match, oracle local-mode = {oracle_local_mode}");
    Ok(())
}

/// Compare by instruction and account discriminators rather than by text: the
/// two copies are formatted independently, and what matters is whether a call
/// this binary builds still reaches the same handler.
fn compare(entry: &str, embedded: &str, deployed: &str) -> std::result::Result<(), String> {
    let embedded = parse(embedded).map_err(|e| format!("embedded copy: {e}"))?;
    let deployed = parse(deployed).map_err(|e| format!("published copy: {e}"))?;
    difference(
        "instruction",
        &discriminators(
            embedded
                .instructions
                .iter()
                .map(|ix| (&ix.name, &ix.discriminator)),
        ),
        &discriminators(
            deployed
                .instructions
                .iter()
                .map(|ix| (&ix.name, &ix.discriminator)),
        ),
    )?;
    difference(
        "account",
        &discriminators(
            embedded
                .accounts
                .iter()
                .map(|account| (&account.name, &account.discriminator)),
        ),
        &discriminators(
            deployed
                .accounts
                .iter()
                .map(|account| (&account.name, &account.discriminator)),
        ),
    )
    .map_err(|e| format!("{e} (in {entry})"))
}

fn parse(idl: &str) -> std::result::Result<Idl, String> {
    serde_json::from_str(idl).map_err(|e| e.to_string())
}

fn discriminators<'a>(
    items: impl Iterator<Item = (&'a String, &'a Vec<u8>)>,
) -> BTreeMap<String, Vec<u8>> {
    items
        .map(|(name, discriminator)| (name.clone(), discriminator.clone()))
        .collect()
}

fn difference(
    kind: &str,
    embedded: &BTreeMap<String, Vec<u8>>,
    deployed: &BTreeMap<String, Vec<u8>>,
) -> std::result::Result<(), String> {
    for (name, discriminator) in embedded {
        let Some(theirs) = deployed.get(name) else {
            return Err(format!("{kind} `{name}` is not in the deployed program"));
        };
        if theirs != discriminator {
            return Err(format!(
                "{kind} `{name}` has discriminator {theirs:?} on chain, {discriminator:?} here"
            ));
        }
    }
    // The deployed program having more is a mismatch too: it means a different
    // build, and the extra may be the very thing a later step needs.
    if let Some(name) = deployed.keys().find(|name| !embedded.contains_key(*name)) {
        return Err(format!(
            "the deployed program has {kind} `{name}`, which this binary does not know"
        ));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// An IDL carrying just the two things `compare` looks at, each entry named
    /// with the byte its discriminator is filled from.
    fn idl(instructions: &[(&str, u8)], accounts: &[(&str, u8)]) -> String {
        fn entries(items: &[(&str, u8)], extra: &str) -> String {
            items
                .iter()
                .map(|(name, byte)| {
                    format!(r#"{{"name":"{name}","discriminator":[{byte},0,0,0,0,0,0,0]{extra}}}"#)
                })
                .collect::<Vec<_>>()
                .join(",")
        }
        format!(
            r#"{{"address":"11111111111111111111111111111111",
                 "metadata":{{"name":"probe","version":"0.1.0","spec":"0.1.0"}},
                 "instructions":[{}],"accounts":[{}]}}"#,
            entries(instructions, r#","accounts":[],"args":[]"#),
            entries(accounts, ""),
        )
    }

    fn probe() -> String {
        idl(&[("initialize_vault", 1), ("resume", 2)], &[("Vault", 3)])
    }

    #[test]
    fn identical_interfaces_match() {
        compare("vault.json", &probe(), &probe()).unwrap();
    }

    /// Formatting is not what is compared: the published copy travels through a
    /// ConfigMap, and only the discriminators have to survive that.
    #[test]
    fn whitespace_is_not_a_difference() {
        let dense = probe().replace(['\n', ' '], "");
        compare("vault.json", &probe(), &dense).unwrap();
    }

    #[test]
    fn missing_instruction_names_itself() {
        let deployed = idl(&[("initialize_vault", 1)], &[("Vault", 3)]);
        let error = compare("vault.json", &probe(), &deployed).unwrap_err();
        assert!(
            error.contains("instruction `resume` is not in the deployed program"),
            "{error}"
        );
    }

    #[test]
    fn changed_instruction_discriminator_names_itself() {
        let deployed = idl(&[("initialize_vault", 1), ("resume", 9)], &[("Vault", 3)]);
        let error = compare("vault.json", &probe(), &deployed).unwrap_err();
        assert!(
            error.contains("instruction `resume` has discriminator"),
            "{error}"
        );
    }

    #[test]
    fn changed_account_discriminator_names_the_idl_it_is_in() {
        let deployed = idl(&[("initialize_vault", 1), ("resume", 2)], &[("Vault", 9)]);
        let error = compare("rbac.json", &probe(), &deployed).unwrap_err();
        assert!(error.contains("account `Vault`"), "{error}");
        assert!(error.contains("in rbac.json"), "{error}");
    }

    /// A deployed program that carries more than this binary knows is a different
    /// build, and the extra may be what a later step needs.
    #[test]
    fn extra_deployed_instruction_is_a_mismatch() {
        let deployed = idl(
            &[("initialize_vault", 1), ("resume", 2), ("pause", 4)],
            &[("Vault", 3)],
        );
        let error = compare("vault.json", &probe(), &deployed).unwrap_err();
        assert!(
            error.contains("deployed program has instruction `pause`"),
            "{error}"
        );
    }

    /// The real IDLs, which is what makes this a check on the embedded copies
    /// rather than only on the comparison.
    #[test]
    fn embedded_idls_compare_against_themselves() {
        for (entry, embedded) in [
            ("vault.json", vault::IDL),
            ("rbac.json", rbac::IDL),
            ("oracle_wrapper.json", oracle_wrapper::IDL),
            ("oracle_wrapper.json", oracle_wrapper_local::IDL),
        ] {
            compare(entry, embedded, embedded).unwrap();
        }
    }

    /// What `oracle.mode` decides: local mode carries the settable price
    /// and the instructions to move it, and the production build has neither, so
    /// the wrong one is caught before any state is written.
    #[test]
    fn the_two_oracle_variants_do_not_match_each_other() {
        let error =
            compare("oracle_wrapper.json", oracle_idl(true), oracle_idl(false)).unwrap_err();
        assert!(error.contains("initialize_local_mode"), "{error}");
    }
}
