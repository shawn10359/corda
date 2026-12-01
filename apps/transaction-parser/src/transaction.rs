//! Pure transaction decoding: encoding → Solana message → IDL instructions.
use crate::formatting::{contract_name, format_block_time, format_lamports};
use crate::idl::{ExpectedAccount, SuppliedAccount};
use crate::solana::{known_program, COMPUTE_BUDGET_PROGRAM_ID, SYSTEM_PROGRAM_ID};
use crate::squads::{self, SQUADS_IDL_NAME};
use crate::{
    AccountReport, BalanceChange, FieldReport, IdlRegistry, InstructionReport, Network,
    OnChainDetails, TransactionReport,
};
use base64::{
    engine::general_purpose::{STANDARD as BASE64, STANDARD_NO_PAD},
    Engine,
};
use serde_json::Value;
use solana_message::v1;
use solana_transaction::{versioned::VersionedTransaction, VersionedMessage};

// Legacy and v0 retain the packet limit; v1 has a different envelope and limit.
const MAX_LEGACY_TRANSACTION_BYTES: usize = 1_232;
pub const MAX_TRANSACTION_BYTES: usize = v1::MAX_TRANSACTION_SIZE;
// Room for a full v1 transaction as hex, plus a prefix and line breaks.
pub const MAX_ENCODED_INPUT_BYTES: usize = 12 * 1024;
// A proposal can propose another multisig's proposal; the size limit already
// bounds this, but the report stays readable with an explicit depth.
const MAX_PROPOSAL_NESTING: usize = 3;

/// Every account a compiled message can reference, by index, with the signer
/// and writable flags that message gives it.
#[derive(Debug)]
pub(crate) struct MessageAccounts(Vec<MessageAccount>);

#[derive(Debug)]
pub(crate) struct MessageAccount {
    /// The address, or a description of a lookup-table entry when `resolved`
    /// is false.
    pub(crate) address: String,
    pub(crate) resolved: bool,
    pub(crate) signer: bool,
    pub(crate) writable: bool,
}

impl MessageAccounts {
    pub(crate) fn new(accounts: Vec<MessageAccount>) -> Self {
        Self(accounts)
    }

    /// Static keys, then lookup-table addresses when the RPC supplied them.
    fn from_message(message: &VersionedMessage, loaded_addresses: &[String]) -> Self {
        let static_keys = message.static_account_keys();
        let lookup_entries: usize = message.address_table_lookups().map_or(0, |lookups| {
            lookups
                .iter()
                .map(|lookup| lookup.writable_indexes.len() + lookup.readonly_indexes.len())
                .sum()
        });
        let count = static_keys.len() + lookup_entries.max(loaded_addresses.len());
        Self(
            (0..count)
                .map(|index| {
                    let address = static_keys
                        .get(index)
                        .map(ToString::to_string)
                        .or_else(|| loaded_addresses.get(index - static_keys.len()).cloned());
                    MessageAccount {
                        resolved: address.is_some(),
                        address: address.unwrap_or_else(|| unresolved_address(index)),
                        signer: message.is_signer(index),
                        writable: message.is_maybe_writable_with_reserved_addresses(
                            index,
                            None::<&std::collections::HashSet<_>>,
                        ),
                    }
                })
                .collect(),
        )
    }

    pub(crate) fn get(&self, index: u8) -> Option<&MessageAccount> {
        self.0.get(usize::from(index))
    }

    fn address(&self, index: u8) -> String {
        self.get(index).map_or_else(
            || unresolved_address(usize::from(index)),
            |account| account.address.clone(),
        )
    }

    fn is_resolved(&self, index: u8) -> bool {
        self.get(index).is_some_and(|account| account.resolved)
    }
}

