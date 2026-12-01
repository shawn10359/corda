use anchor_lang::solana_program::pubkey::Pubkey;
use anchor_lang::Discriminator;
use program_clients::rbac;
use program_clients::squads::accounts::Multisig;
use solana_rpc_client::rpc_client::RpcClient;

use squads_file::SquadsFileEntry;

use crate::chain::{chain_time, read_vault_authority};

/// How long a proxied call's signed `expires_at` lasts when rbac sets no ceiling on it.
const UNCAPPED_EXPIRY_SECONDS: i64 = 30 * 24 * 60 * 60;

pub struct ProxiedCall {
    pub vault_authority: Pubkey,
    pub expires_at: i64,
}

pub fn check_proxied_call<T: Discriminator>(
    rpc_client: &RpcClient,
    rbac_program: Pubkey,
    vault: Pubkey,
    vault_ix_name: &str,
    squad: &SquadsFileEntry,
) -> Result<ProxiedCall, String> {
    let vault_authority = rbac::vault_authority_pda(rbac_program, vault);
    let vault_authority_state = read_vault_authority(rpc_client, rbac_program, vault_authority)?;
    let permission_holder = vault_authority_state.granted_authority(T::DISCRIMINATOR[0]);
    if permission_holder != *squad.vault {
        return Err(format!(
            "vault {vault}'s rbac {vault_ix_name} permission is {permission_holder}, not {}'s \
             vault {}",
            squad.name, squad.vault
        ));
    }
    let time_lock = Multisig::fetch(rpc_client, *squad.multisig)?.time_lock;
    let expires_at = expires_at(
        chain_time(rpc_client)?,
        vault_authority_state.expiry_window_seconds,
        time_lock,
    )?;
    Ok(ProxiedCall {
        vault_authority,
        expires_at,
    })
}

pub fn expires_at(now: i64, expiry_window_seconds: u32, time_lock: u32) -> Result<i64, String> {
    let lifetime = match expiry_window_seconds {
        0 => UNCAPPED_EXPIRY_SECONDS,
        window => i64::from(window),
    };
    if lifetime <= i64::from(time_lock) {
        return Err(format!(
            "rbac lets a proxied call be signed at most {lifetime}s ahead, but the squad's time \
             lock is {time_lock}s, so it would expire before it could execute"
        ));
    }
    Ok(now + lifetime)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn expires_at_uses_the_whole_window() {
        assert_eq!(expires_at(1_000, 2_592_000, 86_400), Ok(2_593_000));
    }

    #[test]
    fn an_uncapped_window_gets_the_default_lifetime() {
        assert_eq!(
            expires_at(1_000, 0, 86_400),
            Ok(1_000 + UNCAPPED_EXPIRY_SECONDS)
        );
    }

    #[test]
    fn a_window_no_longer_than_the_time_lock_is_refused() {
        assert!(expires_at(1_000, 86_400, 86_400).is_err());
    }
}
