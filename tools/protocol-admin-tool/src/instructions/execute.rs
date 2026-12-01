use anchor_lang::solana_program::pubkey::Pubkey;
use clap::Args;
use solana_rpc_client::rpc_client::RpcClient;
use squad_operation::types::ExecuteOnlyOperation;
use squads_file::SquadsFile;

use crate::{dfns_squad::dfns_child_squad_solo_member, named_squad, ProtocolAdminOperation};

#[derive(Debug, Args)]
pub struct ExecuteArgs {
    /// The multisig that owns the vault transaction.
    #[arg(long, value_name = "PUBKEY")]
    multisig: Pubkey,

    /// The vault transaction's index in the multisig.
    #[arg(long, value_name = "INDEX")]
    transaction_index: u64,
}

pub fn operation(
    args: &ExecuteArgs,
    squads_file: &SquadsFile,
    rpc_client: &RpcClient,
) -> Result<ProtocolAdminOperation, String> {
    let squad = squads_file.by_multisig(args.multisig).ok_or_else(|| {
        format!(
            "the squads file has no squad with multisig {}",
            args.multisig
        )
    })?;
    let executor = dfns_child_squad_solo_member(rpc_client, squad)?;
    Ok(ExecuteOnlyOperation {
        squad: named_squad(squad),
        transaction_index: args.transaction_index,
        executor,
    }
    .into())
}