/// Decodes one of hexadecimal, base58, or base64 serialized transaction forms.
pub(crate) fn decode_serialized(
    input: &str,
    network: Network,
    registry: &IdlRegistry,
    on_chain: Option<OnChainDetails>,
) -> Result<TransactionReport, String> {
    let (bytes, source) = decode_serialized_bytes(input)?;
    let transaction = deserialize_transaction(&bytes)
        .map_err(|error| format!("This is not a valid serialized Solana transaction: {error}"))?;
    transaction
        .sanitize()
        .map_err(|error| format!("The transaction structure is malformed: {error}"))?;

    build_report(transaction, network, registry, source, on_chain)
}

fn build_report(
    transaction: VersionedTransaction,
    network: Network,
    registry: &IdlRegistry,
    source: String,
    on_chain: Option<OnChainDetails>,
) -> Result<TransactionReport, String> {
    let mut account_keys: Vec<String> = transaction
        .message
        .static_account_keys()
        .iter()
        .map(ToString::to_string)
        .collect();
    if let Some(details) = &on_chain {
        account_keys.extend(details.loaded_addresses.iter().cloned());
    }

    let signers = transaction
        .message
        .static_account_keys()
        .iter()
        .enumerate()
        .filter(|(index, _)| transaction.message.is_signer(*index))
        .map(|(_, address)| address.to_string())
        .collect::<Vec<_>>();
    let message_accounts = MessageAccounts::from_message(
        &transaction.message,
        on_chain
            .as_ref()
            .map_or(&[], |details| details.loaded_addresses.as_slice()),
    );
    let instructions = transaction
        .message
        .instructions()
        .iter()
        .enumerate()
        .map(|(ordinal, instruction)| {
            parse_instruction(
                ordinal + 1,
                instruction.program_id_index,
                &instruction.accounts,
                &instruction.data,
                &message_accounts,
                registry,
                0,
            )
        })
        .collect::<Vec<_>>();

    if !instructions
        .iter()
        .any(|instruction| instruction.contract_instruction)
    {
        return Err(
            "No instruction matches the bundled Vault, RBAC, or Squads schemas. This inspector is scoped to the contracts bundled with this repository."
                .to_owned(),
        );
    }
    let mut validation_errors = Vec::new();
    collect_validation_errors(&instructions, "", &mut validation_errors);
    let mut warnings = Vec::new();
    if transaction
        .message
        .address_table_lookups()
        .is_some_and(|lookups| !lookups.is_empty())
        && on_chain.is_none()
    {
        warnings.push(
            "This versioned transaction uses address lookup tables. The serialized form does not contain the resolved lookup-table addresses, so any affected account is shown as unresolved. Paste the transaction signature to resolve them from the selected network."
                .to_owned(),
        );
    }
    let balance_changes = on_chain
        .as_ref()
        .map(|details| {
            balance_changes(&account_keys, &details.pre_balances, &details.post_balances)
        })
        .unwrap_or_default();
    let transaction_config = match &transaction.message {
        VersionedMessage::V1(message) => v1_config_fields(&message.config),
        _ => Vec::new(),
    };
    let version = match transaction.message {
        VersionedMessage::Legacy(_) => "Legacy".to_owned(),
        VersionedMessage::V0(_) => "Version 0".to_owned(),
        VersionedMessage::V1(_) => "Version 1".to_owned(),
    };
    let default_status = "Not checked on-chain".to_owned();
    Ok(TransactionReport {
        network,
        source,
        transaction_id: on_chain.as_ref().map(|details| details.signature.clone()),
        status: on_chain
            .as_ref()
            .map(|details| details.status.clone())
            .unwrap_or(default_status),
        fee: on_chain
            .as_ref()
            .and_then(|details| details.fee_lamports)
            .map(format_lamports),
        slot: on_chain
            .as_ref()
            .and_then(|details| details.slot)
            .map(|slot| slot.to_string()),
        timestamp: on_chain
            .as_ref()
            .and_then(|details| details.block_time)
            .map(format_block_time),
        signers,
        instructions,
        balance_changes,
        validation_errors,
        warnings,
        version,
        transaction_config,
    })
}

