//! Squads v4 transactions built the way the curator flow and Squads' SDK build
//! them: instruction tags are `sha256("global:<name>")`, independent of the
//! bundled IDL, and the proposed message uses Squads' compact encoding.
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use sha2::{Digest, Sha256};
use solana_message::{AccountMeta, Address, Instruction, Message, VersionedMessage};
use solana_transaction::{versioned::VersionedTransaction, Signature};
use transaction_parser::{
    parse_serialized, IdlRegistry, InstructionReport, Network, TransactionReport,
};

const SQUADS: &str = "SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf";
const SYSTEM: &str = "11111111111111111111111111111111";
const EXAMPLE: &str = "examples/squads-proposal.base64";

fn address(seed: u8) -> Address {
    Address::new_from_array([seed; 32])
}

fn squads() -> Address {
    SQUADS.parse().unwrap()
}

fn vault(multisig: Address, index: u8) -> Address {
    Address::find_program_address(
        &[b"multisig", multisig.as_ref(), b"vault", &[index]],
        &squads(),
    )
    .0
}

fn squads_instruction(name: &str, accounts: Vec<AccountMeta>, args: &[u8]) -> Instruction {
    let mut data = Sha256::digest(format!("global:{name}").as_bytes())[..8].to_vec();
    data.extend_from_slice(args);
    Instruction {
        program_id: squads(),
        accounts,
        data,
    }
}

fn borsh_bytes(bytes: &[u8]) -> Vec<u8> {
    let mut encoded = (bytes.len() as u32).to_le_bytes().to_vec();
    encoded.extend_from_slice(bytes);
    encoded
}

/// Squads' `transaction_message` encoding, as in `@sqds/multisig`: the vault
/// first, then signers, writable accounts, and readonly accounts.
fn squads_message(vault: Address, instructions: &[Instruction]) -> Vec<u8> {
    let mut keys: Vec<(Address, bool, bool)> = vec![(vault, true, true)];
    for instruction in instructions {
        let metas = instruction
            .accounts
            .iter()
            .map(|meta| (meta.pubkey, meta.is_signer, meta.is_writable))
            .chain([(instruction.program_id, false, false)]);
        for (key, signer, writable) in metas {
            match keys.iter_mut().find(|(existing, ..)| *existing == key) {
                Some(entry) => {
                    entry.1 |= signer;
                    entry.2 |= writable;
                }
                None => keys.push((key, signer, writable)),
            }
        }
    }
    keys[1..].sort_by_key(|(_, signer, writable)| (!signer, !writable));
    let count = |signer: bool, writable: Option<bool>| {
        keys.iter()
            .filter(|(_, s, w)| *s == signer && writable.is_none_or(|writable| *w == writable))
            .count() as u8
    };
    let index = |key: &Address| keys.iter().position(|(k, ..)| k == key).unwrap() as u8;
    let mut bytes = vec![
        count(true, None),
        count(true, Some(true)),
        count(false, Some(true)),
        keys.len() as u8,
    ];
    for (key, ..) in &keys {
        bytes.extend_from_slice(key.as_ref());
    }
    bytes.push(instructions.len() as u8);
    for instruction in instructions {
        bytes.push(index(&instruction.program_id));
        bytes.push(instruction.accounts.len() as u8);
        bytes.extend(instruction.accounts.iter().map(|meta| index(&meta.pubkey)));
        bytes.extend_from_slice(&(instruction.data.len() as u16).to_le_bytes());
        bytes.extend_from_slice(&instruction.data);
    }
    bytes.push(0);
    bytes
}

/// The bundled RBAC example's `update_vault_config`, re-signed by `authority`.
fn rbac_config_change(authority: Address) -> Instruction {
    let tx: VersionedTransaction = wincode::deserialize_exact(
        &BASE64
            .decode(include_str!("../examples/update-vault-config.base64").trim())
            .unwrap(),
    )
    .unwrap();
    let message = &tx.message;
    let keys = message.static_account_keys();
    let instruction = &message.instructions()[0];
    Instruction {
        program_id: keys[usize::from(instruction.program_id_index)],
        accounts: instruction
            .accounts
            .iter()
            .map(|index| {
                let index = usize::from(*index);
                let signer = message.is_signer(index);
                AccountMeta {
                    pubkey: if signer { authority } else { keys[index] },
                    is_signer: signer,
                    is_writable: message.is_maybe_writable_with_reserved_addresses(
                        index,
                        None::<&std::collections::HashSet<_>>,
                    ),
                }
            })
            .collect(),
        data: instruction.data.clone(),
    }
}

