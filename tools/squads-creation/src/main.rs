//! Creates the Squads governance tree and arms its timelocks

mod leaves;
mod params;
mod validation;

use std::fmt::Display;
use std::iter;
use std::path::PathBuf;
use std::process;
use std::time::Duration;

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::AccountDeserialize;
use clap::Parser;
use leaves::Leaves;
use params::AllSquadsParams;
use program_clients::squads::squads_multisig::accounts::ProgramConfig;
use program_clients::squads::squads_multisig::types::{Member, MultisigCreateArgsV2, Permissions};
use program_clients::squads::{
    multisig_create_v2, multisig_pda, program_config_pda, vault_pda, MultisigCreateRequest,
};
use solana_commitment_config::CommitmentConfig;
use solana_common::cli_config::{self, Config as SolanaCliConfig};
use solana_keypair::{read_keypair_file, Keypair, Signer};
use solana_rpc_client::rpc_client::RpcClient;
use solana_signature::Signature;
use squads_file::{SquadsFile, SquadsFileEntry};
use tx_sender::{send_tx_with_retries, SendTxError, SendTxParams};
use validation::{validate_squads, SquadRecord};

const LAMPORTS_PER_SOL: u64 = 1_000_000_000;
const MIN_PAYER_BALANCE_LAMPORTS: u64 = LAMPORTS_PER_SOL / 2; // 0.5 SOL

/// Max `multisig_create_v2` instructions per 1232 byte transaction
const BATCH_SIZE: usize = 3;

const MAX_SEND_ATTEMPTS: u32 = 5;
const RETRY_BACKOFF: Duration = Duration::from_secs(2);

#[derive(Parser)]
struct Args {
    #[arg(long)]
    leaves: PathBuf,

    /// Defaults to the `solana` CLI's configured RPC URL (`solana config get`)
    /// when omitted.
    #[arg(long)]
    rpc_url: Option<String>,

    /// Defaults to the `solana` CLI's configured keypair path (`solana config
    /// get`) when omitted.
    #[arg(long)]
    payer: Option<PathBuf>,

    #[arg(long)]
    out: PathBuf,

    /// Receives the rent reclaimed when any squad's transaction and proposal
    /// accounts are closed. Set on every squad.
    #[arg(long)]
    rent_collector: Pubkey,

    /// Compute unit price in micro-lamports. Omit to send without one.
    #[arg(long)]
    compute_unit_price: Option<u64>,
}

fn main() {
    let args = Args::parse();
    let leaves = Leaves::load(&args.leaves).or_die();

    let solana_cli_config = cli_config::load();

    let payer_path = resolve_payer_path(args.payer, &solana_cli_config);
    let payer = read_keypair_file(&payer_path)
        .map_err(|e| format!("read keypair {}: {e}", payer_path.display()))
        .or_die();

    let rpc_url = resolve_rpc_url(args.rpc_url, &solana_cli_config);
    let client = RpcClient::new_with_commitment(rpc_url, CommitmentConfig::confirmed());
    check_payer_balance(&client, payer.pubkey()).or_die();

    let treasury = fetch_treasury(&client).or_die();

    let all_squads_params = AllSquadsParams::from_leaves(leaves);

    let keyed_ixs = build_multisig_create_v2_keyed_ixs(
        all_squads_params,
        &payer,
        treasury,
        args.rent_collector,
    );
    let squad_records: Vec<SquadRecord> = keyed_ixs
        .iter()
        .map(|squad| SquadRecord {
            create_key: squad.create_key.pubkey(),
            multisig: multisig_pda(squad.create_key.pubkey()),
            name: squad.name.clone(),
            args: squad.args.clone(),
        })
        .collect();
    let squad_count = squad_records.len();

    let ixs_to_send: Vec<(Keypair, Instruction)> = keyed_ixs
        .into_iter()
        .map(|squad| (squad.create_key, squad.instruction))
        .collect();
    let create_signatures =
        send_all(&client, &payer, ixs_to_send, args.compute_unit_price).or_die();
    eprintln!("squads-creation: created {squad_count} squads");

    validate_squads(&client, &squad_records).or_die();

    let squads_file = build_squads_file(&squad_records, &create_signatures);
    squads_file.write(&args.out).or_die();

    eprintln!(
        "squads-creation: all squads successfully created and validated, addresses written to {}",
        args.out.display()
    );
    for squad in squads_file.iter() {
        eprintln!(
            "squads-creation: {}: create_key {}, multisig {}, vault {}, created in {}",
            squad.name, squad.create_key, squad.multisig, squad.vault, squad.create_signature
        );
    }
}

fn resolve_rpc_url(rpc_url: Option<String>, solana_cli_config: &SolanaCliConfig) -> String {
    rpc_url.unwrap_or_else(|| solana_cli_config.json_rpc_url.clone())
}

fn resolve_payer_path(payer: Option<PathBuf>, solana_cli_config: &SolanaCliConfig) -> PathBuf {
    payer.unwrap_or_else(|| PathBuf::from(&solana_cli_config.keypair_path))
}

fn check_payer_balance(client: &RpcClient, payer: Pubkey) -> Result<(), String> {
    let balance = client
        .get_balance(&payer)
        .map_err(|e| format!("get balance for payer {payer}: {e}"))?;
    if balance < MIN_PAYER_BALANCE_LAMPORTS {
        return Err(format!(
            "payer {payer} has {balance} lamports, needs at least {MIN_PAYER_BALANCE_LAMPORTS} (0.5 SOL)"
        ));
    }
    Ok(())
}

