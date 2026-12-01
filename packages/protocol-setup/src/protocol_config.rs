//! The singleton `ProtocolConfig` that pins who may call `initialize_vault`.
//!
//! Only the program upgrade authority signs the bootstrap; the init authority
//! is recorded by pubkey. A wrong value is correctable with
//! `reset_init_authority`, which the same upgrade authority can call, so the
//! caller needs one key rather than two.

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::solana_program::system_program;
use program_clients::vault as vault_client;
use solana_keypair::{Keypair, Signer};
use solana_loader_v3_interface::get_program_data_address;
use solana_rpc_client::rpc_client::RpcClient;

use crate::rpc::{build_ix, send};
use crate::{ProgramIds, Result};
use solana_common::account_exists;

pub fn initialize_protocol_config_ix(
    ids: &ProgramIds,
    payer: Pubkey,
    upgrade_authority: Pubkey,
    init_authority: Pubkey,
) -> Instruction {
    let program_data = get_program_data_address(&ids.vault);
    build_ix(
        ids.vault,
        vault_client::client::accounts::InitializeProtocolConfig {
            config: ids.protocol_config_pda(),
            payer,
            upgrade_authority,
            program: ids.vault,
            program_data,
            system_program: system_program::ID,
        },
        vault_client::client::args::InitializeProtocolConfig { init_authority },
    )
}

/// Bootstrap the config with `init_authority` recorded, unless it already
/// exists.
///
/// A send that fails while the config turns out to exist is treated as success:
/// a concurrent caller can win the race, and the account is a singleton either
/// way.
pub fn ensure_protocol_config(
    client: &RpcClient,
    ids: &ProgramIds,
    payer: &Keypair,
    upgrade_authority: &Keypair,
    init_authority: Pubkey,
) -> Result<()> {
    let config = ids.protocol_config_pda();
    if account_exists(client, config)? {
        return Ok(());
    }
    let ix = initialize_protocol_config_ix(
        ids,
        payer.pubkey(),
        upgrade_authority.pubkey(),
        init_authority,
    );
    match send(client, &[ix], payer, &[upgrade_authority]) {
        Ok(()) => Ok(()),
        Err(e) => {
            if account_exists(client, config)? {
                Ok(())
            } else {
                Err(e)
            }
        }
    }
}

pub fn reset_init_authority_ix(
    ids: &ProgramIds,
    upgrade_authority: Pubkey,
    new_authority: Pubkey,
) -> Instruction {
    let program_data = get_program_data_address(&ids.vault);
    build_ix(
        ids.vault,
        vault_client::client::accounts::ResetInitAuthority {
            config: ids.protocol_config_pda(),
            upgrade_authority,
            program: ids.vault,
            program_data,
        },
        vault_client::client::args::ResetInitAuthority { new_authority },
    )
}

/// Point the config at `new_authority`, on the authority of the program's
/// upgrade authority alone. `new_authority` never signs, so it can be an address
/// held by a multisig or a custody service that the caller cannot sign for.
///
/// Returns without sending when the config already records `new_authority`,
/// which is what makes a re-run after a partial deploy cheap rather than a
/// second transaction.
pub fn reset_init_authority(
    client: &RpcClient,
    ids: &ProgramIds,
    upgrade_authority: &Keypair,
    new_authority: Pubkey,
) -> Result<()> {
    if init_authority(client, ids)? == Some(new_authority) {
        return Ok(());
    }
    let ix = reset_init_authority_ix(ids, upgrade_authority.pubkey(), new_authority);
    send(client, &[ix], upgrade_authority, &[])
}

/// The key currently recorded as allowed to call `initialize_vault`, or `None`
/// when the config has not been bootstrapped. Read it before initializing a
/// vault so a mismatch is reported by name instead of failing with a bare
/// `Unauthorized`.
pub fn init_authority(client: &RpcClient, ids: &ProgramIds) -> Result<Option<Pubkey>> {
    let config = ids.protocol_config_pda();
    let Some(account) = client
        .get_account_with_commitment(&config, client.commitment())
        .map_err(|e| crate::SetupError::Rpc(format!("{e:?}")))?
        .value
    else {
        return Ok(None);
    };
    let parsed = <vault_client::accounts::ProtocolConfig as anchor_lang::AccountDeserialize>::try_deserialize(
        &mut account.data.as_slice(),
    )
    .map_err(|e| crate::SetupError::Precondition(format!("{config} is not a ProtocolConfig: {e}")))?;
    Ok(Some(parsed.init_authority))
}
