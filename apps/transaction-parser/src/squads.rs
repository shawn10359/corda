//! Squads v4 multisig support: its fixed program identity, the vault address a
//! proposal executes as, and the compact message format that carries proposed
//! instructions.
//!
//! `vault_transaction_create`, `batch_add_transaction`, and a complete
//! `transaction_buffer_create` take the proposed instructions as opaque
//! `bytes`, so the IDL alone cannot show what members are asked to approve.
//! The format is Squads' own: smaller than a Solana message, with single-byte
//! lengths and no blockhash.
//!
//! ```text
//! u8   num_signers
//! u8   num_writable_signers
//! u8   num_writable_non_signers
//! u8   len(account_keys)          then len x 32 bytes
//! u8   len(instructions)          then each:
//!        u8  program_id_index
//!        u8  len(account_indexes)  then len x u8
//!        u16 len(data)             then len bytes
//! u8   len(address_table_lookups)  then each:
//!        32 bytes  table address
//!        u8  len(writable_indexes) then len x u8
//!        u8  len(readonly_indexes) then len x u8
//! ```
//!
//! `packages/program-clients/src/squads/message.rs` encodes the same format and
//! is tested byte-for-byte against the official SDK. The tests here decode
//! those SDK fixtures.
use crate::transaction::{MessageAccount, MessageAccounts};
use crate::FieldReport;
use serde_json::Value;
use sha2::{Digest, Sha256};
use solana_address::Address;

/// The same address on every cluster, so unlike Vault and RBAC, the Squads
/// schema is matched by program address rather than inferred from data.
pub(crate) const SQUADS_PROGRAM_ID: &str = "SQDS4ep65T869zMMBKyuUq6aD6EgTu8psMjkvj52pCf";
/// The `metadata.name` of the bundled Squads IDL.
pub(crate) const SQUADS_IDL_NAME: &str = "squads_multisig_program";

#[derive(Debug)]
pub(crate) struct VaultMessage {
    pub(crate) accounts: MessageAccounts,
    pub(crate) instructions: Vec<CompiledInstruction>,
}

#[derive(Debug)]
pub(crate) struct CompiledInstruction {
    pub(crate) program_id_index: u8,
    pub(crate) account_indexes: Vec<u8>,
    pub(crate) data: Vec<u8>,
}

/// The serialized message a decoded Squads instruction proposes, if it carries
/// one in full. Buffers split over several transactions and messages already
/// stored on-chain are not part of the instruction, so they return `None`.
pub(crate) fn proposed_message(
    instruction_name: &str,
    arguments: &[FieldReport],
) -> Option<Result<Vec<u8>, String>> {
    let args = arguments
        .iter()
        .find(|argument| argument.key == "args")
        .map(|argument| &argument.raw_value)?;
    let bytes = |key: &str| {
        args.get(key)
            .and_then(Value::as_str)
            .and_then(|value| hex::decode(value).ok())
    };
    match instruction_name {
        "vault_transaction_create" | "batch_add_transaction" => Some(
            bytes("transaction_message")
                .ok_or_else(|| "The proposed transaction message could not be read".to_owned()),
        ),
        "transaction_buffer_create" => {
            let buffer = bytes("buffer")?;
            let final_size = args.get("final_buffer_size").and_then(Value::as_u64)?;
            if buffer.len() as u64 != final_size {
                return None;
            }
            let expected_hash = args
                .get("final_buffer_hash")
                .and_then(Value::as_array)?
                .iter()
                .map(|byte| byte.as_u64().and_then(|byte| u8::try_from(byte).ok()))
                .collect::<Option<Vec<_>>>()?;
            Some(if Sha256::digest(&buffer).as_slice() == expected_hash {
                Ok(buffer)
            } else {
                Err("The buffer does not match its final_buffer_hash, so Squads will not accept it as a transaction message".to_owned())
            })
        }
        _ => None,
    }
}