/// The Squads program's `treasury` — where `multisig_create_v2` sends its
/// creation fee. Configured on chain per deployment, not a PDA, so it must be
/// read rather than derived.
fn fetch_treasury(client: &RpcClient) -> Result<Pubkey, String> {
    let program_config = program_config_pda();
    let account = client
        .get_account(&program_config)
        .map_err(|e| format!("read program config {program_config}: {e}"))?;
    let parsed = ProgramConfig::try_deserialize(&mut account.data.as_slice())
        .map_err(|e| format!("{program_config} is not a Squads ProgramConfig: {e}"))?;
    Ok(parsed.treasury)
}

struct KeyedInstruction {
    create_key: Keypair,
    name: String,
    args: MultisigCreateArgsV2,
    instruction: Instruction,
}

fn build_multisig_create_v2_keyed_ixs(
    all_squads_params: AllSquadsParams,
    payer: &Keypair,
    treasury: Pubkey,
    rent_collector: Pubkey,
) -> Vec<KeyedInstruction> {
    let mut args_vec = vec![];

    let config_authority_squad = all_squads_params
        .flat
        .iter()
        .find(|flat| flat.is_config_authority)
        .ok_or_else(|| "no flat squad has is_config_authority set".to_string())
        .or_die();
    let config_authority_squad_vault =
        vault_pda(multisig_pda(config_authority_squad.create_key.pubkey()), 0);

    // Nested squads' member keys reference flat squads' vault indexes.
    // Derive them here to use in the creation of nested squads.
    let flat_vaults: Vec<Pubkey> = all_squads_params
        .flat
        .iter()
        .map(|flat| vault_pda(multisig_pda(flat.create_key.pubkey()), 0))
        .collect();

    // Iterate through flat squads
    for flat in all_squads_params.flat {
        let config_authority = if flat.is_config_authority {
            None
        } else {
            Some(config_authority_squad_vault)
        };
        let args = MultisigCreateArgsV2 {
            config_authority,
            threshold: flat.threshold,
            members: flat
                .members
                .into_iter()
                .map(|key| Member {
                    key,
                    permissions: Permissions::ALL,
                })
                .collect(),
            time_lock: flat.time_lock,
            rent_collector: Some(rent_collector),
            memo: None,
        };
        args_vec.push((flat.create_key, flat.name, args))
    }

    // Next, iterate through nested squads
    for nested in all_squads_params.nested {
        let args = MultisigCreateArgsV2 {
            config_authority: Some(config_authority_squad_vault),
            threshold: nested.threshold,
            members: nested
                .members
                .into_iter()
                .map(|index| Member {
                    key: flat_vaults[index],
                    permissions: Permissions::ALL,
                })
                .collect(),
            time_lock: nested.time_lock,
            rent_collector: Some(rent_collector),
            memo: None,
        };
        args_vec.push((nested.create_key, nested.name, args))
    }

    // Iterate through the args vector and build the keyed squad: its
    // create_key keypair, name, args, and the multisig_create_v2 instruction
    args_vec
        .into_iter()
        .map(|(create_key, name, args)| {
            let request = MultisigCreateRequest {
                creator: payer.pubkey(),
                create_key: create_key.pubkey(),
                treasury,
            };
            let instruction = multisig_create_v2(&request, args.clone());
            KeyedInstruction {
                create_key,
                name,
                args,
                instruction,
            }
        })
        .collect()
}

fn send_all(
    client: &RpcClient,
    payer: &Keypair,
    keyed_instructions: Vec<(Keypair, Instruction)>,
    compute_unit_price: Option<u64>,
) -> Result<Vec<Signature>, SendTxError> {
    let total = keyed_instructions.len();
    let mut signatures = Vec::with_capacity(total);
    for (batch_index, batch) in keyed_instructions.chunks(BATCH_SIZE).enumerate() {
        let ixs: Vec<Instruction> = batch.iter().map(|(_, ix)| ix.clone()).collect();
        let mut signers: Vec<&Keypair> = vec![payer];
        signers.extend(batch.iter().map(|(create_key, _)| create_key));
        let start = batch_index * BATCH_SIZE + 1;
        let end = start + batch.len() - 1;
        let label = if start == end {
            format!("creating squad {start} of {total}")
        } else {
            format!("creating squads {start}-{end} of {total}")
        };
        let signature = send_tx_with_retries(
            client,
            payer,
            &ixs,
            &signers,
            SendTxParams {
                max_attempts: MAX_SEND_ATTEMPTS,
                retry_backoff: RETRY_BACKOFF,
                compute_unit_price,
            },
            Some(&label),
        )?;
        signatures.extend(iter::repeat_n(signature, batch.len()));
    }
    Ok(signatures)
}

fn build_squads_file(squad_records: &[SquadRecord], create_signatures: &[Signature]) -> SquadsFile {
    squad_records
        .iter()
        .zip(create_signatures)
        .map(|(squad, &create_signature)| SquadsFileEntry {
            name: squad.name.clone(),
            create_key: squad.create_key.into(),
            multisig: squad.multisig.into(),
            vault: vault_pda(squad.multisig, 0).into(),
            create_signature,
        })
        .collect::<Vec<_>>()
        .into()
}

trait OrDie<T> {
    fn or_die(self) -> T;
}

impl<T, E: Display> OrDie<T> for Result<T, E> {
    fn or_die(self) -> T {
        self.unwrap_or_else(|e| {
            eprintln!("squads-creation: {e}");
            process::exit(1);
        })
    }
}
