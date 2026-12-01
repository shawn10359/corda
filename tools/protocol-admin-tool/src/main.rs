//! The protocol admin tool: runs protocol administration operations through the Squads that
//! govern the protocol, with signers that approve through DFNS, using `squad-operation`.

mod chain;
mod dfns_squad;
mod instructions;
mod rbac;

use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use clap::{Parser, Subcommand};
use dfns_client::{CredentialKey, DfnsClient};
use instructions::{execute, offramp_rotation, rbac_permissions_rotation, resume_vault};
use solana_commitment_config::CommitmentConfig;
use solana_keypair::{read_keypair_file, Keypair};
use solana_rpc_client::rpc_client::RpcClient;
use squad_operation::types::{ExecuteOnlyOperation, NamedSquad, SquadOperation};
use squads_file::{SquadsFile, SquadsFileEntry};

use crate::instructions::{
    execute::ExecuteArgs, offramp_rotation::OfframpRotationArgs,
    rbac_permissions_rotation::RbacPermissionsRotationArgs, resume_vault::ResumeVaultArgs,
};

#[derive(Parser)]
#[command(name = "protocol-admin-tool", max_term_width = 80)]
struct Cli {
    #[command(subcommand)]
    instruction: InstructionKind,

    /// The squads file `squads-creation` wrote, e.g. `deployment/squads/mainnet-prod.json`.
    #[arg(long, value_name = "FILE")]
    squads_file: PathBuf,

    /// Keypair file that pays the fees and the nonce account's rent.
    #[arg(long, value_name = "FILE")]
    payer: PathBuf,

    /// File holding a DFNS access token for the organization whose wallets sign.
    #[arg(long, value_name = "FILE")]
    dfns_token: PathBuf,

    /// The DFNS token's Ed25519 credential key, as a PKCS#8 PEM file.
    #[arg(long, value_name = "FILE")]
    dfns_private_key: PathBuf,

    /// RPC endpoint. Defaults to the one the Solana CLI is configured for.
    #[arg(
        long,
        value_name = "URL",
        env = "SOLANA_RPC_URL",
        hide_env_values = true
    )]
    rpc_url: Option<String>,

    /// Priority fee bid, in micro-lamports per compute unit.
    #[arg(long, value_name = "MICRO_LAMPORTS")]
    compute_unit_price: Option<u64>,

    /// Compute unit limit for each transaction.
    #[arg(long, value_name = "UNITS")]
    compute_unit_limit: Option<u32>,
}

#[derive(Subcommand)]
enum InstructionKind {
    /// Point rbac permissions for vault instructions at new authorities.
    RbacPermissionsRotation(Box<RbacPermissionsRotationArgs>),
    /// Resume a vault's deposits and/or redemptions through its rbac `resume` permission.
    ResumeVault(ResumeVaultArgs),
    /// Point a vault's offramp destination at a new stablecoin token account.
    OfframpRotation(OfframpRotationArgs),
    /// Execute an approved vault transaction on a squad whose sole member signs
    /// through DFNS.
    Execute(ExecuteArgs),
}

impl InstructionKind {
    fn operation(
        &self,
        squads_file: &SquadsFile,
        rpc_client: &RpcClient,
    ) -> Result<ProtocolAdminOperation, String> {
        match self {
            InstructionKind::RbacPermissionsRotation(args) => {
                rbac_permissions_rotation::operation(args, squads_file, rpc_client)
            }
            InstructionKind::ResumeVault(args) => {
                resume_vault::operation(args, squads_file, rpc_client)
            }
            InstructionKind::OfframpRotation(args) => {
                offramp_rotation::operation(args, squads_file, rpc_client)
            }
            InstructionKind::Execute(args) => execute::operation(args, squads_file, rpc_client),
        }
    }
}

enum ProtocolAdminOperation {
    /// Entire squads lifecycle (propose, approve and execute if no timelock).
    Squad(SquadOperation),
    /// Execute a vault transaction that is already proposed and approved.
    ExecuteOnly(ExecuteOnlyOperation),
}

impl From<SquadOperation> for ProtocolAdminOperation {
    fn from(operation: SquadOperation) -> Self {
        Self::Squad(operation)
    }
}

impl From<ExecuteOnlyOperation> for ProtocolAdminOperation {
    fn from(operation: ExecuteOnlyOperation) -> Self {
        Self::ExecuteOnly(operation)
    }
}

fn main() -> ExitCode {
    match run(Cli::parse()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("protocol-admin-tool: {e}");
            ExitCode::FAILURE
        }
    }
}

fn run(cli: Cli) -> Result<(), String> {
    let squads_file = SquadsFile::read(&cli.squads_file)?;
    let payer = read_keypair(&cli.payer)?;
    let dfns_client = read_dfns_client(&cli.dfns_token, &cli.dfns_private_key)?;
    let rpc_client = RpcClient::new_with_commitment(
        solana_common::cli_config::resolve_rpc_url(cli.rpc_url),
        CommitmentConfig::confirmed(),
    );
    let operation = cli.instruction.operation(&squads_file, &rpc_client)?;
    let signatures = match operation {
        ProtocolAdminOperation::Squad(operation) => squad_operation::run(
            &rpc_client,
            Some(&dfns_client),
            operation,
            payer,
            cli.compute_unit_price,
            cli.compute_unit_limit,
        ),
        ProtocolAdminOperation::ExecuteOnly(operation) => squad_operation::run_execute_only(
            &rpc_client,
            Some(&dfns_client),
            operation,
            payer,
            cli.compute_unit_price,
            cli.compute_unit_limit,
        )
        .map(|signature| vec![signature]),
    }
    .map_err(|e| e.to_string())?;
    for signature in signatures {
        println!("landed {signature}");
    }
    Ok(())
}

fn read_keypair(path: &Path) -> Result<Keypair, String> {
    read_keypair_file(path).map_err(|e| format!("read keypair {}: {e}", path.display()))
}

fn read_dfns_client(token_path: &Path, key_path: &Path) -> Result<DfnsClient, String> {
    let token = fs::read_to_string(token_path)
        .map_err(|e| format!("read {}: {e}", token_path.display()))?;
    let credential_key = CredentialKey::from_file(key_path).map_err(|e| e.to_string())?;
    DfnsClient::new(token.trim().to_owned(), credential_key).map_err(|e| e.to_string())
}

fn named_squad(squad: &SquadsFileEntry) -> NamedSquad {
    NamedSquad {
        name: squad.name.clone(),
        key: *squad.multisig,
    }
}