fn vault_transaction_create(multisig: Address, message: &[u8], memo: Option<&str>) -> Instruction {
    let mut args = vec![0, 0]; // vault_index, ephemeral_signers
    args.extend(borsh_bytes(message));
    match memo {
        Some(memo) => {
            args.push(1);
            args.extend(borsh_bytes(memo.as_bytes()));
        }
        None => args.push(0),
    }
    squads_instruction(
        "vault_transaction_create",
        vec![
            AccountMeta::new(multisig, false),
            AccountMeta::new(address(20), false),
            AccountMeta::new_readonly(address(21), true),
            AccountMeta::new(address(22), true),
            AccountMeta::new_readonly(SYSTEM.parse().unwrap(), false),
        ],
        &args,
    )
}

fn proposal_create(multisig: Address, transaction_index: u64) -> Instruction {
    let mut args = transaction_index.to_le_bytes().to_vec();
    args.push(0); // draft: false
    squads_instruction(
        "proposal_create",
        vec![
            AccountMeta::new(multisig, false),
            AccountMeta::new(address(23), false),
            AccountMeta::new_readonly(address(21), true),
            AccountMeta::new(address(22), true),
            AccountMeta::new_readonly(SYSTEM.parse().unwrap(), false),
        ],
        &args,
    )
}

fn proposal_vote(name: &str, multisig: Address) -> Instruction {
    squads_instruction(
        name,
        vec![
            AccountMeta::new_readonly(multisig, false),
            AccountMeta::new(address(21), true),
            AccountMeta::new(address(23), false),
        ],
        &[0], // memo: None
    )
}

/// The curator flow's proposal: store an RBAC change for vault 0, open the vote.
fn proposal_transaction() -> VersionedTransaction {
    let multisig = address(10);
    let message = squads_message(
        vault(multisig, 0),
        &[rbac_config_change(vault(multisig, 0))],
    );
    transaction(&[
        vault_transaction_create(multisig, &message, None),
        proposal_create(multisig, 7),
    ])
}

fn transaction(instructions: &[Instruction]) -> VersionedTransaction {
    let message = Message::new(instructions, Some(&address(22)));
    VersionedTransaction {
        signatures: vec![Signature::default(); usize::from(message.header.num_required_signatures)],
        message: VersionedMessage::Legacy(message),
    }
}

fn encoded(tx: &VersionedTransaction) -> String {
    BASE64.encode(wincode::serialize(tx).unwrap())
}

fn decode(tx: &VersionedTransaction) -> TransactionReport {
    parse_serialized(
        &encoded(tx),
        Network::Devnet,
        &IdlRegistry::bundled().unwrap(),
        None,
    )
    .unwrap()
}

fn fact<'a>(instruction: &'a InstructionReport, key: &str) -> Option<&'a str> {
    instruction
        .brief
        .as_ref()?
        .facts
        .iter()
        .find(|fact| fact.key == key)
        .map(|fact| fact.value.as_str())
}

#[test]
fn proposal_creation_shows_the_rbac_action_members_approve() {
    let report = decode(&proposal_transaction());
    assert!(
        report.validation_errors.is_empty(),
        "{:?}",
        report.validation_errors
    );
    let [create, open] = report.instructions.as_slice() else {
        panic!("expected two instructions");
    };

    assert!(create.decoded && create.contract_instruction);
    assert_eq!(create.program, "Squads Multisig");
    assert_eq!(create.instruction_name, "vault_transaction_create");
    assert_eq!(
        create.brief.as_ref().unwrap().headline,
        "Propose a vault transaction"
    );
    let vault = vault(address(10), 0).to_string();
    assert_eq!(
        fact(create, "vault"),
        Some(format!("{vault} (vault 0)").as_str())
    );
    assert_eq!(
        fact(create, "multisig"),
        Some(address(10).to_string().as_str())
    );
    assert_eq!(
        fact(create, "creator"),
        Some(address(21).to_string().as_str())
    );
    assert_eq!(fact(create, "proposed_instructions"), Some("1"));
    assert_eq!(fact(create, "other_signers"), None);

    let [proposed] = create.proposed_instructions.as_slice() else {
        panic!("expected one proposed instruction");
    };
    assert!(proposed.decoded && proposed.contract_instruction);
    assert_eq!(proposed.program, "RBAC");
    assert_eq!(proposed.instruction_name, "update_vault_config");
    assert_eq!(
        proposed.brief.as_ref().unwrap().headline,
        "Change Vault settings"
    );
    assert_eq!(fact(proposed, "entry_fee_bps"), Some("100 bps (1.00%)"));
    let signer = proposed
        .accounts
        .iter()
        .find(|account| account.signer)
        .unwrap();
    assert_eq!(signer.address, vault);

    assert_eq!(open.instruction_name, "proposal_create");
    assert_eq!(
        open.brief.as_ref().unwrap().headline,
        "Open a proposal for voting"
    );
    assert_eq!(fact(open, "transaction_index"), Some("7"));
    assert_eq!(
        fact(open, "proposal"),
        Some(address(23).to_string().as_str())
    );
}

