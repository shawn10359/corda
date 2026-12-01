//! A read-only Solana transaction inspector with bundled Vault, RBAC, and
//! Squads v4 multisig IDLs.
//!
//! [`parse_serialized`] is a pure, offline decode. [`parse_input_with_rpc`]
//! additionally supports fetching a transaction by signature. Neither path signs, submits,
//! simulates, or cryptographically verifies a transaction.

mod briefs;
mod formatting;
mod idl;
mod model;
mod rpc;
mod solana;
mod squads;
mod transaction;

pub use idl::{bundled_idl_manifest, BundledIdlInfo, IdlRegistry};
pub use model::{
    AccountReport, BalanceChange, BriefFact, FieldReport, InputKind, InstructionBrief,
    InstructionReport, Network, OnChainDetails, TransactionReport,
};
pub use rpc::MAX_RPC_URL_BYTES;
pub use transaction::{MAX_ENCODED_INPUT_BYTES, MAX_TRANSACTION_BYTES};

use rpc::RpcClient;
use transaction::{looks_like_signature, validate_input_size};

pub const BUILD_VERSION: &str = env!("BUILD_VERSION");
pub const GIT_COMMIT: &str = env!("GIT_COMMIT");

/// Decode bytes first, then add contract summaries.
/// The wire decoder has no dependency on business summaries or account lookups.
pub fn parse_serialized(
    input: &str,
    network: Network,
    registry: &IdlRegistry,
    on_chain: Option<OnChainDetails>,
) -> Result<TransactionReport, String> {
    let mut report = transaction::decode_serialized(input, network, registry, on_chain)?;
    add_briefs(&mut report.instructions);
    Ok(report)
}

fn add_briefs(instructions: &mut [InstructionReport]) {
    for instruction in instructions {
        add_briefs(&mut instruction.proposed_instructions);
        if instruction.decoded {
            instruction.brief = briefs::instruction_brief(instruction);
        }
    }
}

/// Fetches transaction bytes by signature when given an RPC URL. Serialized
/// transactions are decoded without network requests. None guarantees offline parsing.
pub async fn parse_input_with_rpc(
    input: &str,
    kind: InputKind,
    network: Network,
    registry: &IdlRegistry,
    rpc_url: Option<&str>,
) -> Result<TransactionReport, String> {
    validate_input_size(input)?;
    match kind {
        InputKind::Signature => parse_signature(input, network, registry, rpc_url).await,
        InputKind::SerializedTransaction => parse_serialized(input, network, registry, None),
        InputKind::Auto => match parse_serialized(input, network, registry, None) {
            Ok(report) => Ok(report),
            Err(_) if looks_like_signature(input) => {
                parse_signature(input, network, registry, rpc_url).await
            }
            Err(error) => Err(error),
        },
    }
}

async fn parse_signature(
    input: &str,
    network: Network,
    registry: &IdlRegistry,
    rpc_url: Option<&str>,
) -> Result<TransactionReport, String> {
    let rpc_url = rpc_url.ok_or_else(|| "Offline mode cannot look up a transaction signature. Enable signature lookup or paste the full transaction.".to_owned())?;
    let rpc = RpcClient::new(rpc_url)?;
    let (encoded, details) = rpc.fetch_signature(input).await?;
    let mut report = parse_serialized(&encoded, network, registry, Some(details))?;
    report.source = "Fetched by signature from the selected RPC endpoint".to_owned();
    Ok(report)
}

#[cfg(test)]
mod tests;
