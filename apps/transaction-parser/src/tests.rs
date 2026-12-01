use super::*;
use crate::briefs::protocol_brief;
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use serde_json::json;

#[test]
fn presents_vault_config_as_a_decision_brief() {
    let arguments = vec![FieldReport {
        key: "params".to_owned(),
        name: "params".to_owned(),
        value: "entry_fee_bps: 100".to_owned(),
        raw_value: json!({
            "compliance_authority": null,
            "min_investment": null,
            "entry_fee_bps": 100,
            "exit_fee_bps": null,
            "price_tolerance_bps": null,
            "fee_recipient": null,
            "offboard_destination": null
        }),
    }];

    let brief = protocol_brief("update_vault_config", &arguments, &[]).unwrap();

    assert_eq!(brief.headline, "Change Vault settings");
    assert_eq!(brief.facts.len(), 1);
    assert_eq!(brief.facts[0].label, "Entry fee");
    assert_eq!(brief.facts[0].value, "100 bps (1.00%)");
}

#[test]
fn instruction_data_decodes_the_same_at_any_deployment_address() {
    use solana_message::VersionedMessage;
    let registry = IdlRegistry::bundled().unwrap();
    for address in [
        bs58::encode([71; 32]).into_string(),
        bs58::encode([72; 32]).into_string(),
        // Even the other contract's original address cannot override the data.
        "EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa".to_owned(),
    ] {
        let mut tx = sample_nonce_transaction();
        let VersionedMessage::Legacy(message) = &mut tx.message else {
            unreachable!()
        };
        let program_index = usize::from(message.instructions[1].program_id_index);
        message.account_keys[program_index] = address.parse().unwrap();
        let report = parse_serialized(
            &BASE64.encode(wincode::serialize(&tx).unwrap()),
            Network::Devnet,
            &registry,
            None,
        )
        .unwrap();
        assert!(report.validation_errors.is_empty());
        assert_eq!(
            report.instructions[0].instruction_name,
            "advance_nonce_account"
        );
        let instruction = &report.instructions[1];
        assert_eq!(instruction.program_id, address);
        assert_eq!(instruction.program, "RBAC");
        assert_eq!(instruction.instruction_name, "update_vault_config");
        assert_eq!(instruction.title, "update_vault_config");
        assert_eq!(instruction.arguments[0].name, "params");
        assert!(instruction.arguments[0]
            .value
            .contains("entry_fee_bps: 100"));
        assert!(instruction
            .arguments
            .iter()
            .any(|field| field.name == "expires_at"));
        assert!(instruction
            .accounts
            .iter()
            .any(|account| account.name == "vault_authority"));
        assert_eq!(instruction.arguments[0].raw_value["entry_fee_bps"], 100);
        assert_eq!(
            instruction.brief.as_ref().unwrap().headline,
            "Change Vault settings"
        );
    }
}

#[test]
fn reported_deposit_snapshot_matches_rbac_without_a_deployment_address() {
    let registry = IdlRegistry::bundled().unwrap();
    let input = include_str!("../tests/fixtures/deposit-snapshot.base64");
    let report = parse_serialized(input, Network::Devnet, &registry, None).unwrap();

    assert!(report.validation_errors.is_empty());
    assert_eq!(report.instructions.len(), 4);
    assert_eq!(
        report.instructions[0].instruction_name,
        "advance_nonce_account"
    );
    for (instruction, name) in report.instructions[1..].iter().zip([
        "create_deposit_snapshot",
        "add_to_deposit_snapshot",
        "seal_deposit_snapshot",
    ]) {
        assert!(instruction.decoded);
        assert_eq!(instruction.program, "RBAC");
        assert_eq!(instruction.instruction_name, name);
        assert_eq!(
            instruction.program_id,
            "8hi28CaoJ56Tht9YFwFgK1WtfyaP2Gg1dnYZq6Zf4zAd"
        );
        assert!(instruction.arguments.iter().any(|argument| {
            argument.key == "expires_at" && argument.raw_value == 1_789_399_064_i64
        }));
    }
    assert_eq!(report.instructions[2].accounts.len(), 6);
}

