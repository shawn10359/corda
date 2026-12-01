//! Differential test: our `transaction_message` encoder against the official
//! SDK's.
//!
//! Squads takes this argument as opaque bytes, so a mistake here is not a
//! compile error and not a decode error — it is a proposal the multisig stores
//! and then fails to execute, discovered only after everyone has approved it.
//! The fixtures in `fixtures/squads_message.json` are the output of
//! `@sqds/multisig` 2.1.4's own
//! `transactionMessageToMultisigTransactionMessageBytes`, captured by
//! `generate.js`; regenerate them with that script if the SDK's format ever
//! moves.

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use program_clients::squads::encode_transaction_message;
use serde::Deserialize;

#[derive(Deserialize)]
struct Case {
    name: String,
    payer: String,
    instructions: Vec<FixtureInstruction>,
    /// Hex of what the SDK produced for this message.
    expected: String,
}

#[derive(Deserialize)]
struct FixtureInstruction {
    program_id: String,
    accounts: Vec<FixtureAccount>,
    data: String,
}

#[derive(Deserialize)]
struct FixtureAccount {
    pubkey: String,
    is_signer: bool,
    is_writable: bool,
}

fn key(base58: &str) -> Pubkey {
    base58.parse().expect("fixture pubkey")
}

fn hex_to_bytes(hex: &str) -> Vec<u8> {
    (0..hex.len())
        .step_by(2)
        .map(|i| u8::from_str_radix(&hex[i..i + 2], 16).expect("fixture hex"))
        .collect()
}

#[test]
fn matches_the_official_sdk_byte_for_byte() {
    let raw = include_str!("fixtures/squads_message.json");
    let cases: Vec<Case> = serde_json::from_str(raw).expect("fixtures parse");
    assert!(!cases.is_empty(), "fixtures must not be empty");

    for case in cases {
        let instructions: Vec<Instruction> = case
            .instructions
            .iter()
            .map(|instruction| Instruction {
                program_id: key(&instruction.program_id),
                accounts: instruction
                    .accounts
                    .iter()
                    .map(|account| AccountMeta {
                        pubkey: key(&account.pubkey),
                        is_signer: account.is_signer,
                        is_writable: account.is_writable,
                    })
                    .collect(),
                data: hex_to_bytes(&instruction.data),
            })
            .collect();

        let encoded = encode_transaction_message(key(&case.payer), &instructions)
            .expect("fixture messages are well within the single-byte limits");

        assert_eq!(
            hex::encode(&encoded),
            case.expected,
            "encoding diverged from the SDK for `{}`",
            case.name,
        );
    }
}

/// The single-byte lengths cannot express more than 255 keys, and silently
/// truncating would produce a message that executes the wrong accounts.
#[test]
fn refuses_a_message_with_more_accounts_than_the_format_holds() {
    let payer = Pubkey::new_unique();
    let accounts: Vec<AccountMeta> = (0..300)
        .map(|_| AccountMeta::new_readonly(Pubkey::new_unique(), false))
        .collect();
    let instruction = Instruction {
        program_id: Pubkey::new_unique(),
        accounts,
        data: vec![],
    };

    assert!(
        encode_transaction_message(payer, &[instruction]).is_none(),
        "an over-large account table must be refused, not truncated"
    );
}
