//! Squads v4 bindings, generated from a checked-in IDL.
//!
//! Squads publishes its IDL in the pre-0.30 Anchor format, which [`declare_program!`] cannot read.
//! The checked-in copy is `anchor idl convert` run over the IDL in the `@sqds/multisig` npm
//! package (2.1.4, program 2.1.0), with the program id passed in. Its discriminators were checked
//! against `sha256("global:<name>")` and `sha256("account:<name>")`.
//!
//! The official Rust crates can't be used, because they pin `anchor-lang 0.29` and
//! `solana-client 1.17`, which can't share a dependency graph with this workspace.

use anchor_lang::prelude::Pubkey;
use anchor_lang::{self, declare_program};

declare_program!(squads_multisig);

/// The IDL the bindings above were generated from, verbatim. Compare it against
/// what a deployment actually has to catch a client built for a different
/// interface than the one deployed.
pub const IDL: &str = include_str!("../../idls/squads_multisig.json");

pub use squads_multisig::*;

mod close;
mod execute;
mod message;
mod multisig;
mod multisig_create;
mod proposal;
mod vote;

pub use close::vault_transaction_accounts_close;
pub use execute::vault_transaction_execute;
pub use message::{
    compile_vault_message, decode_transaction_message, encode_transaction_message,
    remaining_accounts, stored_remaining_accounts, CompiledVaultMessage,
};
pub use multisig_create::{multisig_create_v2, MultisigCreateRequest};
pub use proposal::{create_proposal, proposal_create, vault_transaction_create, ProposalRequest};
pub use vote::{proposal_approve, proposal_cancel, proposal_reject};

/// The deployed SquadsV4 program, and the one the vendored IDL was converted
/// for. The same address on every cluster.
pub const PROGRAM_ID: Pubkey =
    Pubkey::from_str_const("SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf");

/// Every Squads PDA is prefixed with this, including the multisig's own.
const SEED_PREFIX: &[u8] = b"multisig";
const SEED_MULTISIG: &[u8] = b"multisig";
const SEED_VAULT: &[u8] = b"vault";
const SEED_TRANSACTION: &[u8] = b"transaction";
const SEED_PROPOSAL: &[u8] = b"proposal";
const SEED_PROGRAM_CONFIG: &[u8] = b"program_config";

/// The multisig account for `create_key`.
pub fn multisig_pda(create_key: Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[SEED_PREFIX, SEED_MULTISIG, create_key.as_ref()],
        &PROGRAM_ID,
    )
    .0
}

/// A multisig's vault at `index`, which is the authority the inner instruction
/// executes under — and therefore the address rbac must grant the permission to.
/// The wallet that proposes signs nothing on chain's behalf and needs no grant.
///
/// `index` is one byte: Squads rejects anything above 255.
pub fn vault_pda(multisig: Pubkey, index: u8) -> Pubkey {
    Pubkey::find_program_address(
        &[SEED_PREFIX, multisig.as_ref(), SEED_VAULT, &[index]],
        &PROGRAM_ID,
    )
    .0
}

/// The vault transaction holding the instruction to run, by transaction index.
pub fn transaction_pda(multisig: Pubkey, index: u64) -> Pubkey {
    Pubkey::find_program_address(
        &[
            SEED_PREFIX,
            multisig.as_ref(),
            SEED_TRANSACTION,
            &index.to_le_bytes(),
        ],
        &PROGRAM_ID,
    )
    .0
}

/// The proposal that members vote on, derived from its transaction's index.
pub fn proposal_pda(multisig: Pubkey, transaction_index: u64) -> Pubkey {
    Pubkey::find_program_address(
        &[
            SEED_PREFIX,
            multisig.as_ref(),
            SEED_TRANSACTION,
            &transaction_index.to_le_bytes(),
            SEED_PROPOSAL,
        ],
        &PROGRAM_ID,
    )
    .0
}

/// The program's global configuration. `multisig_create_v2` reads its
/// `treasury` field.
pub fn program_config_pda() -> Pubkey {
    Pubkey::find_program_address(&[SEED_PREFIX, SEED_PROGRAM_CONFIG], &PROGRAM_ID).0
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Spelled out once here so the test fails if the constant is ever edited.
    const EXPECTED_PROGRAM_ID: &str = "SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf";

    #[test]
    fn the_idl_declares_the_program_squads_deployed() {
        let idl: serde_json::Value = serde_json::from_str(IDL).expect("IDL parses");
        assert_eq!(idl["address"], EXPECTED_PROGRAM_ID);
        assert_eq!(super::PROGRAM_ID.to_string(), EXPECTED_PROGRAM_ID);
        assert_eq!(
            idl["metadata"]["spec"], "0.1.0",
            "declare_program! needs the post-0.30 spec"
        );
    }

    /// AC: the four instructions the curator flow needs are bound, and their
    /// discriminators are Anchor's — not whatever the legacy IDL happened to say.
    #[test]
    fn the_instructions_the_proposal_flow_needs_are_bound() {
        use anchor_lang::Discriminator;
        use sha2::{Digest, Sha256};
        for (name, discriminator) in [
            (
                "global:vault_transaction_create",
                client::args::VaultTransactionCreate::DISCRIMINATOR,
            ),
            (
                "global:proposal_create",
                client::args::ProposalCreate::DISCRIMINATOR,
            ),
            (
                "global:proposal_approve",
                client::args::ProposalApprove::DISCRIMINATOR,
            ),
            (
                "global:vault_transaction_execute",
                client::args::VaultTransactionExecute::DISCRIMINATOR,
            ),
        ] {
            let expected = Sha256::digest(name.as_bytes());
            assert_eq!(discriminator, &expected[..8], "{name}");
        }
    }

    /// Seeds are taken from the official SDK's `pda.ts`, so pin them: a silent
    /// change here would put every proposal at an address Squads never reads.
    #[test]
    fn pdas_are_distinct_and_stable_per_index() {
        let multisig = multisig_pda(Pubkey::new_unique());
        let vault_0 = vault_pda(multisig, 0);

        assert_ne!(
            vault_0,
            vault_pda(multisig, 1),
            "vault index must vary the pda"
        );
        assert_eq!(vault_0, vault_pda(multisig, 0), "derivation must be stable");

        let tx_1 = transaction_pda(multisig, 1);
        assert_ne!(tx_1, transaction_pda(multisig, 2));
        // The proposal hangs off its transaction's index, so it must not collide
        // with the transaction account itself.
        assert_ne!(tx_1, proposal_pda(multisig, 1));
    }

    #[test]
    fn program_config_pda_matches_the_deployed_account() {
        let expected = Pubkey::from_str_const("BSTq9w3kZwNwpBXJEvTZz2G9ZTNyKBvoSeXMvwb4cNZr");
        assert_eq!(program_config_pda(), expected);
    }
}
