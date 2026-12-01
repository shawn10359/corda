use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::solana_program::pubkey::Pubkey;
use anchor_lang::{InstructionData, ToAccountMetas};
use clap::Args;
use program_clients::rbac;
use program_clients::vault::client::args as vault_args;
use solana_rpc_client::rpc_client::RpcClient;
use spl_token::state::AccountState;
use squad_operation::types::{NamedInstruction, SquadOperation, Squads};
use squads_file::SquadsFile;

use crate::{
    chain::{read_token_account, read_vault},
    dfns_squad::dfns_child_squad_solo_member,
    named_squad,
    rbac::{check_proxied_call, ProxiedCall},
    ProtocolAdminOperation,
};

/// Holds rbac's `update_vault_config` permission, with a member that signs through DFNS.
const SQUAD_NAME: &str = "DFNS Operators Squad (Slow)";

#[derive(Debug, Args)]
pub struct OfframpRotationArgs {
    /// The rbac program deployed to the target cluster. Each environment has its own.
    #[arg(long, value_name = "PUBKEY")]
    rbac_program: Pubkey,

    /// The vault whose offramp destination is rotated.
    #[arg(long, value_name = "PUBKEY")]
    vault: Pubkey,

    /// The new offramp destination: a token account for the vault's stablecoin mint, not a
    /// wallet address.
    #[arg(long, value_name = "PUBKEY")]
    offramp_destination: Pubkey,
}

pub fn operation(
    args: &OfframpRotationArgs,
    squads_file: &SquadsFile,
    rpc_client: &RpcClient,
) -> Result<ProtocolAdminOperation, String> {
    let squad = squads_file.by_name(SQUAD_NAME).unwrap();

    let ProxiedCall {
        vault_authority,
        expires_at,
    } = check_proxied_call::<vault_args::UpdateVaultConfig>(
        rpc_client,
        args.rbac_program,
        args.vault,
        "update_vault_config",
        squad,
    )?;

    let (vault_program, vault) = read_vault(rpc_client, args.vault)?;
    if args.offramp_destination == vault.offramp_destination {
        return Err(format!(
            "vault {}'s offramp destination is already {}",
            args.vault, args.offramp_destination
        ));
    }
    check_offramp_destination(args.offramp_destination, vault.stablecoin_mint, rpc_client)?;

    println!(
        "offramp destination: {} -> {}; expires at unix time {expires_at}, so the proposal must \
         execute before then",
        vault.offramp_destination, args.offramp_destination
    );

    let signer = dfns_child_squad_solo_member(rpc_client, squad)?;
    Ok(SquadOperation {
        squads: Squads::SingleSquad(named_squad(squad)),
        vault_ixs: vec![NamedInstruction {
            program: "RBAC".to_owned(),
            name: "update_vault_config (offramp destination)".to_owned(),
            ix: update_offramp_destination_ix(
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

fn check_offramp_destination(
    offramp_destination: Pubkey,
    stablecoin_mint: Pubkey,
    rpc_client: &RpcClient,
) -> Result<(), String> {
    let token_account = read_token_account(rpc_client, offramp_destination)?;
    if token_account.mint != stablecoin_mint {
        return Err(format!(
            "{offramp_destination} holds mint {}, not the vault's stablecoin {stablecoin_mint}",
            token_account.mint
        ));
    }
    if token_account.state != AccountState::Initialized {
        return Err(format!(
            "{offramp_destination} is {:?}, so it can't receive the stablecoin",
            token_account.state
        ));
    }
    Ok(())
}

fn update_offramp_destination_ix(
    args: &OfframpRotationArgs,
    vault_authority: Pubkey,
    signer: Pubkey,
    vault_program: Pubkey,
    expires_at: i64,
) -> Instruction {
    let accounts = rbac::client::accounts::UpdateVaultConfig {
        vault_authority,
        vault: args.vault,
        signer,
        vault_program,
        fee_recipient: None,
        offramp_destination: Some(args.offramp_destination),
        oracle_wrapper_config: None,
    }
    .to_account_metas(None)
    .into_iter()
    // Anchor marks an omitted optional account with the program's own id, and the bindings
    // fill in the id they were generated with, which is not the deployed program's.
    .map(|mut meta| {
        if meta.pubkey == rbac::ID {
            meta.pubkey = args.rbac_program;
        }
        meta
    })
    .collect();
    Instruction {
        program_id: args.rbac_program,
        accounts,
        data: rbac::client::args::UpdateVaultConfig {
            params: rbac::types::UpdateVaultConfigParams {
                compliance_authority: None,
                min_investment: None,
                entry_fee_bps: None,
                exit_fee_bps: None,
                price_tolerance_bps: None,
                oracle_wrapper: None,
            },
            expires_at,
        }
        .data(),
    }
}
