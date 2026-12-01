//! SIMD-0385 fixture with a v1 header, an RBAC action, and Memo padding.
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use solana_message::{v0, v1, VersionedMessage};
use solana_transaction::versioned::VersionedTransaction;
use transaction_parser::{parse_serialized, IdlRegistry, Network, MAX_TRANSACTION_BYTES};

const V1: &str = include_str!("../examples/update-vault-config-v1.base64");

fn fixture() -> VersionedTransaction {
    wincode::deserialize_exact(&BASE64.decode(V1.trim()).unwrap()).unwrap()
}

#[test]
fn full_size_v1_decodes_in_every_encoding_and_preserves_header_values() {
    let registry = IdlRegistry::bundled().unwrap();
    let bytes = BASE64.decode(V1.trim()).unwrap();
    assert_eq!(bytes.len(), MAX_TRANSACTION_BYTES);
    assert_eq!(bytes[0], 0x81);
    assert_eq!(wincode::serialize(&fixture()).unwrap(), bytes);

    for input in [
        V1.trim().to_owned(),
        V1.trim().trim_end_matches('=').to_owned(),
        bs58::encode(&bytes).into_string(),
        hex::encode(&bytes),
        format!("0X{}", hex::encode(&bytes)),
        bytes.iter().map(|byte| format!("{byte:02x} ")).collect(),
    ] {
        let report = parse_serialized(&input, Network::Devnet, &registry, None).unwrap();
        assert_eq!(report.version, "Version 1");
        assert!(report.validation_errors.is_empty());
        assert!(report.warnings.is_empty()); // V1 addresses are all inline.
        assert_eq!(report.instructions.len(), 2);
        assert_eq!(report.signers.len(), 1);
        let instruction = &report.instructions[0];
        assert_eq!(instruction.instruction_name, "update_vault_config");
        assert_eq!(
            instruction.brief.as_ref().unwrap().facts[0].value,
            "100 bps (1.00%)"
        );
        assert_eq!(instruction.accounts.len(), 4);
        assert!(instruction.accounts[1].writable);
        assert_eq!(instruction.accounts[2].address, report.signers[0]);
        assert!(instruction.accounts[2].signer);
        assert!(!report.instructions[1].contract_instruction);
        let config = &report.transaction_config;
        assert_eq!(config.len(), 4);
        assert_eq!(config[0].value, "1000 lamports");
        assert_eq!(config[1].raw_value, 200_000);
        assert_eq!(config[2].raw_value, 67_108_864);
        assert_eq!(config[3].raw_value, 32_768);
        assert!(report.fee.is_none()); // Header priority fee is not the recorded total fee.
    }
}

#[test]
fn omitted_v1_config_is_distinct_from_explicit_values() {
    let registry = IdlRegistry::bundled().unwrap();
    let mut tx = fixture();
    let VersionedMessage::V1(message) = &mut tx.message else {
        unreachable!()
    };
    message.config = v1::TransactionConfig::empty();
    let report = parse_serialized(
        &hex::encode(wincode::serialize(&tx).unwrap()),
        Network::Devnet,
        &registry,
        None,
    )
    .unwrap();
    assert!(report
        .transaction_config
        .iter()
        .all(|field| field.raw_value.is_null()));
    assert_eq!(
        report.transaction_config[0].value,
        "Not set (default: 0 lamports)"
    );
    assert_eq!(
        report.transaction_config[1].value,
        "Not set (default: 0 CU)"
    );
    assert_eq!(
        report.transaction_config[2].value,
        "Not set (default: 0 bytes)"
    );
    assert_eq!(
        report.transaction_config[3].value,
        "Not set (default: 32768 bytes)"
    );

    let VersionedMessage::V1(message) = &mut tx.message else {
        unreachable!()
    };
    message.instructions.pop(); // Make space to restore header fields.
    message.config = v1::TransactionConfig::empty()
        .with_priority_fee(u64::MAX)
        .with_compute_unit_limit(0);
    let report = parse_serialized(
        &hex::encode(wincode::serialize(&tx).unwrap()),
        Network::Devnet,
        &registry,
        None,
    )
    .unwrap();
    assert_eq!(
        report.transaction_config[0].value,
        "18446744073709551615 lamports"
    );
    assert_eq!(report.transaction_config[1].value, "0 CU");
}