/// Proposed instructions are checked like top-level ones: approving a proposal
/// whose contents cannot be read is as unsafe as signing them directly.
fn collect_validation_errors(
    instructions: &[InstructionReport],
    prefix: &str,
    errors: &mut Vec<String>,
) {
    for instruction in instructions {
        let position = format!("{prefix}{}", instruction.ordinal);
        if !instruction.decoded
            && (instruction.contract_instruction
                || instruction.instruction_name == "advance_nonce_account")
        {
            let kind = if prefix.is_empty() {
                "Instruction"
            } else {
                "Proposed instruction"
            };
            errors.push(format!(
                "{kind} {position} could not be fully decoded ({}).",
                instruction.program
            ));
        }
        collect_validation_errors(
            &instruction.proposed_instructions,
            &format!("{position}."),
            errors,
        );
    }
}

fn v1_config_fields(config: &v1::TransactionConfig) -> Vec<FieldReport> {
    [
        (
            "priority_fee",
            "Priority fee",
            config.priority_fee,
            0,
            "lamports",
        ),
        (
            "compute_unit_limit",
            "Compute unit limit",
            config.compute_unit_limit.map(u64::from),
            0,
            "CU",
        ),
        (
            "loaded_accounts_data_size_limit",
            "Account data limit",
            config.loaded_accounts_data_size_limit.map(u64::from),
            0,
            "bytes",
        ),
        (
            "heap_size",
            "Heap size",
            config.heap_size.map(u64::from),
            u64::from(v1::DEFAULT_HEAP_SIZE),
            "bytes",
        ),
    ]
    .into_iter()
    .map(|(key, name, value, default, unit)| FieldReport {
        key: key.to_owned(),
        name: name.to_owned(),
        value: value.map_or_else(
            || format!("Not set (default: {default} {unit})"),
            |value| format!("{value} {unit}"),
        ),
        raw_value: value.map_or(Value::Null, Value::from),
    })
    .collect()
}