#[test]
fn ambiguous_or_malformed_schema_matches_never_get_summaries() {
    use solana_message::VersionedMessage;
    for (schema_count, data, note) in [
        (1, vec![34, 0], "1 trailing byte"),
        (2, vec![34], "Ambiguous instruction"),
        (2, vec![34, 0], "no candidate schema fully decodes"),
    ] {
        let mut registry = IdlRegistry::default();
        for name in ["rbac", "vault"].into_iter().take(schema_count) {
            registry
                .add_json(
                    &json!({
                        "metadata": {"name": name},
                        "instructions": [{"name": "update_vault_config", "discriminator": [34],
                            "accounts": [{"name": "vault"}], "args": []}]
                    })
                    .to_string(),
                )
                .unwrap();
        }
        let mut tx: solana_transaction::versioned::VersionedTransaction =
            wincode::deserialize_exact(&BASE64.decode(sample_rbac_config_transaction()).unwrap())
                .unwrap();
        let VersionedMessage::Legacy(message) = &mut tx.message else {
            unreachable!()
        };
        message.instructions[0].data = data;
        let report = parse_serialized(
            &BASE64.encode(wincode::serialize(&tx).unwrap()),
            Network::Devnet,
            &registry,
            None,
        )
        .unwrap();
        assert_eq!(report.validation_errors.len(), 1);
        let instruction = &report.instructions[0];
        assert!(!instruction.decoded);
        assert!(instruction.brief.is_none());
        assert!(instruction
            .arguments
            .iter()
            .any(|argument| argument.value.contains(note)));
        assert!(!instruction.raw_data.is_empty());
        assert!(!instruction.accounts.is_empty());
        if schema_count == 1 {
            // A unique malformed match still identifies its schema and accounts
            // for inspection, but must never become a successful summary.
            assert_eq!(instruction.schema_name.as_deref(), Some("rbac"));
            assert_eq!(instruction.instruction_name, "update_vault_config");
            assert_eq!(instruction.accounts[0].key, "vault");
        }
    }
}

#[test]
fn all_three_encodings_produce_the_same_complete_report() {
    let registry = IdlRegistry::bundled().unwrap();
    let bytes = BASE64.decode(sample_rbac_config_transaction()).unwrap();
    let inputs = [
        BASE64.encode(&bytes),
        BASE64.encode(&bytes).trim_end_matches('=').to_owned(),
        bs58::encode(&bytes).into_string(),
        hex::encode(&bytes),
        format!("0X{}", hex::encode(&bytes)),
        BASE64
            .encode(&bytes)
            .as_bytes()
            .chunks(60)
            .map(|chunk| std::str::from_utf8(chunk).unwrap())
            .collect::<Vec<_>>()
            .join("\n"),
    ];
    for input in inputs {
        let report = parse_serialized(&input, Network::Devnet, &registry, None).unwrap();
        assert!(report.validation_errors.is_empty());
        assert_eq!(report.status, "Not checked on-chain");
        let instruction = &report.instructions[0];
        assert_eq!(instruction.instruction_name, "update_vault_config");
        assert_eq!(instruction.arguments[0].raw_value["entry_fee_bps"], 100);
        assert_eq!(instruction.arguments[1].key, "expires_at");
        assert_eq!(instruction.arguments[1].raw_value, 0);
        assert_eq!(instruction.accounts.len(), 4);
        assert_eq!(instruction.accounts[2].address, report.signers[0]);
    }
}

#[test]
fn mismatched_signature_counts_are_rejected() {
    let registry = IdlRegistry::bundled().unwrap();
    let bytes = BASE64.decode(sample_rbac_config_transaction()).unwrap();
    let mut unsigned = vec![0];
    unsigned.extend_from_slice(&bytes[65..]);
    let error =
        parse_serialized(&BASE64.encode(unsigned), Network::Devnet, &registry, None).unwrap_err();
    assert!(error.contains("structure is malformed"));
}

