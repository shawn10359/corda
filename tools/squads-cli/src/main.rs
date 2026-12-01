//! Creates SquadsV4 multisigs and approves and executes their proposals, signed with keypair
//! files.

use std::path::{Path, PathBuf};
use std::process::ExitCode;

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::AccountMeta;
use clap::{Parser, Subcommand};
use program_clients::squads::{self, squads_multisig, MultisigCreateRequest};
use solana_commitment_config::CommitmentConfig;
use solana_keypair::{read_keypair_file, Keypair, Signer};
use solana_rpc_client::rpc_client::RpcClient;
use squads_multisig::accounts::{ProgramConfig, VaultTransaction};
use squads_multisig::types::{Member, MultisigCreateArgsV2, Permissions};

#[derive(Parser)]
#[command(about)]
struct Cli {
    #[arg(long)]
    rpc_url: String,
    /// Keypair file that pays every transaction's fee.
    #[arg(long)]
    payer: PathBuf,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// Create a multisig with no time lock, whose members may each propose, vote and execute.
    /// Fails when the multisig `create-key` derives already exists.
    CreateMultisig {
        /// Keypair file whose address the multisig's address derives from.
        #[arg(long)]
        create_key: PathBuf,
        /// Approvals a proposal needs before it can execute.
        #[arg(long)]
        threshold: u16,
        /// A member's address. Repeat for each member.
        #[arg(long = "member", required = true)]
        members: Vec<Pubkey>,
    },
    /// Approve a proposal as `member`.
    Approve {
        #[command(flatten)]
        proposal: Proposal,
    },
    /// Execute an approved proposal as `member`.
    Execute {
        #[command(flatten)]
        proposal: Proposal,
    },
}

#[derive(clap::Args)]
struct Proposal {
    /// Keypair file of the member signing.
    #[arg(long)]
    member: PathBuf,
    #[arg(long)]
    multisig: Pubkey,
    #[arg(long)]
    transaction_index: u64,
}

fn main() -> ExitCode {
    match run(Cli::parse()) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            eprintln!("squads-cli: {error}");
            ExitCode::FAILURE
        }
    }
}

fn run(cli: Cli) -> Result<(), String> {
    let client = RpcClient::new_with_commitment(cli.rpc_url, CommitmentConfig::confirmed());
    let payer = keypair(&cli.payer)?;
    match cli.command {
        Command::CreateMultisig {
            create_key,
            threshold,
            members,
        } => create_multisig(&client, &payer, &keypair(&create_key)?, threshold, &members),
        Command::Approve { proposal } => {
            let member = keypair(&proposal.member)?;
            let instruction = squads::proposal_approve(
                proposal.multisig,
                proposal.transaction_index,
                member.pubkey(),
            );
            send(&client, instruction, &payer, &member)
        }
        Command::Execute { proposal } => {
            let member = keypair(&proposal.member)?;
            let address = squads::transaction_pda(proposal.multisig, proposal.transaction_index);
            let transaction = VaultTransaction::decode(&account_data(&client, address)?)?;
            let instruction = squads::vault_transaction_execute(
                proposal.multisig,
                proposal.transaction_index,
                member.pubkey(),
                execute_accounts(&transaction, member.pubkey())?,
            );
            send(&client, instruction, &payer, &member)
        }
    }
}

fn create_multisig(
    client: &RpcClient,
    payer: &Keypair,
    create_key: &Keypair,
    threshold: u16,
    members: &[Pubkey],
) -> Result<(), String> {
    check_membership(threshold, members)?;
    let multisig = squads::multisig_pda(create_key.pubkey());
    if client.get_account(&multisig).is_ok() {
        return Err(format!("multisig {multisig} already exists"));
    }

    let treasury =
        ProgramConfig::decode(&account_data(client, squads::program_config_pda())?)?.treasury;
    let request = MultisigCreateRequest {
        creator: payer.pubkey(),
        create_key: create_key.pubkey(),
        treasury,
    };
    let args = MultisigCreateArgsV2 {
        config_authority: None,
        threshold,
        members: members
            .iter()
            .map(|&key| Member {
                key,
                permissions: Permissions::ALL,
            })
            .collect(),
        time_lock: 0,
        rent_collector: None,
        memo: None,
    };
    send(
        client,
        squads::multisig_create_v2(&request, args),
        payer,
        create_key,
    )
}