fn parse_instruction(
    ordinal: usize,
    program_id_index: u8,
    account_indexes: &[u8],
    data: &[u8],
    message: &MessageAccounts,
    registry: &IdlRegistry,
    depth: usize,
) -> InstructionReport {
    let program_id = message.address(program_id_index);
    let known_program = known_program(&program_id);
    let supplied_accounts: Vec<_> = account_indexes
        .iter()
        .map(|index| {
            let account = message.get(*index);
            SuppliedAccount {
                address: account
                    .filter(|account| account.resolved)
                    .map(|account| account.address.as_str()),
                signer: account.is_some_and(|account| account.signer),
                writable: account.is_some_and(|account| account.writable),
            }
        })
        .collect();
    let (matched, resolution_error) =
        match registry.resolve_instruction(&program_id, data, &supplied_accounts) {
            Ok(matched) => (matched, None),
            Err(error) => (None, Some(error)),
        };
    let schema_name = matched.as_ref().map(|matched| matched.schema.name.clone());
    let contract_instruction = matched
        .as_ref()
        .is_some_and(|matched| matched.schema.is_supported_program())
        || resolution_error.is_some();

    let (instruction_name, program, title, mut decoded, mut arguments, expected_accounts) =
        if let Some(matched) = matched {
            let (arguments, decoded) = match matched.arguments {
                Ok(arguments) => (arguments, true),
                Err(error) => (vec![note("decode_note", "Decode note", error)], false),
            };
            (
                matched.instruction.name.clone(),
                contract_name(&matched.schema.name),
                matched.instruction.name.clone(),
                decoded,
                arguments,
                matched.accounts,
            )
        } else if program_id == SYSTEM_PROGRAM_ID && data == 4_u32.to_le_bytes() {
            // SystemInstruction::AdvanceNonceAccount is a bincode u32 enum tag
            // with no arguments. It is native to Solana, not an Anchor IDL.
            (
                "advance_nonce_account".to_owned(),
                "System Program".to_owned(),
                "Advance durable nonce".to_owned(),
                true,
                Vec::new(),
                [
                    ("nonce_account", "Nonce account"),
                    ("recent_blockhashes", "Recent blockhashes sysvar"),
                    ("nonce_authority", "Nonce authority"),
                ]
                .into_iter()
                .map(|(key, name)| ExpectedAccount {
                    key: key.to_owned(),
                    name: name.to_owned(),
                    optional: false,
                    signer: key == "nonce_authority",
                    writable: key == "nonce_account",
                    native_address: None,
                })
                .collect(),
            )
        } else if let Some((name, title, argument)) = compute_budget_instruction(&program_id, data)
        {
            (
                name.to_owned(),
                "Compute Budget Program".to_owned(),
                title.to_owned(),
                true,
                vec![argument],
                Vec::new(),
            )
        } else {
            let title = known_program
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| "Unrecognized program instruction".to_owned());
            (
                String::new(),
                known_program.unwrap_or("Unknown program").to_owned(),
                title,
                false,
                Vec::new(),
                Vec::new(),
            )
        };

    if let Some(error) = resolution_error {
        arguments.push(note("decode_note", "Decode note", error));
    }

    let missing = expected_accounts
        .iter()
        .enumerate()
        .filter(|(position, account)| !account.optional && *position >= account_indexes.len())
        .count();
    if missing > 0 {
        decoded = false;
        arguments.push(note(
            "account_note",
            "Account note",
            format!("Instruction is missing {missing} account(s) required by this instruction"),
        ));
    }

    let unresolved = account_indexes
        .iter()
        .chain([&program_id_index])
        .filter(|index| !message.is_resolved(**index))
        .count();
    if unresolved > 0 {
        decoded = false;
        arguments.push(note(
            "account_note",
            "Account note",
            format!("Instruction has {unresolved} unresolved lookup-table account(s); their addresses are not present in the serialized transaction"),
        ));
    }

    let accounts: Vec<AccountReport> = account_indexes
        .iter()
        .enumerate()
        .map(|(position, index)| {
            let expected = expected_accounts.get(position);
            let account = message.get(*index);
            let address = message.address(*index);
            AccountReport {
                key: expected
                    .map(|account| account.key.clone())
                    .unwrap_or_default(),
                name: expected
                    .map(|account| account.name.clone())
                    .unwrap_or_else(|| format!("Additional account {}", position + 1)),
                omitted: expected.is_some_and(|account| account.optional) && address == program_id,
                address,
                signer: account.is_some_and(|account| account.signer),
                writable: account.is_some_and(|account| account.writable),
            }
        })
        .collect();

    let mut proposed_instructions = Vec::new();
    if decoded && schema_name.as_deref() == Some(SQUADS_IDL_NAME) {
        match decode_proposal(&instruction_name, &arguments, registry, depth) {
            Ok(instructions) => proposed_instructions = instructions,
            Err(error) => {
                decoded = false;
                arguments.push(note("proposal_note", "Proposal note", error));
            }
        }
    }

    InstructionReport {
        ordinal,
        instruction_name,
        program,
        program_id,
        schema_name,
        title,
        decoded,
        contract_instruction,
        brief: None,
        arguments,
        accounts,
        proposed_instructions,
        raw_data: if data.is_empty() {
            "No instruction data".to_owned()
        } else {
            hex::encode(data)
        },
    }
}

/// The instructions a decoded Squads instruction proposes, or none when it
/// carries no complete message. An unreadable proposal is an error: approving
/// it would approve contents nobody reviewed.
fn decode_proposal(
    instruction_name: &str,
    arguments: &[FieldReport],
    registry: &IdlRegistry,
    depth: usize,
) -> Result<Vec<InstructionReport>, String> {
    let Some(message) = squads::proposed_message(instruction_name, arguments) else {
        return Ok(Vec::new());
    };
    let proposed = message
        .and_then(|bytes| squads::decode_vault_message(&bytes))
        .map_err(|error| format!("The proposed instructions could not be read: {error}"))?;
    if depth >= MAX_PROPOSAL_NESTING {
        return Err(format!(
            "Proposals nested more than {MAX_PROPOSAL_NESTING} levels deep are not decoded"
        ));
    }
    Ok(proposed
        .instructions
        .iter()
        .enumerate()
        .map(|(ordinal, instruction)| {
            parse_instruction(
                ordinal + 1,
                instruction.program_id_index,
                &instruction.account_indexes,
                &instruction.data,
                &proposed.accounts,
                registry,
                depth + 1,
            )
        })
        .collect())
}