#[test]
fn version_zero_lookup_accounts_must_resolve_before_a_summary_is_shown() {
    let registry = IdlRegistry::bundled().unwrap();
    let mut bytes = BASE64.decode(sample_rbac_config_transaction()).unwrap();
    let vault_index = bytes.len() - 21;
    bytes[vault_index] = 5; // Replace the static Vault address with a loaded address.
    bytes.insert(65, 0x80); // Version 0 message prefix, after signatures.
    bytes.push(1); // One lookup table.
    bytes.extend([9; 32]);
    bytes.extend([1, 0, 0]); // One writable index, no readonly indexes.
    let input = BASE64.encode(bytes);
    let offline = parse_serialized(&input, Network::Devnet, &registry, None).unwrap();
    assert_eq!(offline.version, "Version 0");
    assert_eq!(offline.validation_errors.len(), 1);
    assert!(offline.instructions[0].brief.is_none());
    assert!(offline.instructions[0].accounts[1]
        .address
        .contains("Unresolved"));

    let details = OnChainDetails {
        loaded_addresses: vec!["29xcyAqt8DzUqhavwAZmbQnz87MVthPgVoqrKYD5qr4f".to_owned()],
        ..Default::default()
    };
    let resolved = parse_serialized(&input, Network::Devnet, &registry, Some(details)).unwrap();
    assert!(resolved.validation_errors.is_empty());
    assert!(resolved.instructions[0].brief.is_some());
    assert!(resolved.instructions[0].accounts[1].writable);
}

#[test]
fn config_summary_includes_optional_account_changes_but_not_anchor_sentinels() {
    let registry = IdlRegistry::bundled().unwrap();
    let bytes = BASE64.decode(sample_rbac_config_transaction()).unwrap();
    let mut tx: solana_transaction::versioned::VersionedTransaction =
        wincode::deserialize_exact(&bytes).unwrap();
    let solana_transaction::VersionedMessage::Legacy(message) = &mut tx.message else {
        unreachable!()
    };
    // Fee recipient omitted using the RBAC program sentinel; offramp supplied.
    message.instructions[0].accounts.extend([4, 1, 4]);
    let report = parse_serialized(
        &BASE64.encode(wincode::serialize(&tx).unwrap()),
        Network::Devnet,
        &registry,
        None,
    )
    .unwrap();
    let instruction = &report.instructions[0];
    assert!(instruction.accounts[4].omitted);
    assert!(!instruction.accounts[5].omitted);
    let brief = instruction.brief.as_ref().unwrap();
    assert!(!brief.facts.iter().any(|fact| fact.label == "Fee recipient"));
    let destination = brief
        .facts
        .iter()
        .find(|fact| fact.label == "Offramp destination")
        .unwrap();
    assert_eq!(destination.value, instruction.accounts[5].address);
}

#[test]
fn stablecoin_values_keep_full_integer_precision_without_assuming_a_mint() {
    let arguments = vec![FieldReport {
        key: "params".to_owned(),
        name: "Params".to_owned(),
        value: String::new(),
        raw_value: json!({"stablecoin_amount": u64::MAX, "proposal_id": 42}),
    }];
    let brief = protocol_brief("create_investment_proposal", &arguments, &[]).unwrap();
    assert_eq!(brief.facts[0].value, "18446744073709551615 base units");
}

#[test]
fn accepts_a_serialized_rbac_transaction() {
    let registry = IdlRegistry::bundled().unwrap();
    let report = parse_serialized(
        &sample_rbac_config_transaction(),
        Network::Devnet,
        &registry,
        None,
    )
    .unwrap();

    assert_eq!(report.instructions.len(), 1);
    assert!(report.instructions[0].contract_instruction);
    assert!(report.instructions[0].decoded);
    assert!(report.validation_errors.is_empty());
    assert_eq!(
        report.instructions[0].brief.as_ref().unwrap().facts.len(),
        1
    );
}

