//! Which vault instructions rbac proxies, derived from the two IDLs rather than
//! listed here: a vault instruction is proxied when rbac exposes one of the same
//! name. A hand-kept list drifts the moment a proxy is added, and the rbac
//! permission table is indexed by the vault instruction's discriminator byte, so
//! the mapping has to come from the same place the discriminators do.

use std::collections::BTreeMap;

use anchor_lang_idl_spec::Idl;

use crate::{Result, SetupError};

/// Vault instruction name to discriminator byte, for every instruction rbac
/// proxies. Sorted by name, so a grant sequence is stable across runs.
pub fn proxied_discriminators() -> Result<BTreeMap<String, u8>> {
    from_idls(program_clients::vault::IDL, program_clients::rbac::IDL)
}

fn from_idls(vault_idl: &str, rbac_idl: &str) -> Result<BTreeMap<String, u8>> {
    let vault = parse(vault_idl, "vault")?;
    let rbac = parse(rbac_idl, "rbac")?;
    let proxied: std::collections::BTreeSet<&str> = rbac
        .instructions
        .iter()
        .map(|ix| ix.name.as_str())
        .collect();

    vault
        .instructions
        .iter()
        .filter(|ix| proxied.contains(ix.name.as_str()))
        .map(|ix| {
            // `#[require_compact_discriminators]` holds vault instructions to a
            // single byte, which is what the permission table is indexed by.
            match ix.discriminator.as_slice() {
                [byte] => Ok((ix.name.clone(), *byte)),
                other => Err(SetupError::Precondition(format!(
                    "vault instruction `{}` has a {}-byte discriminator; the rbac permission table indexes single bytes",
                    ix.name,
                    other.len(),
                ))),
            }
        })
        .collect()
}

fn parse(idl: &str, program: &str) -> Result<Idl> {
    serde_json::from_str(idl)
        .map_err(|e| SetupError::Precondition(format!("parse embedded {program} IDL: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn covers_the_proxied_instructions_and_omits_the_ungated_ones() {
        let proxied = proxied_discriminators().expect("derive from embedded IDLs");

        // Gated by rbac once the vault is bound.
        assert!(proxied.contains_key("update_vault_config"));
        // Pre-binding: no rbac state exists yet.
        assert!(!proxied.contains_key("initialize_vault"));
        // Investor-initiated, so deliberately not behind a proxy.
        assert!(!proxied.contains_key("create_investment_proposal"));
    }

    #[test]
    fn discriminators_are_distinct() {
        let proxied = proxied_discriminators().expect("derive from embedded IDLs");
        let distinct: std::collections::BTreeSet<u8> = proxied.values().copied().collect();
        assert_eq!(
            distinct.len(),
            proxied.len(),
            "two proxied instructions share a discriminator byte, so granting one would revoke the other"
        );
    }
}
