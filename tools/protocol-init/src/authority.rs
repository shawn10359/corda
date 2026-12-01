//! The closing steps, which run on the build agent rather than in K8s: they are
//! signed by the deploy authority, and that key never enters K8s.

use std::path::PathBuf;

use anchor_lang::prelude::Pubkey;
use protocol_setup::{program, protocol_config, ProgramIds};
use solana_commitment_config::CommitmentConfig;
use solana_keypair::Signer;
use solana_rpc_client::rpc_client::RpcClient;

use crate::error::Result;
use crate::keys;

/// The protocol config is the vault program's own singleton, so the other two
/// ids play no part in these instructions.
fn vault_program(vault: Pubkey) -> ProgramIds {
    ProgramIds::new(vault, vault, vault)
}

pub struct BootstrapProtocolConfigArgs {
    pub rpc_url: String,
    pub vault_program_id: Pubkey,
    /// The program's upgrade authority, which is the only signature
    /// `initialize_protocol_config` takes. It also pays the config's rent.
    pub authority: PathBuf,
    /// Recorded as the key allowed to call `initialize_vault`. It does not sign,
    /// so this is the address the keygen phase published for a key that never
    /// leaves K8s.
    pub init_authority: Pubkey,
}

/// Bootstrap the singleton protocol config, unless it is already there.
///
/// This runs between the two in-K8s phases: keygen has to have published the
/// init authority's address, and initialize cannot create a vault until the
/// config admits that address.
pub fn bootstrap_protocol_config(args: &BootstrapProtocolConfigArgs) -> Result<()> {
    let client =
        RpcClient::new_with_commitment(args.rpc_url.clone(), CommitmentConfig::confirmed());
    let authority = keys::read_from_file(&args.authority)?;
    let ids = vault_program(args.vault_program_id);
    protocol_config::ensure_protocol_config(
        &client,
        &ids,
        &authority,
        &authority,
        args.init_authority,
    )?;
    let recorded = protocol_config::init_authority(&client, &ids)?;
    match recorded {
        Some(recorded) if recorded == args.init_authority => {
            println!("protocol config admits {recorded}");
            Ok(())
        }
        // An earlier run bootstrapped it against a different key, so this one
        // did nothing. Saying so beats letting the initialize phase fail with a
        // bare Unauthorized.
        Some(recorded) => Err(protocol_setup::SetupError::Precondition(format!(
            "protocol config already admits {recorded}, not {}; reset-init-authority can repoint it",
            args.init_authority
        ))
        .into()),
        None => Err(protocol_setup::SetupError::Precondition(
            "protocol config is still absent after bootstrapping it".to_owned(),
        )
        .into()),
    }
}

pub struct ResetInitAuthorityArgs {
    pub rpc_url: String,
    pub vault_program_id: Pubkey,
    /// The program's upgrade authority, which is what this instruction is gated
    /// on. The incoming authority does not sign, so it can be an address nothing
    /// in the pipeline can sign for.
    pub authority: PathBuf,
    pub new_authority: Pubkey,
}

/// Point the config at whoever may call `initialize_vault` from here on.
///
/// Ordering against the rotation below is load-bearing: this is gated on the
/// upgrade authority, so it has to run while the deploy authority still holds
/// it.
pub fn reset_init_authority(args: &ResetInitAuthorityArgs) -> Result<()> {
    let client =
        RpcClient::new_with_commitment(args.rpc_url.clone(), CommitmentConfig::confirmed());
    let authority = keys::read_from_file(&args.authority)?;
    let ids = vault_program(args.vault_program_id);
    protocol_config::reset_init_authority(&client, &ids, &authority, args.new_authority)?;
    println!(
        "init authority of {} is {}",
        args.vault_program_id, args.new_authority
    );
    Ok(())
}

pub struct RotateUpgradeAuthorityArgs {
    pub rpc_url: String,
    pub program_ids: Vec<Pubkey>,
    pub authority: PathBuf,
    pub new_authority: Pubkey,
}

/// Hand every deployed program to its lasting upgrade authority.
///
/// Unchecked, so the incoming authority never signs — a Squads vault or a
/// custody address can receive the programs without the pipeline holding
/// anything for it. Programs already pointing at `new_authority` are skipped, so
/// a partial run is resumed rather than restarted.
pub fn rotate_upgrade_authority(args: &RotateUpgradeAuthorityArgs) -> Result<()> {
    let client =
        RpcClient::new_with_commitment(args.rpc_url.clone(), CommitmentConfig::confirmed());
    let authority = keys::read_from_file(&args.authority)?;
    for program_id in &args.program_ids {
        let current = solana_common::program::upgrade_authority(&client, *program_id)?;
        if current == Some(args.new_authority) {
            println!("{program_id} already held by {}", args.new_authority);
            continue;
        }
        if current != Some(authority.pubkey()) {
            return Err(protocol_setup::SetupError::Precondition(format!(
                "{program_id} is held by {}, which is neither {} nor the target {}",
                current
                    .map(|key| key.to_string())
                    .unwrap_or_else(|| "nobody (immutable)".to_owned()),
                authority.pubkey(),
                args.new_authority,
            ))
            .into());
        }
        program::set_upgrade_authority(&client, *program_id, &authority, args.new_authority)?;
        println!("{program_id} handed to {}", args.new_authority);
    }
    Ok(())
}