#[test]
fn malformed_instruction_data_never_gets_a_decision_brief() {
    let registry = IdlRegistry::bundled().unwrap();
    let mut bytes = BASE64.decode(sample_rbac_config_transaction()).unwrap();
    let data_length_index = bytes.len() - 18;
    assert_eq!(bytes[data_length_index], 17);
    bytes[data_length_index] = 18;
    bytes.push(0xff);

    let report = parse_serialized(&BASE64.encode(bytes), Network::Devnet, &registry, None).unwrap();
    let instruction = &report.instructions[0];
    assert!(!instruction.decoded);
    assert!(instruction.brief.is_none());
    assert!(instruction.arguments[0]
        .value
        .contains("no candidate schema fully decodes"));
    assert_eq!(report.validation_errors.len(), 1);
    assert!(report.validation_errors[0].contains("could not be fully decoded"));
}

#[test]
fn missing_required_accounts_never_get_a_decision_brief() {
    let registry = IdlRegistry::bundled().unwrap();
    let mut bytes = BASE64.decode(sample_rbac_config_transaction()).unwrap();
    let account_count_index = bytes.len() - 23;
    assert_eq!(bytes[account_count_index], 4);
    bytes[account_count_index] = 3;
    bytes.remove(account_count_index + 4);

    let report = parse_serialized(&BASE64.encode(bytes), Network::Devnet, &registry, None).unwrap();
    let instruction = &report.instructions[0];
    assert!(!instruction.decoded);
    assert!(instruction.brief.is_none());
    assert!(instruction
        .arguments
        .iter()
        .any(|argument| argument.value.contains("no candidate schema fully decodes")));
    assert_eq!(report.validation_errors.len(), 1);
    assert!(report.validation_errors[0].contains("could not be fully decoded"));
}

#[test]
fn reports_actual_message_writable_privileges() {
    let registry = IdlRegistry::bundled().unwrap();
    let report = parse_serialized(
        &sample_rbac_config_transaction(),
        Network::Devnet,
        &registry,
        None,
    )
    .unwrap();
    let accounts = &report.instructions[0].accounts;

    assert!(!accounts[0].writable);
    assert!(accounts[1].writable);
    assert!(accounts[2].writable);
    assert!(!accounts[3].writable);
}

#[test]
fn malicious_transaction_mutation_corpus_never_panics() {
    let registry = IdlRegistry::bundled().unwrap();
    let seed = BASE64.decode(sample_rbac_config_transaction()).unwrap();
    let mut corpus = vec![Vec::new(), vec![0], vec![0xff; 1_232]];

    for end in 0..seed.len() {
        corpus.push(seed[..end].to_vec());
    }
    for index in 0..seed.len() {
        let mut mutation = seed.clone();
        mutation[index] ^= 0xff;
        corpus.push(mutation);
    }
    for suffix in [vec![0], vec![0xff], vec![0; 32]] {
        let mut mutation = seed.clone();
        mutation.extend(suffix);
        corpus.push(mutation);
    }

    for malicious_bytes in corpus {
        let encoded = BASE64.encode(malicious_bytes);
        let outcome = std::panic::catch_unwind(|| {
            parse_serialized(&encoded, Network::Devnet, &registry, None)
        });
        let report = outcome.expect("untrusted transaction bytes must never panic");
        if let Ok(report) = report {
            for instruction in report
                .instructions
                .iter()
                .filter(|instruction| instruction.contract_instruction && !instruction.decoded)
            {
                assert!(instruction.brief.is_none());
            }
        }
    }
}

pub(crate) fn sample_rbac_config_transaction() -> String {
    include_str!("../examples/update-vault-config.base64")
        .trim()
        .to_owned()
}

fn sample_nonce_transaction() -> solana_transaction::versioned::VersionedTransaction {
    use solana_message::{compiled_instruction::CompiledInstruction, VersionedMessage};

    let bytes = BASE64.decode(sample_rbac_config_transaction()).unwrap();
    let mut tx: solana_transaction::versioned::VersionedTransaction =
        wincode::deserialize_exact(&bytes).unwrap();
    let VersionedMessage::Legacy(message) = &mut tx.message else {
        unreachable!()
    };
    let system_index = message.account_keys.len() as u8;
    for address in [
        "11111111111111111111111111111111",
        "SysvarRecentB1ockHashes11111111111111111111",
    ] {
        message.account_keys.push(address.parse().unwrap());
    }
    message.header.num_readonly_unsigned_accounts += 2;
    message.instructions.insert(
        0,
        CompiledInstruction {
            program_id_index: system_index,
            // Reuse the fixture's writable account and signer for offline decoding.
            accounts: vec![1, system_index + 1, 0],
            data: vec![4, 0, 0, 0],
        },
    );
    tx
}