pub(crate) fn decode_vault_message(bytes: &[u8]) -> Result<VaultMessage, String> {
    let mut reader = Reader(bytes);
    let num_signers = usize::from(reader.u8()?);
    let num_writable_signers = usize::from(reader.u8()?);
    let num_writable_non_signers = usize::from(reader.u8()?);
    let keys = (0..reader.u8()?)
        .map(|_| reader.address())
        .collect::<Result<Vec<_>, _>>()?;
    // Squads applies the same header checks when the message is stored.
    if num_signers > keys.len()
        || num_writable_signers > num_signers
        || num_writable_non_signers > keys.len() - num_signers
    {
        return Err("The message header does not fit its account keys".to_owned());
    }
    let instructions = (0..reader.u8()?)
        .map(|_| {
            let program_id_index = reader.u8()?;
            let accounts_len = usize::from(reader.u8()?);
            let account_indexes = reader.take(accounts_len)?.to_vec();
            let data_len = usize::from(reader.u16()?);
            let data = reader.take(data_len)?.to_vec();
            Ok(CompiledInstruction {
                program_id_index,
                account_indexes,
                data,
            })
        })
        .collect::<Result<Vec<_>, String>>()?;
    let lookups = (0..reader.u8()?)
        .map(|_| {
            let table = reader.address()?;
            let writable_len = usize::from(reader.u8()?);
            let writable = reader.take(writable_len)?.to_vec();
            let readonly_len = usize::from(reader.u8()?);
            let readonly = reader.take(readonly_len)?.to_vec();
            Ok((table, writable, readonly))
        })
        .collect::<Result<Vec<_>, String>>()?;
    if !reader.0.is_empty() {
        return Err(format!(
            "The message has {} trailing byte(s)",
            reader.0.len()
        ));
    }

    let mut accounts: Vec<_> = keys
        .into_iter()
        .enumerate()
        .map(|(index, address)| MessageAccount {
            address,
            resolved: true,
            signer: index < num_signers,
            writable: if index < num_signers {
                index < num_writable_signers
            } else {
                index - num_signers < num_writable_non_signers
            },
        })
        .collect();
    // Like a version-0 message, loaded addresses follow the static keys: every
    // table's writable entries, then every table's readonly entries.
    for writable in [true, false] {
        for (table, writable_indexes, readonly_indexes) in &lookups {
            let indexes = if writable {
                writable_indexes
            } else {
                readonly_indexes
            };
            accounts.extend(indexes.iter().map(|index| MessageAccount {
                address: format!("Lookup table {table} entry {index}"),
                resolved: false,
                signer: false,
                writable,
            }));
        }
    }
    Ok(VaultMessage {
        accounts: MessageAccounts::new(accounts),
        instructions,
    })
}

/// The address of vault `index` in `multisig`. The Squads program signs
/// proposed instructions as this vault PDA when it executes them, so this
/// address must hold the relevant RBAC permissions for those instructions.
pub(crate) fn vault_address(multisig: &str, index: u8) -> Option<String> {
    let multisig: Address = multisig.parse().ok()?;
    squads_pda(&[multisig.as_ref(), b"vault", &[index]])
}

/// A Squads PDA from `seeds`, after the `b"multisig"` prefix all of them share.
fn squads_pda(seeds: &[&[u8]]) -> Option<String> {
    let program: Address = SQUADS_PROGRAM_ID.parse().ok()?;
    let seeds: Vec<&[u8]> = [b"multisig".as_slice()]
        .into_iter()
        .chain(seeds.iter().copied())
        .collect();
    Address::try_find_program_address(&seeds, &program).map(|(address, _)| address.to_string())
}

/// Squads member permission bits, as its SDK's `Permission` map defines them.
pub(crate) fn format_permissions(mask: u8) -> String {
    let mut names: Vec<String> = [(1, "Initiate"), (2, "Vote"), (4, "Execute")]
        .into_iter()
        .filter(|(bit, _)| mask & bit != 0)
        .map(|(_, name)| name.to_owned())
        .collect();
    if mask & !0b111 != 0 {
        names.push(format!("unknown bits {:#010b}", mask & !0b111));
    }
    if names.is_empty() {
        "No permissions".to_owned()
    } else {
        names.join(", ")
    }
}

struct Reader<'a>(&'a [u8]);