/// ComputeBudgetInstruction is a borsh enum: a one-byte tag, then one
/// little-endian integer. It takes no accounts. Tag 0 is a deprecated request
/// the runtime rejects, so it stays undecoded.
fn compute_budget_instruction(
    program_id: &str,
    data: &[u8],
) -> Option<(&'static str, &'static str, FieldReport)> {
    if program_id != COMPUTE_BUDGET_PROGRAM_ID {
        return None;
    }
    let (&tag, value) = data.split_first()?;
    let (name, title, key, label, unit) = match tag {
        1 => (
            "request_heap_frame",
            "Request heap frame",
            "bytes",
            "Heap size",
            "bytes",
        ),
        2 => (
            "set_compute_unit_limit",
            "Set compute unit limit",
            "units",
            "Compute unit limit",
            "CU",
        ),
        3 => (
            "set_compute_unit_price",
            "Set compute unit price",
            "micro_lamports",
            "Compute unit price",
            "micro-lamports per CU",
        ),
        4 => (
            "set_loaded_accounts_data_size_limit",
            "Set account data limit",
            "bytes",
            "Account data limit",
            "bytes",
        ),
        _ => return None,
    };
    let value = if tag == 3 {
        u64::from_le_bytes(value.try_into().ok()?)
    } else {
        u64::from(u32::from_le_bytes(value.try_into().ok()?))
    };
    Some((
        name,
        title,
        FieldReport {
            key: key.to_owned(),
            name: label.to_owned(),
            value: format!("{value} {unit}"),
            raw_value: Value::from(value),
        },
    ))
}

fn note(key: &str, name: &str, text: String) -> FieldReport {
    FieldReport {
        key: key.to_owned(),
        name: name.to_owned(),
        raw_value: Value::String(text.clone()),
        value: text,
    }
}

fn decode_serialized_bytes(input: &str) -> Result<(Vec<u8>, String), String> {
    validate_input_size(input)?;
    let compact: String = input
        .chars()
        .filter(|character| !character.is_whitespace())
        .collect();
    if compact.is_empty() {
        return Err("Paste a serialized transaction or a transaction signature".to_owned());
    }
    let hex_value = compact
        .strip_prefix("0x")
        .or_else(|| compact.strip_prefix("0X"))
        .unwrap_or(&compact);
    if !hex_value.is_empty()
        && hex_value.len().is_multiple_of(2)
        && hex_value
            .chars()
            .all(|character| character.is_ascii_hexdigit())
    {
        let bytes = hex::decode(hex_value)
            .map_err(|error| format!("Invalid hexadecimal transaction: {error}"))?;
        validate_transaction_size(&bytes)?;
        return Ok((bytes, "Hexadecimal serialized transaction".to_owned()));
    }

    let mut attempts = Vec::new();
    if let Ok(bytes) = BASE64
        .decode(&compact)
        .or_else(|_| STANDARD_NO_PAD.decode(&compact))
    {
        attempts.push((bytes, "Base64 serialized transaction".to_owned()));
    }
    if let Ok(bytes) = bs58::decode(&compact).into_vec() {
        attempts.push((bytes, "Base58 serialized transaction".to_owned()));
    }
    let transaction = attempts
        .into_iter()
        .find(|(bytes, _)| deserialize_transaction(bytes).is_ok())
        .ok_or_else(|| {
            "Could not recognize a valid hexadecimal, base58, or base64 serialized transaction"
                .to_owned()
        })?;
    validate_transaction_size(&transaction.0)?;
    Ok(transaction)
}

pub(crate) fn looks_like_signature(input: &str) -> bool {
    validate_signature(input.trim()).is_ok()
}