#[test]
fn durable_nonce_advance_is_decoded_alongside_the_rbac_action() {
    use solana_message::{v0, VersionedMessage};

    let registry = IdlRegistry::bundled().unwrap();
    let legacy = sample_nonce_transaction();
    let mut versioned = legacy.clone();
    let VersionedMessage::Legacy(message) = versioned.message else {
        unreachable!()
    };
    versioned.message = VersionedMessage::V0(v0::Message {
        header: message.header,
        account_keys: message.account_keys,
        recent_blockhash: message.recent_blockhash,
        instructions: message.instructions,
        address_table_lookups: Vec::new(),
    });

    for tx in [legacy, versioned] {
        let report = parse_serialized(
            &BASE64.encode(wincode::serialize(&tx).unwrap()),
            Network::Devnet,
            &registry,
            None,
        )
        .unwrap();
        assert!(report.validation_errors.is_empty());
        let nonce = &report.instructions[0];
        assert_eq!(nonce.instruction_name, "advance_nonce_account");
        assert_eq!(nonce.title, "Advance durable nonce");
        assert!(nonce.decoded);
        assert!(!nonce.contract_instruction);
        assert_eq!(nonce.accounts[0].name, "Nonce account");
        assert!(nonce.accounts[0].writable);
        assert_eq!(nonce.accounts[2].name, "Nonce authority");
        assert!(nonce.accounts[2].signer);
        assert_eq!(nonce.accounts[2].address, report.signers[0]);
        assert!(nonce.arguments.is_empty()); // Nonce advancement has no transfer amount.
        assert_eq!(
            report.instructions[1].instruction_name,
            "update_vault_config"
        );
        assert!(report.instructions[1].brief.is_some());
    }
}

#[test]
fn nonce_recognition_requires_exact_instruction_data_and_complete_accounts() {
    use solana_message::VersionedMessage;

    let registry = IdlRegistry::bundled().unwrap();
    for case in [
        "transfer",
        "truncated",
        "trailing",
        "other_program",
        "missing_authority",
    ] {
        let mut tx = sample_nonce_transaction();
        let VersionedMessage::Legacy(message) = &mut tx.message else {
            unreachable!()
        };
        let instruction = &mut message.instructions[0];
        match case {
            "transfer" => {
                instruction.data = vec![2, 0, 0, 0];
                instruction.data.extend(1_000_u64.to_le_bytes());
            }
            "truncated" => {
                instruction.data.pop();
            }
            "trailing" => instruction.data.push(0),
            "other_program" => {
                message.account_keys[instruction.program_id_index as usize] =
                    "ComputeBudget111111111111111111111111111111"
                        .parse()
                        .unwrap();
            }
            "missing_authority" => {
                instruction.accounts.pop();
            }
            _ => unreachable!(),
        }
        let report = parse_serialized(
            &BASE64.encode(wincode::serialize(&tx).unwrap()),
            Network::Devnet,
            &registry,
            None,
        )
        .unwrap();
        assert!(!report.instructions[0].decoded, "{case}");
        if case == "missing_authority" {
            assert_eq!(report.validation_errors.len(), 1);
        } else {
            assert_ne!(
                report.instructions[0].title, "Advance durable nonce",
                "{case}"
            );
        }
    }
}

