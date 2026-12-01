//! Embedded Anchor schemas and a bounded, IDL-driven Borsh decoder.
use crate::formatting::display_json;
use crate::solana::known_program;
use crate::squads::{SQUADS_IDL_NAME, SQUADS_PROGRAM_ID};
use crate::FieldReport;
use serde::Deserialize;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use std::collections::HashMap;

const MAX_DECODED_COLLECTION_ITEMS: usize = crate::MAX_TRANSACTION_BYTES;

#[derive(Clone, Debug, Eq, PartialEq, serde::Serialize)]
pub struct BundledIdlInfo {
    pub program: &'static str,
    pub sha256: String,
}

struct BundledIdl {
    program: &'static str,
    source: &'static str,
    program_id: Option<&'static str>,
}

/// The IDLs embedded in this binary, for both the registry and its manifest.
const BUNDLED_IDLS: [BundledIdl; 3] = [
    BundledIdl {
        program: "RBAC",
        source: include_str!(concat!(env!("OUT_DIR"), "/rbac.json")),
        program_id: None,
    },
    BundledIdl {
        program: "Vault",
        source: include_str!(concat!(env!("OUT_DIR"), "/vault.json")),
        program_id: None,
    },
    BundledIdl {
        program: "Squads v4",
        source: include_str!(concat!(env!("OUT_DIR"), "/squads_multisig.json")),
        program_id: Some(SQUADS_PROGRAM_ID),
    },
];

/// Returns the exact contract metadata embedded in this binary. Operators can
/// compare these hashes with generated Anchor artifacts without trusting a
/// mutable file mounted beside the process.
pub fn bundled_idl_manifest() -> Vec<BundledIdlInfo> {
    BUNDLED_IDLS
        .iter()
        .map(|idl| BundledIdlInfo {
            program: idl.program,
            sha256: hex::encode(Sha256::digest(idl.source)),
        })
        .collect()
}

#[derive(Clone, Debug, Default)]
pub struct IdlRegistry {
    programs: Vec<ProgramIdl>,
}

/// Keep schema selection and its decoded data together so callers cannot repeat
/// the match or decode against a different schema. A unique malformed match is
/// retained so the report can show its name, accounts, and decoding error.
pub(crate) struct InstructionMatch<'a> {
    pub(crate) schema: &'a ProgramIdl,
    pub(crate) instruction: &'a RawInstruction,
    pub(crate) arguments: Result<Vec<FieldReport>, String>,
    pub(crate) accounts: Vec<ExpectedAccount>,
}

impl IdlRegistry {
    /// Loads the generated IDLs embedded when this executable was built.
    pub fn bundled() -> Result<Self, String> {
        let mut registry = Self::default();
        for idl in &BUNDLED_IDLS {
            match idl.program_id {
                Some(program_id) => registry.add_json_pinned(idl.source, program_id)?,
                None => registry.add_json(idl.source)?,
            }
        }
        Ok(registry)
    }

    /// Registers a schema matched by instruction data at any program address.
    pub fn add_json(&mut self, source: &str) -> Result<(), String> {
        self.add_schema(source, None)
    }

    /// Registers a schema matched only at `program_id`, the one address it is
    /// deployed at. The IDL's own address metadata is never used.
    pub fn add_json_pinned(&mut self, source: &str, program_id: &str) -> Result<(), String> {
        self.add_schema(source, Some(program_id))
    }

    fn add_schema(&mut self, source: &str, program_id: Option<&str>) -> Result<(), String> {
        let idl: RawIdl = serde_json::from_str(source)
            .map_err(|error| format!("IDL is not valid JSON: {error}"))?;
        for (index, instruction) in idl.instructions.iter().enumerate() {
            if instruction.discriminator.is_empty() {
                return Err(format!(
                    "IDL instruction {} has an empty discriminator",
                    instruction.name
                ));
            }
            if let Some(conflict) = idl.instructions[..index].iter().find(|other| {
                instruction.discriminator.starts_with(&other.discriminator)
                    || other.discriminator.starts_with(&instruction.discriminator)
            }) {
                return Err(format!(
                    "IDL instructions {} and {} have ambiguous discriminators",
                    conflict.name, instruction.name
                ));
            }
        }

        let name = idl
            .metadata
            .and_then(|metadata| metadata.name)
            .unwrap_or_else(|| "Anchor program".to_owned());
        let types = idl
            .types
            .unwrap_or_default()
            .into_iter()
            .filter_map(|definition| {
                let name = definition
                    .get("name")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned)?;
                Some((name, definition))
            })
            .collect();

