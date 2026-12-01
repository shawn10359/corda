//! Every vault instruction must be classified GATED (blocked while the
//! emergency stop is engaged) or EXEMPT (callable while frozen). This test
//! fails if the IDL exposes an unclassified instruction, so new instructions
//! can't ship without a deliberate choice.

use std::collections::BTreeSet;
use std::fs;
use std::path::PathBuf;

use anchor_lang_idl_spec::Idl;

/// Adding here also requires `constraint = vault.load()?.vault_active() @
/// VaultError::VaultFrozen` on the vault account.
const GATED: &[&str] = &[
    "add_to_deposit_snapshot",
    "add_to_redemption_snapshot",
    "add_to_vtoken_whitelist",
    "cancel_redemption_proposal",
    "create_deposit_snapshot",
    "create_investment_proposal",
    "create_redemption_proposal",
    "create_redemption_snapshot",
    "discard_deposit_snapshot",
    "discard_redemption_snapshot",
    "finalize_deposit_snapshot",
    "finalize_redemption_snapshot",
    "freeze_vtoken_account",
    "offset_deposit_redemption",
    "pause",
    "reject_investment",
    "remove_from_vtoken_whitelist",
    "resume",
    "seal_deposit_snapshot",
    "seal_snapshot",
    "set_deposit_snapshot_totals",
    "set_redemption_snapshot_totals",
    "settle_from_deposit_snapshot",
    "settle_from_snapshot",
    "settle_investment",
    "settle_redemption",
    "thaw_vtoken_account",
    "transfer_to_tokenizer",
];

/// Each entry must be justified by a comment.
const EXEMPT: &[&str] = &[
    // Runs once before any state exists to freeze.
    "initialize_vault",
    // Protocol-config bootstrap and rotation. None of them takes a vault
    // account, so there is nothing to gate on vault_active.
    // `initialize_protocol_config` and `reset_init_authority` are gated by the
    // program upgrade authority, `set_init_authority` by the current init
    // authority.
    "initialize_protocol_config",
    "set_init_authority",
    "reset_init_authority",
    // One-time setup primitive that only creates the empty fee-escrow account;
    // no economic effect, so it need not be blocked by the freeze.
    "initialize_fee_escrow",
    // The switch itself — rejects double-engage in its own handler.
    "engage_emergency_stop",
    // By definition must run while frozen.
    "lift_emergency_stop",
    // Lets admins rotate compromised keys without first lifting the freeze.
    "update_vault_config",
    // Authority rotation primitive (used by `rbac::bind_vault` and for
    // key recovery during an incident).
    "set_authority",
];

fn load_idl_instruction_names() -> Vec<String> {
    let idl_path = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../target/idl/vault.json");
    let raw = fs::read_to_string(&idl_path)
        .unwrap_or_else(|e| panic!("failed to read IDL at {}: {e}", idl_path.display()));
    let idl: Idl = serde_json::from_str(&raw).expect("failed to parse vault IDL");
    let mut names: Vec<String> = idl.instructions.into_iter().map(|ix| ix.name).collect();
    names.sort();
    names
}

fn gated() -> BTreeSet<&'static str> {
    GATED.iter().copied().collect()
}

fn exempt() -> BTreeSet<&'static str> {
    EXEMPT.iter().copied().collect()
}

#[test]
fn classifies_every_idl_instruction_as_either_gated_or_exempt() {
    let idl_instructions = load_idl_instruction_names();
    let gated = gated();
    let exempt = exempt();

    let unclassified: Vec<&str> = idl_instructions
        .iter()
        .map(String::as_str)
        .filter(|name| !gated.contains(name) && !exempt.contains(name))
        .collect();

    assert!(
        unclassified.is_empty(),
        "New vault instruction(s) found in the IDL with no vault_active classification.\n\
         Add each one to GATED or to EXEMPT (with a justifying comment) in\n\
         vault_active_contract.rs.\n\
         Unclassified: {unclassified:?}"
    );
}

#[test]
fn does_not_classify_the_same_instruction_as_both_gated_and_exempt() {
    let overlap: Vec<&str> = gated().intersection(&exempt()).copied().collect();
    assert!(
        overlap.is_empty(),
        "Instruction(s) appear in both GATED and EXEMPT: {overlap:?}"
    );
}

#[test]
fn lists_only_real_idl_instructions_in_gated_and_exempt() {
    let idl_instructions = load_idl_instruction_names();
    let idl_set: BTreeSet<&str> = idl_instructions.iter().map(String::as_str).collect();

    let stale: Vec<&str> = GATED
        .iter()
        .chain(EXEMPT.iter())
        .copied()
        .filter(|name| !idl_set.contains(name))
        .collect();

    assert!(
        stale.is_empty(),
        "GATED / EXEMPT references instructions that no longer exist in the IDL.\n\
         Delete the stale entries from vault_active_contract.rs.\n\
         Stale: {stale:?}"
    );
}
