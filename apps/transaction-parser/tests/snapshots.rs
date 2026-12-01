//! Snapshot schema collisions, using the captured batch with synthetic arguments.
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use solana_transaction::{versioned::VersionedTransaction, VersionedMessage};
use transaction_parser::{parse_serialized, IdlRegistry, Network, TransactionReport};

fn batch(redemption: bool) -> VersionedTransaction {
    let mut tx: VersionedTransaction = wincode::deserialize_exact(
        &BASE64
            .decode(include_str!("fixtures/deposit-snapshot.base64").trim())
            .unwrap(),
    )
    .unwrap();
    if redemption {
        let VersionedMessage::Legacy(message) = &mut tx.message else {
            unreachable!()
        };
        for (instruction, tag) in message.instructions[1..].iter_mut().zip([21, 22, 23]) {
            instruction.data[0] = tag; // RBAC create/add/seal redemption snapshot
        }
    }
    tx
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

#[test]
fn redemption_batch_and_standalone_seal_resolve_the_overlapping_schema() {
    let mut tx = batch(true);
    let report = decode(&tx);
    assert!(
        report.validation_errors.is_empty(),
        "{:?}",
        report.validation_errors
    );
    for (instruction, expected) in report.instructions[1..].iter().zip([
        "create_redemption_snapshot",
        "add_to_redemption_snapshot",
        "seal_snapshot",
    ]) {
        assert_eq!(instruction.instruction_name, expected);
        assert_eq!(instruction.schema_name.as_deref(), Some("rbac"));
        assert!(instruction.brief.is_some());
    }
    let VersionedMessage::Legacy(message) = &mut tx.message else {
        unreachable!()
    };
    message.instructions = vec![message.instructions[3].clone()];
    let report = decode(&tx);
    assert!(report.validation_errors.is_empty());
    assert_eq!(report.instructions[0].instruction_name, "seal_snapshot");
}

#[test]
fn native_redemption_creation_is_not_mistaken_for_an_rbac_seal() {
    let mut tx = batch(true);
    let VersionedMessage::Legacy(message) = &mut tx.message else {
        unreachable!()
    };
    let mut create = message.instructions[1].clone();
    let accounts = &create.accounts;
    create.program_id_index = accounts[3]; // invoked Vault program
    create.accounts = vec![
        accounts[1],
        accounts[2],
        accounts[4],
        accounts[5],
        accounts[6],
    ];
    create.data[0] = 23; // Vault create_redemption_snapshot
    create.data.truncate(9); // snapshot id, without an RBAC expiry
    message.instructions = vec![create];
    let report = decode(&tx);
    assert!(
        report.validation_errors.is_empty(),
        "{:?}",
        report.validation_errors
    );
    assert_eq!(
        report.instructions[0].instruction_name,
        "create_redemption_snapshot"
    );
    assert_eq!(report.instructions[0].schema_name.as_deref(), Some("vault"));
}
