//! Data passed from decoding to the HTML renderer.
use serde_json::Value;
use std::fmt;

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Network {
    Devnet,
    Testnet,
    Mainnet,
}

impl Network {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value.to_ascii_lowercase().as_str() {
            "devnet" => Ok(Self::Devnet),
            "testnet" => Ok(Self::Testnet),
            "mainnet" | "mainnet-beta" => Ok(Self::Mainnet),
            _ => Err("Network must be devnet, testnet, or mainnet".to_owned()),
        }
    }

    pub const fn endpoint(self) -> &'static str {
        match self {
            Self::Devnet => "https://api.devnet.solana.com",
            Self::Testnet => "https://api.testnet.solana.com",
            Self::Mainnet => "https://api.mainnet-beta.solana.com",
        }
    }
}

impl fmt::Display for Network {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(match self {
            Self::Devnet => "Devnet",
            Self::Testnet => "Testnet",
            Self::Mainnet => "Mainnet Beta",
        })
    }
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum InputKind {
    Auto,
    SerializedTransaction,
    Signature,
}

impl InputKind {
    pub fn parse(value: &str) -> Result<Self, String> {
        match value {
            "auto" | "" => Ok(Self::Auto),
            "transaction" => Ok(Self::SerializedTransaction),
            "signature" => Ok(Self::Signature),
            _ => Err("Input kind must be auto, transaction, or signature".to_owned()),
        }
    }
}

#[derive(Clone, Debug)]
pub struct TransactionReport {
    pub network: Network,
    pub source: String,
    pub transaction_id: Option<String>,
    pub status: String,
    pub fee: Option<String>,
    pub slot: Option<String>,
    pub timestamp: Option<String>,
    pub version: String,
    /// V1 header settings, including the defaults for omitted fields.
    pub transaction_config: Vec<FieldReport>,
    pub signers: Vec<String>,
    pub instructions: Vec<InstructionReport>,
    pub balance_changes: Vec<BalanceChange>,
    pub validation_errors: Vec<String>,
    pub warnings: Vec<String>,
}

#[derive(Clone, Debug)]
pub struct InstructionReport {
    pub ordinal: usize,
    pub instruction_name: String,
    pub program: String,
    pub program_id: String,
    /// Selected IDL schema; distinct from the invoked program's identity.
    pub schema_name: Option<String>,
    pub title: String,
    pub decoded: bool,
    /// Uses a supported contract schema, or needs schema disambiguation.
    pub contract_instruction: bool,
    pub brief: Option<InstructionBrief>,
    pub arguments: Vec<FieldReport>,
    pub accounts: Vec<AccountReport>,
    /// Instructions a Squads proposal carries, decoded as if the vault signed
    /// them. They run only when the proposal is approved and executed.
    pub proposed_instructions: Vec<InstructionReport>,
    pub raw_data: String,
}

#[derive(Clone, Debug)]
pub struct FieldReport {
    pub key: String,
    pub name: String,
    pub value: String,
    pub raw_value: Value,
}

#[derive(Clone, Debug)]
pub struct InstructionBrief {
    pub headline: String,
    pub facts: Vec<BriefFact>,
}

#[derive(Clone, Debug)]
pub struct BriefFact {
    /// Stable data key. Display wording must not select the underlying value.
    pub key: String,
    pub label: String,
    pub value: String,
}

#[derive(Clone, Debug)]
pub struct AccountReport {
    /// The exact IDL field name, or empty for a remaining account.
    pub key: String,
    pub name: String,
    pub address: String,
    pub signer: bool,
    pub writable: bool,
    /// Anchor uses the invoked program's address as an absent optional account.
    pub omitted: bool,
}

#[derive(Clone, Debug)]
pub struct BalanceChange {
    pub address: String,
    pub change: String,
}

#[derive(Clone, Debug, Default)]
pub struct OnChainDetails {
    pub signature: String,
    pub status: String,
    pub fee_lamports: Option<u64>,
    pub slot: Option<u64>,
    pub block_time: Option<i64>,
    pub pre_balances: Vec<u64>,
    pub post_balances: Vec<u64>,
    pub loaded_addresses: Vec<String>,
}
