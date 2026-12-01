//! Asserts the rbac proxies match the vault ix they gate.

use pretty_assertions::assert_eq;
use std::collections::BTreeSet;
use test_support::{IdlInstructionAccount, IdlInstructionAccountItem};

/// Vault instructions that intentionally have no proxy in the RBAC. Each entry must have a reason.
const UNGATED: &[&str] = &[
    // Pre-binding: rbac state doesn't exist yet.
    "initialize_vault",
    // Not gated by rbac: they manage the singleton protocol config that pins
    // who may call initialize_vault. `initialize_protocol_config` and
    // `reset_init_authority` are gated by the program upgrade authority;
    // `set_init_authority` by the current init authority.
    "initialize_protocol_config",
    "set_init_authority",
    "reset_init_authority",
    // Pre-binding one-time setup (creates the fee-escrow account), like initialize_vault.
    "initialize_fee_escrow",
    // Used internally by rbac::bind_vault to seize authority
    "set_authority",
    // Everything below is investor-initiated
    "create_investment_proposal",
    "create_redemption_proposal",
];

#[test]
fn every_vault_ix_is_proxied_or_ungated() {
    let vault_ixs = instruction_names("vault");
    let rbac_ixs = instruction_names("rbac");
    let ungated: BTreeSet<String> = UNGATED.iter().map(|s| (*s).to_owned()).collect();

    let stale_ungated: Vec<_> = ungated.difference(&vault_ixs).collect();
    assert!(
        stale_ungated.is_empty(),
        "UNGATED references ix that no longer exists in vault: {stale_ungated:?}"
    );

    let missing: Vec<_> = vault_ixs
        .difference(&rbac_ixs)
        .filter(|n| !ungated.contains(*n))
        .collect();
    assert!(
        missing.is_empty(),
        "vault ix without proxy: {missing:?}\n\
         Either add a proxy in programs/rbac/src/instructions/proxies/, \
         or add the ix to UNGATED in this test with a reason."
    );
}

#[test]
fn proxy_accounts_match_vault() {
    let vault_idl = test_support::load_idl("vault");
    let rbac_idl = test_support::load_idl("rbac");

    for vault_ix in &vault_idl.instructions {
        if UNGATED.contains(&vault_ix.name.as_str()) {
            continue;
        }

        let rbac_ix = rbac_idl
            .instructions
            .iter()
            .find(|ix| ix.name == vault_ix.name)
            .unwrap(); // missing proxy is reported by the other test

        // The `vault` account on the proxy must have the same writability as
        // on the underlying vault ix.
        assert_writable_matches(
            &vault_ix.name,
            &rbac_ix.accounts,
            "vault",
            &vault_ix.accounts,
            "vault",
        );

        // `vault_authority` on the proxy plays the role of vault's `authority`,
        // and Solana requires the writable flag to match across the CPI.
        assert_writable_matches(
            &vault_ix.name,
            &rbac_ix.accounts,
            "vault_authority",
            &vault_ix.accounts,
            "authority",
        );

        // Passthrough accounts must match in name, attrs, and order.
        assert_eq!(
            passthrough_accounts(&vault_ix.accounts, VAULT_GATE_NAMES),
            passthrough_accounts(&rbac_ix.accounts, RBAC_GATE_NAMES),
            "{}: passthrough accounts differ (name, attrs, or order)",
            vault_ix.name
        );
    }
}

/// Accounts the gate covers on the rbac proxy side.
const RBAC_GATE_NAMES: &[&str] = &["vault_authority", "vault", "signer", "vault_program"];
/// Accounts on the vault ix side that the rbac gate replaces.
const VAULT_GATE_NAMES: &[&str] = &["vault", "authority"];

fn instruction_names(program: &str) -> BTreeSet<String> {
    test_support::load_idl(program)
        .instructions
        .into_iter()
        .map(|ix| ix.name)
        .collect()
}

/// Asserts the named accounts on both sides agree on `writable`.
fn assert_writable_matches(
    ix_name: &str,
    rbac_accounts: &[IdlInstructionAccountItem],
    rbac_name: &str,
    vault_accounts: &[IdlInstructionAccountItem],
    vault_name: &str,
) {
    let rbac_writable = find_direct_account(rbac_accounts, rbac_name)
        .unwrap_or_else(|| panic!("{ix_name}: proxy missing `{rbac_name}`"))
        .writable;
    let vault_writable = find_direct_account(vault_accounts, vault_name)
        .unwrap_or_else(|| panic!("{ix_name}: vault ix missing `{vault_name}`"))
        .writable;
    assert_eq!(
        rbac_writable, vault_writable,
        "{ix_name}: proxy `{rbac_name}` writable={rbac_writable} but vault `{vault_name}` writable={vault_writable}",
    );
}

/// A passthrough account entry, named so assertion diffs are readable.
#[derive(Debug, PartialEq, Eq)]
struct PassthroughAccount {
    name: String,
    writable: bool,
    signer: bool,
    optional: bool,
}

/// Passthrough accounts in declaration order, skipping the accounts covered
/// by the gate (named differently on the vault and rbac sides).
fn passthrough_accounts(
    accounts: &[IdlInstructionAccountItem],
    covered: &[&str],
) -> Vec<PassthroughAccount> {
    direct_accounts(accounts)
        .filter(|idl_account| !covered.contains(&idl_account.name.as_str()))
        .map(|idl_account| PassthroughAccount {
            name: idl_account.name.clone(),
            writable: idl_account.writable,
            signer: idl_account.signer,
            optional: idl_account.optional,
        })
        .collect()
}

/// Yields each direct account entry, skipping nested composite groups.
fn direct_accounts(
    items: &[IdlInstructionAccountItem],
) -> impl Iterator<Item = &IdlInstructionAccount> {
    items.iter().filter_map(|i| match i {
        IdlInstructionAccountItem::Single(a) => Some(a),
        _ => None,
    })
}

fn find_direct_account<'a>(
    items: &'a [IdlInstructionAccountItem],
    name: &str,
) -> Option<&'a IdlInstructionAccount> {
    direct_accounts(items).find(|a| a.name == name)
}
