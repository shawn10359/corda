//! Reads every squad's on-chain `Multisig` account and checks it matches the
//! args it was created with. Checks every squad rather than stopping at the
//! first mismatch, so a single run reports everything wrong instead of one
//! problem at a time.

use std::collections::BTreeMap;

use anchor_lang::prelude::Pubkey;
use anchor_lang::AccountDeserialize;
use program_clients::squads::squads_multisig::accounts::Multisig;
use program_clients::squads::squads_multisig::types::{MultisigCreateArgsV2, Permissions};
use solana_rpc_client::rpc_client::RpcClient;

pub struct SquadRecord {
    pub create_key: Pubkey,
    pub multisig: Pubkey,
    pub name: String,
    pub args: MultisigCreateArgsV2,
}

pub fn validate_squads(client: &RpcClient, squads: &[SquadRecord]) -> Result<(), String> {
    let mismatches: Vec<String> = squads
        .iter()
        .filter_map(|squad| validate_squad(client, &squad.name, squad.multisig, &squad.args).err())
        .collect();

    if mismatches.is_empty() {
        Ok(())
    } else {
        Err(mismatches.join("\n"))
    }
}

fn validate_squad(
    client: &RpcClient,
    name: &str,
    multisig: Pubkey,
    expected: &MultisigCreateArgsV2,
) -> Result<(), String> {
    let account = client
        .get_account(&multisig)
        .map_err(|e| format!("squad {name} ({multisig}): read multisig: {e}"))?;
    let actual = Multisig::try_deserialize(&mut account.data.as_slice())
        .map_err(|e| format!("squad {name} ({multisig}): not a Squads multisig: {e}"))?;

    let mut mismatches = Vec::new();

    // On chain, "no config authority" is the default (all-zero) pubkey rather
    // than `None` - `MultisigCreateArgsV2` uses `Option` only in the
    // instruction args.
    let expected_config_authority = expected.config_authority.unwrap_or_default();
    if actual.config_authority != expected_config_authority {
        mismatches.push(format!(
            "config_authority is {}, expected {expected_config_authority}",
            actual.config_authority
        ));
    }
    if actual.threshold != expected.threshold {
        mismatches.push(format!(
            "threshold is {}, expected {}",
            actual.threshold, expected.threshold
        ));
    }
    if actual.time_lock != expected.time_lock {
        mismatches.push(format!(
            "time_lock is {}, expected {}",
            actual.time_lock, expected.time_lock
        ));
    }
    if actual.rent_collector != expected.rent_collector {
        mismatches.push(format!(
            "rent_collector is {:?}, expected {:?}",
            actual.rent_collector, expected.rent_collector
        ));
    }

    // Order isn't guaranteed to be preserved on chain, so compare keyed by member.
    let actual_members: BTreeMap<Pubkey, Permissions> = actual
        .members
        .iter()
        .map(|member| (member.key, member.permissions))
        .collect();
    let expected_members: BTreeMap<Pubkey, Permissions> = expected
        .members
        .iter()
        .map(|member| (member.key, member.permissions))
        .collect();
    if actual_members != expected_members {
        mismatches.push(format!(
            "members are {actual_members:?}, expected {expected_members:?}"
        ));
    }

    if mismatches.is_empty() {
        Ok(())
    } else {
        Err(format!(
            "squad {name} ({multisig}): {}",
            mismatches.join("; ")
        ))
    }
}
