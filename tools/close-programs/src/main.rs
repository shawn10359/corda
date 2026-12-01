//! Closes upgradeable programs and their IDL accounts, sending the rent to one address.
//!
//! A program that's already gone is skipped. One that can't be read is a failure, never a skip.
//! What closed is decided by reading each program back at the end, since a send can land even
//! when it reports failure.
//!
//! The upgrade authority is either a keypair file (devnet) or a DFNS wallet (mainnet). See
//! `dfns` for the DFNS flow.

mod chain;
mod dfns;
mod error;
mod keypair;
mod transaction;

use std::fmt::Display;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use anchor_lang::prelude::Pubkey;
use clap::{Args, Parser};
use dfns_client::{CredentialKey, DfnsClient};
use solana_commitment_config::CommitmentConfig;
use solana_common::format_sol;
use solana_keypair::{read_keypair_file, Keypair};
use solana_rpc_client::rpc_client::RpcClient;

use crate::chain::{Deployed, ProgramState};
use crate::dfns::DfnsCloser;
use crate::error::{Error, Result};
use crate::keypair::KeypairCloser;

/// Close upgradeable programs and their IDL accounts, sending the rent to one address.
///
/// Each program closes together with its IDL account, and all the programs close in one
/// transaction, so they must share one upgrade authority. A program that is already
/// closed or was never deployed is skipped.
///
/// The upgrade authority is either a local keypair (--keypair) or a DFNS wallet (--dfns-token).
/// With a DFNS wallet, the run requests a signature, prints the request id, and waits for the
/// request to be approved in DFNS before sending. If the run stops while waiting, run the same
/// command again with --resume <SIGNATURE_ID>.
#[derive(Parser)]
#[command(
    name = "close-programs",
    max_term_width = 80,
    override_usage = "\
close-programs [OPTIONS] --recipient <ADDRESS>
                      --keypair <FILE> [PROGRAM_ID]...
       close-programs [OPTIONS] --recipient <ADDRESS>
                      --dfns-token <FILE> --dfns-private-key <FILE>
                      --payer <FILE> [PROGRAM_ID]...",
    after_long_help = "\
Exit status is 0 only when every program is confirmed closed on chain and, with --sweep, \
--keypair is confirmed empty. With --dry-run, it is 0 only when everything would close."
)]
struct Cli {
    /// RPC endpoint. Defaults to the one the Solana CLI is configured for.
    #[arg(
        long,
        value_name = "URL",
        env = "SOLANA_RPC_URL",
        hide_env_values = true
    )]
    rpc_url: Option<String>,

    /// Address that receives all the reclaimed rent.
    #[arg(long, value_name = "ADDRESS")]
    recipient: Pubkey,

    #[command(flatten)]
    authority: AuthorityArgs,

    /// The DFNS token's Ed25519 credential key, as a PKCS#8 PEM file.
    #[arg(long, value_name = "FILE", conflicts_with = "keypair")]
    dfns_private_key: Option<PathBuf>,

    /// Keypair file that pays the fees. Defaults to --keypair.
    ///
    /// Required with --dfns-token, where it also funds a temporary account that lets the
    /// transaction wait for approval. That account's rent, about 0.0015 SOL, comes back to the
    /// payer at the end.
    #[arg(long, value_name = "FILE")]
    payer: Option<PathBuf>,

    /// Priority fee bid, in micro-lamports per compute unit.
    #[arg(
        long,
        value_name = "MICRO_LAMPORTS",
        default_value_t = tx_sender::DEFAULT_COMPUTE_UNIT_PRICE
    )]
    compute_unit_price: u64,

    /// Pick up the DFNS signature request an earlier run printed, instead of requesting again.
    ///
    /// The rest of the command must match that run's. The request is sent once approved, and
    /// only if it closes exactly what this run would.
    #[arg(
        long = "resume",
        value_name = "SIGNATURE_ID",
        conflicts_with_all = ["keypair", "dry_run"]
    )]
    resume: Option<String>,

    /// Show what would close and simulate it, without sending or requesting anything.
    #[arg(long)]
    dry_run: bool,

    /// After the closes, send all of --keypair's SOL to --recipient.
    ///
    /// For a deploy authority that is about to be discarded. A separate --payer keeps its SOL.
    /// Runs even when no program ids are given.
    #[arg(long, conflicts_with_all = ["dfns_token", "dry_run"])]
    sweep: bool,

    /// Programs to close, as separate arguments or comma-separated.
    #[arg(value_name = "PROGRAM_ID", value_delimiter = ',')]
    program_ids: Vec<Pubkey>,
}

