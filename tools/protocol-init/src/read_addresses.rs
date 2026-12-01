//! The addresses a deployment is running on, as JSON.
//!
//! The namespace supplies only what chain cannot: the vault and oracle ids, the program
//! ids, and the custody wallets the initialize phase granted. Every other address here is
//! derived from those or read off the vault account.
//!
//! The JSON goes to stdout and anything worth an operator's attention to stderr, so a
//! caller can capture the one without the other.

use std::collections::BTreeMap;
use std::fmt::Display;
use std::str::FromStr;

use anchor_lang::prelude::Pubkey;
use protocol_setup::{vault, ProgramIds};
use solana_commitment_config::CommitmentConfig;
use solana_rpc_client::rpc_client::RpcClient;

use crate::cluster::Cluster;
use crate::error::{Error, Result};

pub struct Args {
    pub namespace: String,
    pub rpc_url: String,
    pub deploy_addresses_config_map: String,
}

pub fn run(args: &Args) -> Result<()> {
    let cluster = Cluster::connect(&args.namespace)?;
    let published = cluster.require_config_map(&args.deploy_addresses_config_map)?;

    let ids = ProgramIds::new(
        parse(&published, "vault-program")?,
        parse(&published, "rbac-program")?,
        parse(&published, "oracle-wrapper-program")?,
    );
    let vault_id: u64 = parse(&published, "vault-id")?;
    let vault_pda = ids.vault_pda(vault_id);

    let client =
        RpcClient::new_with_commitment(args.rpc_url.clone(), CommitmentConfig::confirmed());
    let vault_state = vault::read(&client, vault_pda)?.ok_or_else(|| {
        Error::precondition(format!(
            "no vault at {vault_pda}, which is where vault {vault_id} on program {} would be — \
             is configmap {} describing a deployment that was replaced?",
            ids.vault, args.deploy_addresses_config_map,
        ))
    })?;
    // The seeds could produce this address for a vault holding any id, so read it back
    // rather than trusting the derivation to have found the right deployment.
    if vault_state.vault_id != vault_id {
        return Err(Error::precondition(format!(
            "the vault at {vault_pda} holds id {} but configmap {} says {vault_id}",
            vault_state.vault_id, args.deploy_addresses_config_map,
        )));
    }

    // What the namespace records, with the derived and on-chain values over the top. Taken
    // whole rather than by name so this stays in step with what the initialize phase
    // publishes: a key added there arrives here without an edit.
    let vault_authority = ids.vault_authority_pda(vault_pda);
    let mut addresses = published.clone();
    addresses.extend([
        ("vault".to_owned(), vault_pda.to_string()),
        ("vault-authority".to_owned(), vault_authority.to_string()),
        (
            "protocol-config".to_owned(),
            ids.protocol_config_pda().to_string(),
        ),
        (
            "fee-escrow".to_owned(),
            ids.fee_escrow_pda(vault_pda).to_string(),
        ),
        (
            "compliance-authority".to_owned(),
            vault_state.compliance_authority.to_string(),
        ),
        (
            "stablecoin-mint".to_owned(),
            vault_state.stablecoin_mint.to_string(),
        ),
        (
            "vtoken-mint".to_owned(),
            vault_state.vtoken_mint.to_string(),
        ),
        (
            "stablecoin-vault".to_owned(),
            vault_state.stablecoin_vault.to_string(),
        ),
        (
            "vtoken-vault".to_owned(),
            vault_state.vtoken_vault.to_string(),
        ),
        (
            "fee-recipient".to_owned(),
            vault_state.fee_recipient.to_string(),
        ),
        (
            "offramp-destination".to_owned(),
            vault_state.offramp_destination.to_string(),
        ),
        (
            "vtoken-oracle-config".to_owned(),
            vault_state.vtoken_oracle_wrapper_config.to_string(),
        ),
        (
            "vtoken-price-feed".to_owned(),
            vault_state.vtoken_price_feed.to_string(),
        ),
        (
            "stablecoin-oracle-config".to_owned(),
            vault_state.stablecoin_oracle_wrapper_config.to_string(),
        ),
        (
            "stablecoin-price-feed".to_owned(),
            vault_state.stablecoin_price_feed.to_string(),
        ),
    ]);

    notes(&addresses, &vault_state, vault_authority, ids);

    let json = serde_json::to_string_pretty(&addresses)
        .map_err(|e| Error::precondition(format!("could not render the addresses as JSON: {e}")))?;
    println!("{json}");
    Ok(())
}

/// Where the chain has moved away from what the namespace records. This is the one thing
/// here the JSON cannot carry, so it prints wherever the JSON goes.
///
/// A divergence is reported rather than refused. Rotating the vault authority or
/// repointing an oracle are things an admin is allowed to do, and a deploy step that
/// failed on them would break the pipeline for a legitimate change.
fn notes(
    addresses: &BTreeMap<String, String>,
    state: &program_clients::vault::accounts::Vault,
    vault_authority: Pubkey,
    ids: ProgramIds,
) {
    if state.authority != vault_authority {
        eprintln!(
            "note: the vault answers to {}, not to the rbac vault authority {vault_authority} — \
             it has been handed on with set_authority",
            state.authority,
        );
    }
    for (label, wired) in [
        ("vtoken", state.vtoken_oracle_wrapper_config),
        ("stablecoin", state.stablecoin_oracle_wrapper_config),
    ] {
        let Some(id) = addresses.get(&format!("{label}-oracle-id")) else {
            continue;
        };
        let Ok(id) = id.parse::<u64>() else { continue };
        let derived = ids.oracle_pdas(id).config;
        if wired != derived {
            eprintln!(
                "note: the {label} oracle is {wired}, not the {derived} that {label}-oracle-id \
                 {id} derives — the vault has been repointed.",
            );
        }
    }
}

fn parse<T: FromStr<Err: Display>>(published: &BTreeMap<String, String>, key: &str) -> Result<T> {
    let value = published.get(key).ok_or_else(|| {
        Error::precondition(format!(
            "no `{key}` in the deploy addresses configmap; run the initialize phase first"
        ))
    })?;
    value
        .parse()
        .map_err(|e| Error::precondition(format!("published `{key}` is {value}: {e}")))
}