fn sample_compute_budget_transaction(
    data: &[Vec<u8>],
) -> solana_transaction::versioned::VersionedTransaction {
    use solana_message::{compiled_instruction::CompiledInstruction, VersionedMessage};

    let bytes = BASE64.decode(sample_rbac_config_transaction()).unwrap();
    let mut tx: solana_transaction::versioned::VersionedTransaction =
        wincode::deserialize_exact(&bytes).unwrap();
    let VersionedMessage::Legacy(message) = &mut tx.message else {
        unreachable!()
    };
    let program_index = message.account_keys.len() as u8;
    message.account_keys.push(
        "ComputeBudget111111111111111111111111111111"
            .parse()
            .unwrap(),
    );
    message.header.num_readonly_unsigned_accounts += 1;
    for (position, data) in data.iter().enumerate() {
        message.instructions.insert(
            position,
            CompiledInstruction {
                program_id_index: program_index,
                accounts: Vec::new(),
                data: data.clone(),
            },
        );
    }
    tx
}

#[test]
fn compute_budget_instructions_are_decoded_alongside_the_rbac_action() {
    let registry = IdlRegistry::bundled().unwrap();
    let with_tag = |tag: u8, value: &[u8]| [&[tag], value].concat();
    let tx = sample_compute_budget_transaction(&[
        with_tag(1, &(256 * 1024_u32).to_le_bytes()),
        with_tag(2, &200_000_u32.to_le_bytes()),
        with_tag(3, &50_000_u64.to_le_bytes()),
        with_tag(4, &65_536_u32.to_le_bytes()),
    ]);
    let report = parse_serialized(
        &BASE64.encode(wincode::serialize(&tx).unwrap()),
        Network::Devnet,
        &registry,
        None,
    )
    .unwrap();

    assert!(report.validation_errors.is_empty());
    for (instruction, (name, title, key, value, raw)) in report.instructions.iter().zip([
        (
            "request_heap_frame",
            "Request heap frame",
            "bytes",
            "262144 bytes",
            262_144,
        ),
        (
            "set_compute_unit_limit",
            "Set compute unit limit",
            "units",
            "200000 CU",
            200_000,
        ),
        (
            "set_compute_unit_price",
            "Set compute unit price",
            "micro_lamports",
            "50000 micro-lamports per CU",
            50_000,
        ),
        (
            "set_loaded_accounts_data_size_limit",
            "Set account data limit",
            "bytes",
            "65536 bytes",
            65_536,
        ),
    ]) {
        assert!(instruction.decoded, "{name}");
        assert!(!instruction.contract_instruction);
        assert_eq!(instruction.program, "Compute Budget Program");
        assert_eq!(instruction.instruction_name, name);
        assert_eq!(instruction.title, title);
        assert_eq!(instruction.arguments.len(), 1);
        assert_eq!(instruction.arguments[0].key, key);
        assert_eq!(instruction.arguments[0].value, value);
        assert_eq!(instruction.arguments[0].raw_value, raw);
        assert!(instruction.accounts.is_empty());
    }
    assert_eq!(
        report.instructions[4].instruction_name,
        "update_vault_config"
    );
    assert!(report.instructions[4].brief.is_some());
}

#[test]
fn compute_budget_recognition_requires_exact_instruction_data() {
    let registry = IdlRegistry::bundled().unwrap();
    let limit = || [&[2_u8][..], &200_000_u32.to_le_bytes()].concat();
    for (case, data) in [
        ("empty", Vec::new()),
        ("deprecated_request_units", [&[0_u8][..], &[0; 8]].concat()),
        ("unknown_tag", [&[5_u8][..], &[0; 4]].concat()),
        ("truncated", limit()[..4].to_vec()),
        ("trailing", [limit(), vec![0]].concat()),
        // A unit price is a u64, so a u32-sized value is malformed.
        ("short_price", [&[3_u8][..], &[0; 4]].concat()),
    ] {
        let tx = sample_compute_budget_transaction(&[data]);
        let report = parse_serialized(
            &BASE64.encode(wincode::serialize(&tx).unwrap()),
            Network::Devnet,
            &registry,
            None,
        )
        .unwrap();
        let instruction = &report.instructions[0];
        assert!(!instruction.decoded, "{case}");
        assert!(instruction.instruction_name.is_empty(), "{case}");
        assert_eq!(instruction.title, "Compute Budget Program", "{case}");
    }
}