        if self.schema(&name).is_some() {
            return Err("IDL name is already registered".to_owned());
        }
        self.programs.push(ProgramIdl {
            name,
            program_id: program_id.map(ToOwned::to_owned),
            instructions: idl.instructions,
            types,
        });
        Ok(())
    }

    pub fn program_count(&self) -> usize {
        self.programs.len()
    }

    pub(crate) fn schema(&self, name: &str) -> Option<&ProgramIdl> {
        self.programs.iter().find(|idl| idl.name == name)
    }

    pub(crate) fn resolve_instruction(
        &self,
        address: &str,
        data: &[u8],
        accounts: &[SuppliedAccount<'_>],
    ) -> Result<Option<InstructionMatch<'_>>, String> {
        // Native instructions must never be interpreted as a contract merely
        // because a short discriminator happens to match.
        if known_program(address).is_some() || address.starts_with("Sysvar") {
            return Ok(None);
        }
        let pinned: Vec<_> = self
            .programs
            .iter()
            .filter(|schema| schema.program_id.as_deref() == Some(address))
            .collect();
        let schemas = if pinned.is_empty() {
            self.programs
                .iter()
                .filter(|schema| schema.program_id.is_none())
                .collect()
        } else {
            pinned
        };
        let mut candidates: Vec<_> = schemas
            .into_iter()
            .filter_map(|schema| {
                let instruction = schema.instruction(data)?;
                Some(InstructionMatch {
                    schema,
                    instruction,
                    arguments: decode_arguments(
                        &instruction.args,
                        &data[instruction.discriminator.len()..],
                        schema,
                    ),
                    accounts: flatten_accounts(&instruction.accounts),
                })
            })
            .collect();
        if candidates.len() <= 1 {
            return Ok(candidates.pop());
        }
        let names = candidates
            .iter()
            .map(|candidate| format!("{}::{}", candidate.schema.name, candidate.instruction.name))
            .collect::<Vec<_>>()
            .join(", ");
        // Discriminators overlap between Vault and RBAC. Require complete
        // argument consumption and all required account positions to choose.
        candidates.retain(|candidate| {
            candidate.arguments.is_ok()
                && candidate
                    .accounts
                    .iter()
                    .enumerate()
                    .all(|(index, account)| account.optional || index < accounts.len())
        });
        if candidates.is_empty() {
            return Err(format!("Instruction matches {names}, but no candidate schema fully decodes its arguments and accounts."));
        }
        if candidates.len() == 1 {
            return Ok(candidates.pop());
        }
        // For example, RBAC seal_snapshot and Vault create_redemption_snapshot
        // both use tag 23, eight argument bytes, and five accounts. Their signer
        // positions and native System Program position distinguish the layouts.
        // Deployment-specific addresses are deliberately excluded from this check.
        candidates.retain(|candidate| {
            candidate
                .accounts
                .iter()
                .enumerate()
                .all(|(index, expected)| match accounts.get(index) {
                    None => expected.optional,
                    Some(actual) if expected.optional && actual.address == Some(address) => true,
                    Some(actual) => {
                        (!expected.signer || actual.signer)
                            && (!expected.writable || actual.writable)
                            && match (&expected.native_address, actual.address) {
                                (Some(expected), Some(actual)) => expected == actual,
                                _ => true,
                            }
                    }
                })
        });
        if candidates.len() == 1 {
            return Ok(candidates.pop());
        }
        Err(format!("Ambiguous instruction: {names}. Its data and accounts do not uniquely identify a schema."))
    }
}

#[derive(Debug, Deserialize)]
struct RawIdl {
    #[serde(default)]
    metadata: Option<RawMetadata>,
    #[serde(default)]
    instructions: Vec<RawInstruction>,
    #[serde(default)]
    types: Option<Vec<Value>>,
}