// Options for one authority conflict with the other rather than `requires` their own: clap
// skips a `requires` whose target conflicts with a given argument, which this group makes true.
#[derive(Args)]
#[group(required = true, multiple = false)]
struct AuthorityArgs {
    /// Keypair file of the programs' upgrade authority.
    #[arg(long, value_name = "FILE")]
    keypair: Option<PathBuf>,

    /// File holding a DFNS access token, for the organization whose wallet is the programs'
    /// upgrade authority.
    ///
    /// Requires --dfns-private-key and --payer. The wallet is found by its address, so it needs
    /// no id.
    #[arg(long, value_name = "FILE", requires_all = ["dfns_private_key", "payer"])]
    dfns_token: Option<PathBuf>,
}

#[tokio::main]
async fn main() -> ExitCode {
    match run(Cli::parse()).await {
        Ok(true) => ExitCode::SUCCESS,
        Ok(false) => ExitCode::FAILURE,
        Err(e) => {
            eprintln!("close-programs: {e}");
            ExitCode::FAILURE
        }
    }
}

/// Whether every program closed and, with --sweep, the key was emptied.
async fn run(cli: Cli) -> Result<bool> {
    if cli.program_ids.is_empty() && !cli.sweep {
        println!("no program ids given — nothing to close");
        return Ok(true);
    }
    let rpc = RpcClient::new_with_commitment(
        solana_common::cli_config::resolve_rpc_url(cli.rpc_url.clone()),
        CommitmentConfig::confirmed(),
    );

    let before = chain::balance(&rpc, &cli.recipient)
        .map_err(|e| Error::invalid(format!("{e}; not closing anything blind")))?;
    println!("==========================================================");
    println!("Recipient      : {}", cli.recipient);
    println!("Balance before : {} SOL", format_sol(before));
    println!("==========================================================");

    let programs = read_programs(&rpc, &cli.program_ids);
    let complete = close(&cli, &rpc, &programs).await;
    if cli.dry_run {
        return Ok(programs.unclosable == 0 && complete);
    }
    let unclosed = programs.unclosable + still_open(&rpc, &programs.open);
    let emptied = !cli.sweep || keypair_closer(&cli, &rpc, |closer| closer.sweep())?;

    let after = chain::balance(&rpc, &cli.recipient).unwrap_or(before);
    println!("==========================================================");
    println!("Balance after  : {} SOL", format_sol(after));
    println!(
        "SOL recovered  : {} SOL",
        format_sol(after.saturating_sub(before))
    );
    println!("==========================================================");
    if unclosed > 0 {
        println!("{unclosed} program(s) could not be closed; see the errors above");
    }
    Ok(unclosed == 0 && complete && emptied)
}

/// What reading the programs found, before anything is closed.
struct Programs {
    open: Vec<Deployed>,
    /// Confirmed closed or never deployed, as opposed to left out of `open` because of an error.
    gone: Vec<Pubkey>,
    /// Immutable, or couldn't be read.
    unclosable: usize,
}

fn read_programs(rpc: &RpcClient, ids: &[Pubkey]) -> Programs {
    let mut programs = Programs {
        open: Vec::new(),
        gone: Vec::new(),
        unclosable: 0,
    };
    for id in ids {
        match chain::read_program(rpc, *id) {
            Ok(ProgramState::Absent) => {
                println!("SKIP   {id} — not on chain");
                programs.gone.push(*id);
            }
            Ok(ProgramState::Closed) => {
                println!("SKIP   {id} — already closed");
                programs.gone.push(*id);
            }
            Ok(ProgramState::Deployed(program)) if program.authority.is_none() => {
                println!("ERROR  {id} — immutable");
                programs.unclosable += 1;
            }
            Ok(ProgramState::Deployed(program)) => match chain::with_idl(rpc, program) {
                Ok(program) => {
                    println!(
                        "CLOSE  {id} — holds {} SOL",
                        format_sol(program.total_rent())
                    );
                    programs.open.push(program);
                }
                Err(e) => {
                    println!("ERROR  {id} — {e}");
                    programs.unclosable += 1;
                }
            },
            Err(e) => {
                println!("ERROR  {id} — {e}");
                programs.unclosable += 1;
            }
        }
    }
    programs
}