#[test]
fn votes_and_executions_are_inspectable_on_their_own() {
    let multisig = address(10);
    for (name, headline) in [
        ("proposal_approve", "Approve a proposal"),
        ("proposal_reject", "Reject a proposal"),
        ("proposal_cancel", "Cancel an approved proposal"),
    ] {
        let report = decode(&transaction(&[proposal_vote(name, multisig)]));
        assert!(report.validation_errors.is_empty());
        let instruction = &report.instructions[0];
        assert_eq!(instruction.brief.as_ref().unwrap().headline, headline);
        assert_eq!(
            fact(instruction, "member"),
            Some(address(21).to_string().as_str())
        );
        assert_eq!(
            fact(instruction, "proposal"),
            Some(address(23).to_string().as_str())
        );
    }

    let execute = squads_instruction(
        "vault_transaction_execute",
        vec![
            AccountMeta::new_readonly(multisig, false),
            AccountMeta::new(address(23), false),
            AccountMeta::new_readonly(address(20), false),
            AccountMeta::new_readonly(address(21), true),
            // Remaining accounts replay the stored message.
            AccountMeta::new(vault(multisig, 0), false),
            AccountMeta::new(address(30), false),
        ],
        &[],
    );
    let report = decode(&transaction(&[execute]));
    let instruction = &report.instructions[0];
    assert!(instruction.decoded);
    assert_eq!(
        instruction.brief.as_ref().unwrap().headline,
        "Execute an approved vault transaction"
    );
    assert!(fact(instruction, "executed_instructions")
        .unwrap()
        .contains("inspect that transaction"));
    assert_eq!(instruction.accounts[4].name, "Additional account 5");
}

#[test]
fn configuration_proposals_list_every_change() {
    let mut args = 3_u32.to_le_bytes().to_vec();
    args.push(0); // AddMember
    args.extend_from_slice(address(40).as_ref());
    args.push(0b011); // Initiate | Vote
    args.push(2); // ChangeThreshold
    args.extend(2_u16.to_le_bytes());
    args.push(3); // SetTimeLock
    args.extend(3_600_u32.to_le_bytes());
    args.push(1);
    args.extend(borsh_bytes(b"rotate signer"));
    let create = squads_instruction(
        "config_transaction_create",
        vec![
            AccountMeta::new(address(10), false),
            AccountMeta::new(address(20), false),
            AccountMeta::new_readonly(address(21), true),
            AccountMeta::new(address(22), true),
            AccountMeta::new_readonly(SYSTEM.parse().unwrap(), false),
        ],
        &args,
    );
    let report = decode(&transaction(&[create, proposal_create(address(10), 8)]));
    assert!(report.validation_errors.is_empty());
    let instruction = &report.instructions[0];
    assert_eq!(
        instruction.brief.as_ref().unwrap().headline,
        "Propose a multisig configuration change"
    );
    assert_eq!(
        fact(instruction, "action_1"),
        Some(format!("Add member {} (Initiate, Vote)", address(40)).as_str())
    );
    assert_eq!(fact(instruction, "action_2"), Some("Change threshold to 2"));
    assert_eq!(
        fact(instruction, "action_3"),
        Some("Set time lock to 3600 seconds")
    );
    assert_eq!(fact(instruction, "memo"), Some("rotate signer"));
}