#[derive(Debug, Deserialize)]
struct RawMetadata {
    name: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub(crate) struct RawInstruction {
    pub(crate) name: String,
    #[serde(default)]
    pub(crate) discriminator: Vec<u8>,
    #[serde(default)]
    pub(crate) accounts: Vec<Value>,
    #[serde(default)]
    pub(crate) args: Vec<RawField>,
}

#[derive(Clone, Debug, Deserialize)]
pub(crate) struct RawField {
    pub(crate) name: String,
    #[serde(rename = "type")]
    pub(crate) ty: Value,
}

#[derive(Clone, Debug)]
pub(crate) struct ProgramIdl {
    pub(crate) name: String,
    pub(crate) program_id: Option<String>,
    pub(crate) instructions: Vec<RawInstruction>,
    pub(crate) types: HashMap<String, Value>,
}

impl ProgramIdl {
    pub(crate) fn instruction(&self, data: &[u8]) -> Option<&RawInstruction> {
        self.instructions
            .iter()
            .find(|instruction| data.starts_with(&instruction.discriminator))
    }

    pub(crate) fn is_supported_program(&self) -> bool {
        matches!(self.name.as_str(), "rbac" | "vault" | SQUADS_IDL_NAME)
    }
}

fn decode_arguments(
    args: &[RawField],
    data: &[u8],
    idl: &ProgramIdl,
) -> Result<Vec<FieldReport>, String> {
    let mut decoder = Decoder::new(data);
    let mut fields = Vec::with_capacity(args.len());
    for argument in args {
        let value = decoder.decode(&argument.ty, idl)?;
        fields.push(FieldReport {
            key: argument.name.clone(),
            name: argument.name.clone(),
            value: display_json(&value),
            raw_value: value,
        });
    }
    if decoder.remaining() > 0 {
        return Err(format!(
            "Instruction has {} trailing byte(s) not described by the bundled IDL",
            decoder.remaining()
        ));
    }
    Ok(fields)
}

#[derive(Clone, Debug)]
pub(crate) struct ExpectedAccount {
    pub(crate) key: String,
    pub(crate) name: String,
    pub(crate) optional: bool,
    pub(crate) signer: bool,
    pub(crate) writable: bool,
    pub(crate) native_address: Option<String>,
}

/// Only message facts are used to distinguish overlapping account layouts.
pub(crate) struct SuppliedAccount<'a> {
    pub(crate) address: Option<&'a str>,
    pub(crate) signer: bool,
    pub(crate) writable: bool,
}

fn flatten_accounts(accounts: &[Value]) -> Vec<ExpectedAccount> {
    let mut flattened = Vec::new();
    for account in accounts {
        if let Some(nested) = account.get("accounts").and_then(Value::as_array) {
            flattened.extend(flatten_accounts(nested));
        } else if let Some(name) = account.get("name").and_then(Value::as_str) {
            flattened.push(ExpectedAccount {
                key: name.to_owned(),
                name: name.to_owned(),
                optional: account
                    .get("optional")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                signer: account
                    .get("signer")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                writable: account
                    .get("writable")
                    .and_then(Value::as_bool)
                    .unwrap_or(false),
                native_address: account
                    .get("address")
                    .and_then(Value::as_str)
                    .filter(|address| {
                        known_program(address).is_some() || address.starts_with("Sysvar")
                    })
                    .map(ToOwned::to_owned),
            });
        }
    }
    flattened
}

pub(crate) struct Decoder<'a> {
    bytes: &'a [u8],
    position: usize,
}

impl<'a> Decoder<'a> {
    pub(crate) fn new(bytes: &'a [u8]) -> Self {
        Self { bytes, position: 0 }
    }

    fn remaining(&self) -> usize {
        self.bytes.len().saturating_sub(self.position)
    }

