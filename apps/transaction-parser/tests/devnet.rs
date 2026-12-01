//! Captured devnet transactions: expected names come from execution logs,
//! independently of the embedded IDLs. No RPC is needed to replay them.
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use serde::Deserialize;
use transaction_parser::{parse_serialized, IdlRegistry, Network};

const RBAC: &str = "8hi28CaoJ56Tht9YFwFgK1WtfyaP2Gg1dnYZq6Zf4zAd";
const VAULT: &str = "CMJrAswZsa4zcLnGNjqT1TBdqBfWkx96HF3JAndY4noa";

#[derive(Deserialize)]
struct Fixture {
    signature: String,
    transaction: String,
    expected: Vec<ExpectedInstruction>,
}

#[derive(Deserialize)]
struct ExpectedInstruction {
    program: String,
    name: String,
}

#[test]
fn captured_devnet_transaction_mutations_never_panic_or_summarize_incomplete_instructions() {
    let fixtures: Vec<Fixture> =
        serde_json::from_str(include_str!("fixtures/devnet-transactions.json")).unwrap();
    let registry = IdlRegistry::bundled().unwrap();
    for fixture in fixtures {
        let bytes = BASE64.decode(&fixture.transaction).unwrap();
        for index in 0..bytes.len() {
            let mut mutation = bytes.clone();
            mutation[index] ^= 0xff;
            for input in [BASE64.encode(&bytes[..index]), BASE64.encode(mutation)] {
                let result = std::panic::catch_unwind(|| {
                    parse_serialized(&input, Network::Devnet, &registry, None)
                })
                .unwrap_or_else(|_| {
                    panic!("{}: mutation at byte {index} panicked", fixture.signature)
                });
                if let Ok(report) = result {
                    for instruction in report.instructions {
                        if !instruction.decoded {
                            assert!(instruction.brief.is_none());
                        }
                    }
                }
            }
        }
    }
}

#[test]
fn confirmed_devnet_instructions_match_execution_logs_in_every_encoding() {
    let fixtures: Vec<Fixture> =
        serde_json::from_str(include_str!("fixtures/devnet-transactions.json")).unwrap();
    let registry = IdlRegistry::bundled().unwrap();
    for fixture in &fixtures {
        let bytes = BASE64.decode(&fixture.transaction).unwrap();
        for input in [
            fixture.transaction.clone(),
            bs58::encode(&bytes).into_string(),
            hex::encode(&bytes),
        ] {
            let report = parse_serialized(&input, Network::Devnet, &registry, None)
                .unwrap_or_else(|error| panic!("{}: {error}", fixture.signature));
            assert!(
                report.validation_errors.is_empty(),
                "{}: {:?}",
                fixture.signature,
                report.validation_errors
            );
            let instructions: Vec<_> = report
                .instructions
                .iter()
                .filter(|instruction| instruction.contract_instruction)
                .collect();
            assert_eq!(
                instructions.len(),
                fixture.expected.len(),
                "{}",
                fixture.signature
            );
            for (instruction, expected) in instructions.iter().zip(&fixture.expected) {
                assert!(instruction.decoded, "{}", fixture.signature);
                assert_eq!(
                    instruction.instruction_name, expected.name,
                    "{}",
                    fixture.signature
                );
                assert_eq!(
                    instruction.program.to_lowercase(),
                    expected.program,
                    "{}",
                    fixture.signature
                );
                assert_eq!(
                    instruction.program_id,
                    if expected.program == "rbac" {
                        RBAC
                    } else {
                        VAULT
                    }
                );
            }
        }
    }
}
