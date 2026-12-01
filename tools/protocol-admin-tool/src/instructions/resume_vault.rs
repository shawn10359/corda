use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::solana_program::pubkey::Pubkey;
use anchor_lang::{InstructionData, ToAccountMetas};
use clap::{ArgGroup, Args};
use program_clients::vault::client::args as vault_args;
use program_clients::{rbac, vault};
use solana_rpc_client::rpc_client::RpcClient;
use squad_operation::types::{NamedInstruction, SquadOperation, Squads};
use squads_file::SquadsFile;

use crate::{
    chain::read_vault,
    dfns_squad::dfns_child_squad_solo_member,
    named_squad,
    rbac::{check_proxied_call, ProxiedCall},
    ProtocolAdminOperation,
};

/// Holds rbac's `resume` permission, with a member that signs through DFNS.
const SQUAD_NAME: &str = "DFNS Operators Squad (Medium)";

#[derive(Debug, Args)]
#[command(group(
    ArgGroup::new("resume")
        .args(["deposits", "redemptions"])
        .required(true)
        .multiple(true)
))]
pub struct ResumeVaultArgs {
    /// The rbac program deployed to the target cluster. Each environment has its own.
    #[arg(long, value_name = "PUBKEY")]
    rbac_program: Pubkey,

    /// The vault to resume.
    #[arg(long, value_name = "PUBKEY")]
    vault: Pubkey,

    /// Resume deposits. The vault refuses unless they are paused.
    #[arg(long)]
    deposits: bool,

    /// Resume redemptions. The vault refuses unless they are paused.
    #[arg(long)]
    redemptions: bool,
}

pub fn operation(
    args: &ResumeVaultArgs,
    squads_file: &SquadsFile,
    rpc_client: &RpcClient,
) -> Result<ProtocolAdminOperation, String> {
    let squad = squads_file.by_name(SQUAD_NAME).unwrap();

    let ProxiedCall {
        vault_authority,
        expires_at,
    } = check_proxied_call::<vault_args::Resume>(
        rpc_client,
        args.rbac_program,
        args.vault,
        "resume",
        squad,
    )?;

    let (vault_program, vault) = read_vault(rpc_client, args.vault)?;
    check_resumable(args, &vault)?;

    println!(
        "resume deposits: {}, redemptions: {}; expires at unix time {expires_at}, so the \
         proposal must execute before then",
        args.deposits, args.redemptions
    );

    let signer = dfns_child_squad_solo_member(rpc_client, squad)?;
    Ok(SquadOperation {
        squads: Squads::SingleSquad(named_squad(squad)),
        vault_ixs: vec![NamedInstruction {
            program: "RBAC".to_owned(),
            name: "resume".to_owned(),
            ix: resume_ix(
                args,
                vault_authority,
                *squad.vault,
                vault_program,
                expires_at,
            ),
        }],
        signers: vec![signer],
    }
    .into())
}

fn check_resumable(args: &ResumeVaultArgs, vault: &vault::accounts::Vault) -> Result<(), String> {
    if vault.emergency_stop != 0 {
        return Err(format!(
            "vault {} is emergency-stopped; lift the stop first",
            args.vault
        ));
    }
    if args.deposits && vault.deposits_paused == 0 {
        return Err(format!("vault {}'s deposits are not paused", args.vault));
    }
    if args.redemptions && vault.redemptions_paused == 0 {
        return Err(format!("vault {}'s redemptions are not paused", args.vault));
    }
    Ok(())
}

fn resume_ix(
    args: &ResumeVaultArgs,
    vault_authority: Pubkey,
    signer: Pubkey,
    vault_program: Pubkey,
    expires_at: i64,
) -> Instruction {
    Instruction {
        program_id: args.rbac_program,
        accounts: rbac::client::accounts::Resume {
            vault_authority,
            vault: args.vault,
            signer,
            vault_program,
        }
        .to_account_metas(None),
        data: rbac::client::args::Resume {
            params: rbac::types::ResumeParams {
                deposits: args.deposits,
                redemptions: args.redemptions,
            },
            expires_at,
        }
        .data(),
    }
}