    fn take(&mut self, count: usize) -> Result<&'a [u8], String> {
        let end = self
            .position
            .checked_add(count)
            .filter(|end| *end <= self.bytes.len())
            .ok_or_else(|| "Instruction data ends before the IDL expects it to".to_owned())?;
        let slice = &self.bytes[self.position..end];
        self.position = end;
        Ok(slice)
    }

    pub(crate) fn decode(&mut self, ty: &Value, idl: &ProgramIdl) -> Result<Value, String> {
        if let Some(name) = ty.as_str() {
            return self.decode_primitive(name);
        }
        let object = ty
            .as_object()
            .ok_or_else(|| format!("Unsupported IDL type {ty}"))?;
        if let Some(inner) = object.get("option") {
            return match self.take(1)?[0] {
                0 => Ok(Value::Null),
                1 => self.decode(inner, idl),
                tag => Err(format!("Invalid option tag {tag}")),
            };
        }
        if let Some(inner) = object.get("vec") {
            let length = self.read_u32()? as usize;
            if length > MAX_DECODED_COLLECTION_ITEMS {
                return Err(format!(
                    "IDL vector length {length} exceeds the inspection limit of {MAX_DECODED_COLLECTION_ITEMS} items"
                ));
            }
            return (0..length)
                .map(|_| self.decode(inner, idl))
                .collect::<Result<Vec<_>, _>>()
                .map(Value::Array);
        }
        if let Some(array) = object.get("array").and_then(Value::as_array) {
            let inner = array
                .first()
                .ok_or_else(|| "Invalid fixed-size array in IDL".to_owned())?;
            let length = array
                .get(1)
                .ok_or_else(|| "Invalid fixed-size array in IDL".to_owned())?;
            let length = length
                .as_u64()
                .ok_or_else(|| "Invalid fixed-size array length in IDL".to_owned())?;
            if length > MAX_DECODED_COLLECTION_ITEMS as u64 {
                return Err(format!(
                    "IDL array length {length} exceeds the inspection limit of {MAX_DECODED_COLLECTION_ITEMS} items"
                ));
            }
            return (0..length)
                .map(|_| self.decode(inner, idl))
                .collect::<Result<Vec<_>, _>>()
                .map(Value::Array);
        }
        if let Some(defined) = object.get("defined") {
            let name = defined
                .as_str()
                .or_else(|| defined.get("name").and_then(Value::as_str))
                .ok_or_else(|| "Invalid named type in IDL".to_owned())?;
            let definition = idl
                .types
                .get(name)
                .ok_or_else(|| format!("The IDL does not define type {name}"))?;
            return self.decode_definition(definition, idl);
        }
        Err(format!("Unsupported IDL type {ty}"))
    }

    fn decode_primitive(&mut self, ty: &str) -> Result<Value, String> {
        match ty {
            "bool" => match self.take(1)?[0] {
                0 => Ok(Value::Bool(false)),
                1 => Ok(Value::Bool(true)),
                tag => Err(format!("Invalid bool tag {tag}")),
            },
            "u8" => Ok(json!(self.take(1)?[0])),
            "i8" => Ok(json!(self.take(1)?[0] as i8)),
            "u16" => Ok(json!(u16::from_le_bytes(self.take(2)?.try_into().unwrap()))),
            "i16" => Ok(json!(i16::from_le_bytes(self.take(2)?.try_into().unwrap()))),
            "u32" => Ok(json!(self.read_u32()?)),
            "i32" => Ok(json!(i32::from_le_bytes(self.take(4)?.try_into().unwrap()))),
            "u64" => Ok(json!(self.read_u64()?)),
            "i64" => Ok(json!(i64::from_le_bytes(self.take(8)?.try_into().unwrap()))),
            "u128" => Ok(Value::String(
                u128::from_le_bytes(self.take(16)?.try_into().unwrap()).to_string(),
            )),
            "i128" => Ok(Value::String(
                i128::from_le_bytes(self.take(16)?.try_into().unwrap()).to_string(),
            )),
            "f32" => Ok(json!(f32::from_le_bytes(self.take(4)?.try_into().unwrap()))),
            "f64" => Ok(json!(f64::from_le_bytes(self.take(8)?.try_into().unwrap()))),
            "string" => {
                let length = self.read_u32()? as usize;
                let value = std::str::from_utf8(self.take(length)?)
                    .map_err(|_| "IDL string is not UTF-8".to_owned())?;
                Ok(Value::String(value.to_owned()))
            }
            "bytes" => {
                let length = self.read_u32()? as usize;
                Ok(Value::String(hex::encode(self.take(length)?)))
            }
            "pubkey" | "publicKey" => Ok(Value::String(bs58::encode(self.take(32)?).into_string())),
            _ => Err(format!("Unsupported primitive IDL type {ty}")),
        }
    }

    pub(crate) fn decode_definition(
        &mut self,
        definition: &Value,
        idl: &ProgramIdl,
    ) -> Result<Value, String> {
        let ty = definition
            .get("type")
            .and_then(Value::as_object)
            .ok_or_else(|| "Invalid named type definition in IDL".to_owned())?;
        match ty.get("kind").and_then(Value::as_str) {
            Some("struct") => self.decode_fields(ty.get("fields"), idl),
            Some("enum") => self.decode_enum(ty.get("variants"), idl),
            Some("alias") => self.decode(
                ty.get("value")
                    .ok_or_else(|| "IDL alias is missing its value".to_owned())?,
                idl,
            ),
            _ => Err("Unsupported named IDL type".to_owned()),
        }
    }

    fn decode_fields(&mut self, fields: Option<&Value>, idl: &ProgramIdl) -> Result<Value, String> {
        let fields = fields
            .and_then(Value::as_array)
            .ok_or_else(|| "IDL struct is missing fields".to_owned())?;
        let mut object = Map::new();
        for (index, field) in fields.iter().enumerate() {
            if let Some(field) = field.as_object() {
                let name = field.get("name").and_then(Value::as_str).unwrap_or("value");
                let ty = field
                    .get("type")
                    .ok_or_else(|| "IDL field is missing a type".to_owned())?;
                object.insert(name.to_owned(), self.decode(ty, idl)?);
            } else {
                object.insert(index.to_string(), self.decode(field, idl)?);
            }
        }
        Ok(Value::Object(object))
    }

    fn decode_enum(&mut self, variants: Option<&Value>, idl: &ProgramIdl) -> Result<Value, String> {
        let variants = variants
            .and_then(Value::as_array)
            .ok_or_else(|| "IDL enum is missing variants".to_owned())?;
        let tag = self.take(1)?[0] as usize;
        let variant = variants
            .get(tag)
            .and_then(Value::as_object)
            .ok_or_else(|| format!("IDL enum has no variant {tag}"))?;
        let name = variant
            .get("name")
            .and_then(Value::as_str)
            .ok_or_else(|| "IDL enum variant is missing a name".to_owned())?;
        let fields = match variant.get("fields") {
            None => Value::Null,
            Some(Value::Array(fields)) if fields.first().is_some_and(Value::is_object) => {
                self.decode_fields(Some(&Value::Array(fields.clone())), idl)?
            }
            Some(Value::Array(fields)) => Value::Array(
                fields
                    .iter()
                    .map(|field| self.decode(field, idl))
                    .collect::<Result<Vec<_>, _>>()?,
            ),
            Some(_) => return Err("IDL enum fields are malformed".to_owned()),
        };
        Ok(json!({ "variant": name, "value": fields }))
    }

    fn read_u32(&mut self) -> Result<u32, String> {
        Ok(u32::from_le_bytes(self.take(4)?.try_into().unwrap()))
    }

    fn read_u64(&mut self) -> Result<u64, String> {
        Ok(u64::from_le_bytes(self.take(8)?.try_into().unwrap()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn instruction_matching_ignores_all_idl_address_metadata() {
        let invoked = bs58::encode([71; 32]).into_string();
        let another = bs58::encode([72; 32]).into_string();
        for address in [
            None,
            Some(Value::Null),
            Some(json!("")),
            Some(json!("  ")),
            Some(json!("invalid address")),
            Some(json!(42)),
            Some(json!(invoked)),
        ] {
            let mut registry = IdlRegistry::default();
            for (name, tag) in [("rbac", 1), ("vault", 2)] {
                let mut source = json!({
                    "metadata": {"name": name},
                    "instructions": [{"name": "example", "discriminator": [tag]}]
                });
                if let Some(address) = &address {
                    source["address"] = address.clone();
                }
                registry.add_json(&source.to_string()).unwrap();
            }
            assert_eq!(registry.program_count(), 2);
            for program in [&invoked, &another] {
                for (name, tag) in [("rbac", 1), ("vault", 2)] {
                    assert_eq!(
                        registry
                            .resolve_instruction(program, &[tag], &[])
                            .unwrap()
                            .unwrap()
                            .schema
                            .name,
                        name
                    );
                }
            }
        }
    }

    #[test]
    fn native_instructions_never_use_discriminator_matching() {
        let registry = IdlRegistry::bundled().unwrap();
        let data = &registry.schema("rbac").unwrap().instructions[0].discriminator;
        for program in [
            "11111111111111111111111111111111",
            "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
            "Ed25519SigVerify111111111111111111111111111",
            "KeccakSecp256k11111111111111111111111111111",
            "Secp256r1SigVerify1111111111111111111111111",
            "AddressLookupTab1e1111111111111111111111111",
            "BPFLoaderUpgradeab1e11111111111111111111111",
            "BPFLoader2111111111111111111111111111111111",
            "BPFLoader1111111111111111111111111111111111",
            "LoaderV411111111111111111111111111111111111",
            "NativeLoader1111111111111111111111111111111",
            "Stake11111111111111111111111111111111111111",
            "Vote111111111111111111111111111111111111111",
            "Config1111111111111111111111111111111111111",
            "Feature111111111111111111111111111111111111",
            "ZkTokenProof1111111111111111111111111111111",
            "ZkE1Gama1Proof11111111111111111111111111111",
            "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
            "Memo1UhkJRfHyvLMcVucJwxXeuD728EqVDDwQDxFMNo",
        ] {
            assert!(
                registry
                    .resolve_instruction(program, data, &[])
                    .unwrap()
                    .is_none(),
                "{program}"
            );
        }
    }

    #[test]
    fn decodes_anchor_primitives() {
        let idl = ProgramIdl {
            name: "example".to_owned(),
            program_id: None,
            instructions: Vec::new(),
            types: HashMap::new(),
        };
        let mut decoder = Decoder::new(&[7, 42, 0, 0, 0]);
        assert_eq!(decoder.decode(&json!("u8"), &idl).unwrap(), json!(7));
        assert_eq!(decoder.decode(&json!("u32"), &idl).unwrap(), json!(42));
    }

    #[test]
    fn flattens_nested_idl_accounts() {
        let accounts = json!([
            { "name": "payer", "writable": true },
            { "name": "group", "accounts": [{ "name": "vault" }] }
        ]);
        let flattened = flatten_accounts(accounts.as_array().unwrap());
        assert_eq!(flattened.len(), 2);
        assert_eq!(flattened[0].name, "payer");
        assert_eq!(flattened[1].name, "vault");
    }

    #[test]
    fn bounds_idl_collection_lengths() {
        let idl = ProgramIdl {
            name: "example".to_owned(),
            program_id: None,
            instructions: Vec::new(),
            types: HashMap::new(),
        };
        let length = (MAX_DECODED_COLLECTION_ITEMS as u32 + 1).to_le_bytes();
        let mut decoder = Decoder::new(&length);
        let error = decoder.decode(&json!({ "vec": "u8" }), &idl).unwrap_err();
        assert!(error.contains("inspection limit"));
    }

    #[test]
    fn squads_schema_is_pinned_to_the_squads_program() {
        let registry = IdlRegistry::bundled().unwrap();
        let squads = registry.schema(SQUADS_IDL_NAME).unwrap();
        let approve = squads
            .instructions
            .iter()
            .find(|instruction| instruction.name == "proposal_approve")
            .unwrap();
        let mut data = approve.discriminator.clone();
        data.push(0); // memo: None
        let matched = registry
            .resolve_instruction(SQUADS_PROGRAM_ID, &data, &[])
            .unwrap()
            .unwrap();
        assert_eq!(matched.instruction.name, "proposal_approve");
        assert!(matched.arguments.is_ok());

        // The same bytes at any other address are not Squads instructions.
        let elsewhere = bs58::encode([71; 32]).into_string();
        assert!(registry
            .resolve_instruction(&elsewhere, &data, &[])
            .unwrap()
            .is_none());

        // Nor do Vault or RBAC tags decode instructions sent to Squads.
        let vault_tag = &registry.schema("vault").unwrap().instructions[0].discriminator;
        assert!(registry
            .resolve_instruction(SQUADS_PROGRAM_ID, vault_tag, &[])
            .unwrap()
            .is_none());
    }

    #[test]
    fn bundles_current_rbac_vault_and_squads_idls() {
        let registry = IdlRegistry::bundled().unwrap();
        assert_eq!(registry.program_count(), 3);
        assert!(registry.schema("rbac").is_some());
        assert!(registry.schema("vault").is_some());
        assert!(registry.schema(SQUADS_IDL_NAME).is_some());

        let vault = registry.schema("vault").unwrap();
        for (name, discriminator) in [
            ("initialize_fee_escrow", 29),
            ("initialize_protocol_config", 34),
            ("set_init_authority", 35),
        ] {
            let instruction = vault
                .instructions
                .iter()
                .find(|instruction| instruction.name == name)
                .unwrap_or_else(|| panic!("bundled Vault IDL is missing {name}"));
            assert_eq!(instruction.discriminator, [discriminator]);
        }

        let manifest = bundled_idl_manifest();
        assert_eq!(manifest.len(), 3);
        assert_eq!(manifest[0].program, "RBAC");
        assert_eq!(manifest[1].program, "Vault");
        assert_eq!(manifest[2].program, "Squads v4");
        assert!(manifest
            .iter()
            .all(|idl| idl.sha256.len() == 64
                && idl.sha256.bytes().all(|byte| byte.is_ascii_hexdigit())));
    }
}