/// Close `programs.open`, or with --dry-run simulate it. Returns false when something is known
/// not to close; after a real run, reading the programs back is what decides.
async fn close(cli: &Cli, rpc: &RpcClient, programs: &Programs) -> bool {
    if programs.open.is_empty() && cli.resume.is_none() {
        return true;
    }
    let open: Vec<&Deployed> = programs.open.iter().collect();
    let complete = if cli.authority.keypair.is_some() {
        keypair_closer(cli, rpc, |closer| closer.close(&open, cli.dry_run))
    } else {
        dfns_closer(cli, rpc, async |closer| {
            closer
                .close(&open, &programs.gone, cli.resume.as_deref(), cli.dry_run)
                .await
        })
        .await
        .and_then(|complete| complete)
    };
    complete.unwrap_or_else(|e| {
        println!("ERROR  {e}");
        false
    })
}

/// How many of `open` are still on chain, read back since a send can land even when it reports
/// failure.
fn still_open(rpc: &RpcClient, open: &[Deployed]) -> usize {
    let mut still_open = 0;
    for program in open {
        match chain::read_program(rpc, program.id) {
            Ok(ProgramState::Closed | ProgramState::Absent) => {
                println!(
                    "CLOSED {} — reclaimed {} SOL",
                    program.id,
                    format_sol(program.total_rent())
                );
            }
            Ok(ProgramState::Deployed(_)) => {
                println!("ERROR  {} — still open (see above)", program.id);
                still_open += 1;
            }
            Err(e) => {
                println!("ERROR  {} — could not confirm it closed: {e}", program.id);
                still_open += 1;
            }
        }
    }
    still_open
}

/// Run `action` with a closer for the `--keypair` authority.
fn keypair_closer<T>(
    cli: &Cli,
    rpc: &RpcClient,
    action: impl FnOnce(&KeypairCloser) -> T,
) -> Result<T> {
    let path = cli
        .authority
        .keypair
        .as_deref()
        .expect("callers check --keypair was given");
    let authority = read_keypair(path)?;
    let payer = cli.payer.as_deref().map(read_keypair).transpose()?;
    Ok(action(&KeypairCloser {
        rpc,
        authority: &authority,
        payer: payer.as_ref().unwrap_or(&authority),
        recipient: cli.recipient,
        compute_unit_price: cli.compute_unit_price,
    }))
}

/// Run `action` with a closer for the `--dfns-token` wallet.
async fn dfns_closer<T>(
    cli: &Cli,
    rpc: &RpcClient,
    action: impl AsyncFnOnce(&DfnsCloser) -> T,
) -> Result<T> {
    let payer_path = cli
        .payer
        .as_deref()
        .expect("clap requires --payer with --dfns-token");
    let token_path = cli
        .authority
        .dfns_token
        .as_deref()
        .expect("clap requires one authority");
    let token = fs::read_to_string(token_path)
        .map_err(|e| Error::invalid(format!("read {}: {e}", token_path.display())))?;
    let key_path = cli
        .dfns_private_key
        .as_deref()
        .expect("clap requires it with --dfns-token");
    let credential_key = CredentialKey::from_file(key_path)?;
    let dfns = DfnsClient::new(token.trim().to_owned(), credential_key)?;
    Ok(action(&DfnsCloser {
        rpc,
        dfns,
        payer: &read_keypair(payer_path)?,
        recipient: cli.recipient,
        compute_unit_price: cli.compute_unit_price,
    })
    .await)
}

fn read_keypair(path: &Path) -> Result<Keypair> {
    read_keypair_file(path)
        .map_err(|e| Error::invalid(format!("read keypair {}: {e}", path.display())))
}

pub(crate) fn list<T: Display>(items: impl IntoIterator<Item = T>) -> String {
    items
        .into_iter()
        .map(|item| item.to_string())
        .collect::<Vec<_>>()
        .join(", ")
}

#[cfg(test)]
mod tests {
    use clap::CommandFactory;

    use super::*;

    #[test]
    fn cli_is_well_formed() {
        Cli::command().debug_assert();
    }

    #[test]
    fn a_dfns_token_needs_its_private_key_and_a_payer() {
        let recipient = Pubkey::new_unique().to_string();
        let parse = |extra: &[&str]| {
            let base = [
                "close-programs",
                "--recipient",
                &recipient,
                "--dfns-token",
                "t",
            ];
            Cli::try_parse_from(base.iter().chain(extra))
        };
        assert!(parse(&["--dfns-private-key", "k"]).is_err());
        assert!(parse(&["--payer", "p"]).is_err());
        assert!(parse(&["--dfns-private-key", "k", "--payer", "p"]).is_ok());
    }
}