#[test]
fn unreadable_proposals_are_validation_errors_without_summaries() {
    let multisig = address(10);
    let rbac = rbac_config_change(vault(multisig, 0));
    // The RBAC change with its only account loaded from a lookup table.
    let mut lookup = vec![1, 1, 0, 2];
    lookup.extend_from_slice(vault(multisig, 0).as_ref());
    lookup.extend_from_slice(rbac.program_id.as_ref());
    lookup.extend([1, 1, 1, 2]);
    lookup.extend_from_slice(&(rbac.data.len() as u16).to_le_bytes());
    lookup.extend_from_slice(&rbac.data);
    lookup.push(1);
    lookup.extend_from_slice(address(50).as_ref());
    lookup.extend([1, 9, 0]);
    for (message, note) in [
        (vec![1, 1, 0, 2], "could not be read"),
        (lookup, "unresolved lookup-table"),
    ] {
        let report = decode(&transaction(&[vault_transaction_create(
            multisig, &message, None,
        )]));
        assert_eq!(report.validation_errors.len(), 1, "{note}");
        let create = &report.instructions[0];
        let incomplete = if note == "could not be read" {
            create
        } else {
            assert!(create.decoded);
            assert!(report.validation_errors[0].starts_with("Proposed instruction 1.1"));
            &create.proposed_instructions[0]
        };
        assert!(!incomplete.decoded);
        assert!(incomplete.brief.is_none());
        assert!(incomplete
            .arguments
            .iter()
            .any(|argument| argument.value.contains(note)));
    }
}

#[test]
fn signers_other_than_the_vault_and_nested_proposals_are_shown() {
    let inner_multisig = address(11);
    let outer_multisig = address(10);
    // The outer vault is a member of the inner multisig and votes through a proposal.
    let mut approve = proposal_vote("proposal_approve", inner_multisig);
    approve.accounts[1].pubkey = vault(outer_multisig, 0);
    let memo = Instruction {
        program_id: "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr"
            .parse()
            .unwrap(),
        accounts: vec![AccountMeta::new_readonly(address(60), true)],
        data: b"co-signed".to_vec(),
    };
    let message = squads_message(vault(outer_multisig, 0), &[approve, memo]);
    let report = decode(&transaction(&[vault_transaction_create(
        outer_multisig,
        &message,
        Some("vote"),
    )]));
    assert!(
        report.validation_errors.is_empty(),
        "{:?}",
        report.validation_errors
    );
    let create = &report.instructions[0];
    assert_eq!(fact(create, "proposed_instructions"), Some("2"));
    assert_eq!(
        fact(create, "other_signers"),
        Some(address(60).to_string().as_str())
    );
    assert_eq!(fact(create, "memo"), Some("vote"));

    let [nested, memo] = create.proposed_instructions.as_slice() else {
        panic!("expected two proposed instructions");
    };
    assert_eq!(
        nested.brief.as_ref().unwrap().headline,
        "Approve a proposal"
    );
    assert_eq!(
        fact(nested, "member"),
        Some(vault(outer_multisig, 0).to_string().as_str())
    );
    assert_eq!(memo.program, "Memo Program");
    assert!(!memo.contract_instruction);
}

#[test]
fn squads_instruction_mutations_never_panic_or_summarize_incomplete_instructions() {
    let bytes = BASE64.decode(encoded(&proposal_transaction())).unwrap();
    let registry = IdlRegistry::bundled().unwrap();
    fn check(instructions: &[InstructionReport]) {
        for instruction in instructions {
            assert!(instruction.decoded || instruction.brief.is_none());
            check(&instruction.proposed_instructions);
        }
    }
    for index in 0..bytes.len() {
        let mut mutation = bytes.clone();
        mutation[index] ^= 0xff;
        for input in [BASE64.encode(&bytes[..index]), BASE64.encode(mutation)] {
            if let Ok(report) = parse_serialized(&input, Network::Devnet, &registry, None) {
                check(&report.instructions);
            }
        }
    }
}

/// The README's Squads example is this test's proposal. Regenerate it with
/// `UPDATE_EXAMPLES=1 cargo test -p transaction-parser --test squads`.
#[test]
fn checked_in_example_is_the_curator_proposal() {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join(EXAMPLE);
    let expected = format!("{}\n", encoded(&proposal_transaction()));
    if std::env::var_os("UPDATE_EXAMPLES").is_some() {
        std::fs::write(&path, &expected).unwrap();
    }
    assert_eq!(std::fs::read_to_string(&path).unwrap(), expected);
}