/// The accounts executing `transaction` needs, refused where it needs a signature this tool
/// cannot give, since only the payer and `member` sign what it sends.
fn execute_accounts(
    transaction: &VaultTransaction,
    member: Pubkey,
) -> Result<Vec<AccountMeta>, String> {
    let accounts = squads::stored_remaining_accounts(transaction)
        .map_err(|error| format!("cannot execute: {error}"))?;
    match accounts
        .iter()
        .find(|account| account.is_signer && account.pubkey != member)
    {
        Some(account) => Err(format!(
            "cannot execute: the vault transaction needs a signature from {}, and only the \
             member signs here",
            account.pubkey
        )),
        None => Ok(accounts),
    }
}

fn check_membership(threshold: u16, members: &[Pubkey]) -> Result<(), String> {
    if threshold == 0 || usize::from(threshold) > members.len() {
        return Err(format!(
            "threshold {threshold} must be between 1 and the {} members",
            members.len()
        ));
    }
    let mut unique = members.to_vec();
    unique.sort();
    unique.dedup();
    if unique.len() != members.len() {
        return Err("a member is named more than once".to_owned());
    }
    Ok(())
}

/// Prints `RESULT signature=<signature>` once the transaction lands, for a caller to wait on.
fn send(
    client: &RpcClient,
    instruction: anchor_lang::solana_program::instruction::Instruction,
    payer: &Keypair,
    signer: &Keypair,
) -> Result<(), String> {
    let signature = tx_sender::send_tx_with_retries(
        client,
        payer,
        &[instruction],
        &[payer, signer],
        protocol_setup::SEND_PARAMS,
        None,
    )
    .map_err(|error| error.to_string())?;
    println!("RESULT signature={signature}");
    Ok(())
}

fn account_data(client: &RpcClient, address: Pubkey) -> Result<Vec<u8>, String> {
    client
        .get_account(&address)
        .map(|account| account.data)
        .map_err(|error| format!("read {address}: {error}"))
}

fn keypair(path: &Path) -> Result<Keypair, String> {
    read_keypair_file(path).map_err(|error| format!("read {}: {error}", path.display()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_a_threshold_within_the_members() {
        let members = [Pubkey::new_unique(), Pubkey::new_unique()];
        assert!(check_membership(1, &members).is_ok());
        assert!(check_membership(2, &members).is_ok());
    }

    #[test]
    fn rejects_a_threshold_outside_the_members() {
        let members = [Pubkey::new_unique(), Pubkey::new_unique()];
        assert!(check_membership(0, &members).is_err());
        assert!(check_membership(3, &members).is_err());
    }

    fn vault_transaction(multisig: Pubkey, signers: &[Pubkey]) -> VaultTransaction {
        let vault = squads::vault_pda(multisig, 0);
        let mut account_keys = vec![vault];
        account_keys.extend(signers);
        VaultTransaction {
            multisig,
            creator: Pubkey::new_unique(),
            index: 1,
            bump: 0,
            vault_index: 0,
            vault_bump: 0,
            ephemeral_signer_bumps: vec![],
            message: squads_multisig::types::VaultTransactionMessage {
                num_signers: u8::try_from(account_keys.len()).unwrap(),
                num_writable_signers: 1,
                num_writable_non_signers: 0,
                account_keys,
                instructions: vec![],
                address_table_lookups: vec![],
            },
        }
    }

    #[test]
    fn executes_a_transaction_only_the_vault_or_the_member_signs() {
        let member = Pubkey::new_unique();
        let transaction = vault_transaction(Pubkey::new_unique(), &[member]);
        assert!(execute_accounts(&transaction, member).is_ok());
    }

    #[test]
    fn refuses_a_transaction_another_wallet_signs() {
        let other = Pubkey::new_unique();
        let transaction = vault_transaction(Pubkey::new_unique(), &[other]);
        let error = execute_accounts(&transaction, Pubkey::new_unique()).expect_err("refused");
        assert!(error.contains(&other.to_string()), "{error}");
    }

    #[test]
    fn refuses_a_transaction_with_an_ephemeral_signer() {
        let mut transaction = vault_transaction(Pubkey::new_unique(), &[]);
        transaction.ephemeral_signer_bumps.push(255);
        let error = execute_accounts(&transaction, Pubkey::new_unique()).expect_err("refused");
        assert!(error.contains("ephemeral signers"), "{error}");
    }

    #[test]
    fn rejects_a_member_named_twice() {
        let member = Pubkey::new_unique();
        assert!(check_membership(1, &[member, member]).is_err());
    }
}