#[test]
fn transaction_size_limit_depends_on_the_wire_version() {
    let registry = IdlRegistry::bundled().unwrap();
    let mut too_large = BASE64.decode(V1.trim()).unwrap();
    too_large.push(0);
    let error =
        parse_serialized(&hex::encode(too_large), Network::Devnet, &registry, None).unwrap_err();
    assert!(error.contains("v1 transaction exceeds its 4096-byte limit"));

    let mut tx = fixture();
    let VersionedMessage::V1(message) = tx.message else {
        unreachable!()
    };
    tx.message = VersionedMessage::Legacy(solana_message::Message {
        header: message.header,
        account_keys: message.account_keys,
        recent_blockhash: message.lifetime_specifier,
        instructions: message.instructions,
    });
    // The same large payload remains invalid in both older formats.
    for version in 0..2 {
        if version == 1 {
            let VersionedMessage::Legacy(message) = tx.message else {
                unreachable!()
            };
            tx.message = VersionedMessage::V0(v0::Message {
                header: message.header,
                account_keys: message.account_keys,
                recent_blockhash: message.recent_blockhash,
                instructions: message.instructions,
                address_table_lookups: Vec::new(),
            });
        }
        let bytes = wincode::serialize(&tx).unwrap();
        assert!(bytes.len() > 1232);
        assert!(bytes.len() < 4096);
        let error =
            parse_serialized(&hex::encode(bytes), Network::Devnet, &registry, None).unwrap_err();
        assert!(error.contains("legacy/v0 transaction exceeds its 1232-byte limit"));

        // A transaction at the old limit must still work after the SDK change.
        let mut at_limit = tx.clone();
        let instructions = match &mut at_limit.message {
            VersionedMessage::Legacy(message) => &mut message.instructions,
            VersionedMessage::V0(message) => &mut message.instructions,
            _ => unreachable!(),
        };
        let payload = &mut instructions.last_mut().unwrap().data;
        payload.truncate(payload.len() - (wincode::serialize(&tx).unwrap().len() - 1232));
        let bytes = wincode::serialize(&at_limit).unwrap();
        assert_eq!(bytes.len(), 1232);
        assert!(parse_serialized(&hex::encode(bytes), Network::Devnet, &registry, None).is_ok());
    }
}

#[test]
fn malformed_v1_headers_and_signatures_do_not_produce_reports() {
    let registry = IdlRegistry::bundled().unwrap();
    let mut tx = fixture();
    let VersionedMessage::V1(message) = &mut tx.message else {
        unreachable!()
    };
    message.instructions.pop();
    let bytes = wincode::serialize(&tx).unwrap();
    for (offset, value) in [
        (0, 0x82),    // Unsupported version.
        (1, 2),       // Header asks for a second signature that is absent.
        (4, 0b00001), // Only half of the priority-fee bit pair.
        (7, 0x80),    // Unknown config bit.
        (41, 65),     // Too many inline addresses.
    ] {
        let mut malformed = bytes.clone();
        malformed[offset] = value;
        assert!(
            parse_serialized(&hex::encode(malformed), Network::Devnet, &registry, None).is_err()
        );
    }
    for end in 0..bytes.len() {
        assert!(parse_serialized(
            &hex::encode(&bytes[..end]),
            Network::Devnet,
            &registry,
            None
        )
        .is_err());
    }
    let mut trailing = bytes;
    trailing.push(0);
    assert!(parse_serialized(&hex::encode(trailing), Network::Devnet, &registry, None).is_err());
}