impl<'a> Reader<'a> {
    fn take(&mut self, count: usize) -> Result<&'a [u8], String> {
        if count > self.0.len() {
            return Err("The message ends before its declared contents".to_owned());
        }
        let (taken, rest) = self.0.split_at(count);
        self.0 = rest;
        Ok(taken)
    }

    fn u8(&mut self) -> Result<u8, String> {
        Ok(self.take(1)?[0])
    }

    fn u16(&mut self) -> Result<u16, String> {
        Ok(u16::from_le_bytes([self.u8()?, self.u8()?]))
    }

    fn address(&mut self) -> Result<String, String> {
        Ok(bs58::encode(self.take(32)?).into_string())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde::Deserialize;

    #[derive(Deserialize)]
    struct SdkCase {
        name: String,
        payer: String,
        instructions: Vec<SdkInstruction>,
        expected: String,
    }

    #[derive(Deserialize)]
    struct SdkInstruction {
        program_id: String,
        accounts: Vec<SdkAccount>,
        data: String,
    }

    #[derive(Deserialize)]
    struct SdkAccount {
        pubkey: String,
        is_signer: bool,
        is_writable: bool,
    }

    /// Bytes produced by `@sqds/multisig`'s own encoder, independent of this
    /// decoder. Every instruction must come back with the accounts, flags, and
    /// data the SDK was given. The vault is the message's signer.
    #[test]
    fn decodes_messages_encoded_by_the_official_sdk() {
        let cases: Vec<SdkCase> = serde_json::from_str(include_str!(
            "../../../packages/program-clients/tests/fixtures/squads_message.json"
        ))
        .unwrap();
        assert!(!cases.is_empty());
        for case in cases {
            let message = decode_vault_message(&hex::decode(&case.expected).unwrap())
                .unwrap_or_else(|error| panic!("{}: {error}", case.name));
            assert_eq!(message.instructions.len(), case.instructions.len());
            let payer = message.accounts.get(0).unwrap();
            assert_eq!(payer.address, case.payer, "{}", case.name);
            assert!(payer.signer && payer.writable, "{}", case.name);
            for (decoded, expected) in message.instructions.iter().zip(&case.instructions) {
                let program = message.accounts.get(decoded.program_id_index).unwrap();
                assert_eq!(program.address, expected.program_id, "{}", case.name);
                assert_eq!(hex::encode(&decoded.data), expected.data, "{}", case.name);
                assert_eq!(decoded.account_indexes.len(), expected.accounts.len());
                for (index, account) in decoded.account_indexes.iter().zip(&expected.accounts) {
                    let actual = message.accounts.get(*index).unwrap();
                    assert_eq!(actual.address, account.pubkey, "{}", case.name);
                    // The SDK promotes an account to the strongest role any
                    // instruction gives it, so flags may only be widened.
                    assert!(actual.signer || !account.is_signer, "{}", case.name);
                    assert!(actual.writable || !account.is_writable, "{}", case.name);
                }
            }
        }
    }

    #[test]
    fn rejects_truncated_inconsistent_and_trailing_messages() {
        let key = [7_u8; 32];
        let mut valid = vec![1, 1, 0, 1];
        valid.extend(key);
        valid.extend([1, 0, 1, 0, 2, 0, 0xaa, 0xbb, 0]);
        assert!(decode_vault_message(&valid).is_ok());

        for length in 0..valid.len() {
            assert!(decode_vault_message(&valid[..length]).is_err(), "{length}");
        }
        let mut trailing = valid.clone();
        trailing.push(0);
        assert!(decode_vault_message(&trailing)
            .unwrap_err()
            .contains("trailing"));
        for header in [[2, 0, 0], [1, 2, 0], [1, 1, 1]] {
            let mut inconsistent = valid.clone();
            inconsistent[..3].copy_from_slice(&header);
            assert!(decode_vault_message(&inconsistent)
                .unwrap_err()
                .contains("header"));
        }
    }

    #[test]
    fn lookup_table_accounts_follow_static_keys_writable_first() {
        let mut bytes = vec![1, 1, 0, 1];
        bytes.extend([7_u8; 32]);
        bytes.push(0);
        bytes.push(2);
        for (table, writable, readonly) in [([8_u8; 32], 3, 4), ([9_u8; 32], 5, 6)] {
            bytes.extend(table);
            bytes.extend([1, writable, 1, readonly]);
        }
        let message = decode_vault_message(&bytes).unwrap();
        let table = |byte: u8| bs58::encode([byte; 32]).into_string();
        for (index, expected, writable) in [
            (1, format!("Lookup table {} entry 3", table(8)), true),
            (2, format!("Lookup table {} entry 5", table(9)), true),
            (3, format!("Lookup table {} entry 4", table(8)), false),
            (4, format!("Lookup table {} entry 6", table(9)), false),
        ] {
            let account = message.accounts.get(index).unwrap();
            assert_eq!(account.address, expected);
            assert!(!account.resolved && !account.signer);
            assert_eq!(account.writable, writable);
        }
    }

    #[test]
    fn derives_squads_addresses() {
        // The program config account deployed on every cluster.
        assert_eq!(
            squads_pda(&[b"program_config"]).unwrap(),
            "BSTq9w3kZwNwpBXJEvTZz2G9ZTNyKBvoSeXMvwb4cNZr"
        );
        let multisig = bs58::encode([3_u8; 32]).into_string();
        let vault_0 = vault_address(&multisig, 0).unwrap();
        assert_ne!(vault_0, vault_address(&multisig, 1).unwrap());
        assert_eq!(vault_0, vault_address(&multisig, 0).unwrap());
        assert!(vault_address("not an address", 0).is_none());
    }

    #[test]
    fn names_each_permission_bit() {
        assert_eq!(format_permissions(7), "Initiate, Vote, Execute");
        assert_eq!(format_permissions(2), "Vote");
        assert_eq!(format_permissions(0), "No permissions");
        assert_eq!(
            format_permissions(0b1000_0001),
            "Initiate, unknown bits 0b10000000"
        );
    }
}
