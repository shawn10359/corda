//! Prints the protocol's on-chain accounts.

use std::collections::BTreeMap;
use std::process::ExitCode;

use anchor_lang::prelude::Pubkey;
use clap::{Parser, Subcommand};
use program_clients::rbac::{self, accounts::VaultAuthority};
use protocol_setup::proxies::proxied_discriminators;
use protocol_setup::rbac::read_vault_authority;
use serde_json::{json, Map, Value};
use solana_commitment_config::CommitmentConfig;
use solana_common::cli_config;
use solana_rpc_client::rpc_client::RpcClient;

#[derive(Parser)]
#[command(about)]
struct Cli {
    /// RPC endpoint. Defaults to the one the Solana CLI is configured for.
    #[arg(long, env = "SOLANA_RPC_URL", hide_env_values = true)]
    rpc_url: Option<String>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    /// The rbac vault authority governing a vault, with `permissions` keyed by vault
    /// instruction name. An instruction granted to nobody shows the default key.
    VaultAuthority {
        #[arg(long)]
        rbac_program_id: Pubkey,
        #[arg(long)]
        vault_address: Pubkey,
    },
}

fn main() -> ExitCode {
    match run(Cli::parse()) {
        Ok(output) => {
            println!("{output:#}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!("protocol-read: {error}");
            ExitCode::FAILURE
        }
    }
}

fn run(cli: Cli) -> Result<Value, String> {
    let client = RpcClient::new_with_commitment(
        cli_config::resolve_rpc_url(cli.rpc_url),
        CommitmentConfig::confirmed(),
    );
    match cli.command {
        Command::VaultAuthority {
            rbac_program_id,
            vault_address,
        } => vault_authority(&client, rbac_program_id, vault_address),
    }
}

fn vault_authority(
    client: &RpcClient,
    rbac_program_id: Pubkey,
    vault_address: Pubkey,
) -> Result<Value, String> {
    let address = rbac::vault_authority_pda(rbac_program_id, vault_address);
    let authority = read_vault_authority(client, address).map_err(|error| error.to_string())?;
    let discriminators = proxied_discriminators().map_err(|error| error.to_string())?;
    Ok(json!({
        "address": address.to_string(),
        "admin": authority.admin.to_string(),
        "rent_destination": authority.rent_destination.to_string(),
        "expiry_window_seconds": authority.expiry_window_seconds,
        "permissions": permissions_by_name(&authority, &discriminators),
    }))
}

fn permissions_by_name(
    authority: &VaultAuthority,
    discriminators: &BTreeMap<String, u8>,
) -> Map<String, Value> {
    discriminators
        .iter()
        .map(|(name, &discriminator)| {
            let grant = authority.granted_authority(discriminator);
            (name.clone(), json!(grant.to_string()))
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use bytemuck::Zeroable;

    use super::*;

    #[test]
    fn each_permission_is_listed_under_its_instruction_name() {
        let granted = Pubkey::new_unique();
        let mut authority = VaultAuthority::zeroed();
        authority.permissions[7] = granted;
        let discriminators = BTreeMap::from([("pause".to_owned(), 7), ("resume".to_owned(), 8)]);

        let permissions = permissions_by_name(&authority, &discriminators);

        assert_eq!(permissions["pause"], json!(granted.to_string()));
        assert_eq!(permissions["resume"], json!(Pubkey::default().to_string()));
    }
}