pub(crate) fn validate_input_size(input: &str) -> Result<(), String> {
    if input.len() > MAX_ENCODED_INPUT_BYTES {
        return Err(format!(
            "Input exceeds the {MAX_ENCODED_INPUT_BYTES}-byte inspection limit"
        ));
    }
    Ok(())
}

fn validate_transaction_size(bytes: &[u8]) -> Result<(), String> {
    let (version, limit) = if bytes.first() == Some(&v1::V1_PREFIX) {
        ("v1", MAX_TRANSACTION_BYTES)
    } else {
        ("legacy/v0", MAX_LEGACY_TRANSACTION_BYTES)
    };
    if bytes.len() > limit {
        return Err(format!(
            "Serialized {version} transaction exceeds its {limit}-byte limit"
        ));
    }
    Ok(())
}

fn deserialize_transaction(bytes: &[u8]) -> Result<VersionedTransaction, String> {
    validate_transaction_size(bytes)?;
    // The SDK handles all three wire formats, including v1's signatures at the
    // end. Exact consumption prevents a report from omitting trailing bytes.
    wincode::deserialize_exact(bytes).map_err(|error| error.to_string())
}

pub(crate) fn validate_signature(signature: &str) -> Result<(), String> {
    if signature.len() > 88 {
        return Err("A transaction signature must encode exactly 64 bytes in base58".to_owned());
    }
    let bytes = bs58::decode(signature)
        .into_vec()
        .map_err(|_| "A transaction signature must be a base58 value".to_owned())?;
    if bytes.len() != 64 {
        return Err("A transaction signature must encode exactly 64 bytes in base58".to_owned());
    }
    Ok(())
}

fn unresolved_address(index: usize) -> String {
    format!("Unresolved lookup-table address #{index}")
}

fn balance_changes(keys: &[String], pre: &[u64], post: &[u64]) -> Vec<BalanceChange> {
    pre.iter()
        .zip(post)
        .enumerate()
        .filter_map(|(index, (before, after))| {
            let change = i128::from(*after) - i128::from(*before);
            (change != 0).then(|| BalanceChange {
                address: keys
                    .get(index)
                    .cloned()
                    .unwrap_or_else(|| unresolved_address(index)),
                change: format!(
                    "{sign}{} lamports ({sign}{}.{:09} SOL)",
                    change.unsigned_abs(),
                    change.unsigned_abs() / 1_000_000_000,
                    change.unsigned_abs() % 1_000_000_000,
                    sign = if change.is_positive() { "+" } else { "-" },
                ),
            })
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::tests::sample_rbac_config_transaction;

    #[test]
    fn chooses_hex_before_other_encodings() {
        let (bytes, source) = decode_serialized_bytes("0a0b").unwrap();
        assert_eq!(bytes, [10, 11]);
        assert_eq!(source, "Hexadecimal serialized transaction");
    }

    #[test]
    fn rejects_oversized_untrusted_input() {
        let error = decode_serialized_bytes(&"A".repeat(MAX_ENCODED_INPUT_BYTES + 1)).unwrap_err();
        assert!(error.contains("inspection limit"));

        let oversized_transaction = hex::encode(vec![0; MAX_LEGACY_TRANSACTION_BYTES + 1]);
        let error = decode_serialized_bytes(&oversized_transaction).unwrap_err();
        assert!(error.contains("1232-byte limit"));
    }

    #[test]
    fn requires_an_exact_solana_signature_length() {
        let signature = bs58::encode([0_u8; 64]).into_string();
        assert!(validate_signature(&signature).is_ok());

        let short_signature = bs58::encode([0_u8; 63]).into_string();
        assert!(validate_signature(&short_signature).is_err());
        assert!(validate_signature(&"1".repeat(89)).is_err());
    }

    #[test]
    fn rejects_trailing_serialized_transaction_bytes() {
        let mut bytes = BASE64.decode(sample_rbac_config_transaction()).unwrap();
        bytes.push(0xff);

        assert!(deserialize_transaction(&bytes).is_err());
    }
}
