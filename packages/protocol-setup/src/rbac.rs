//! Binding a vault to rbac and laying out its permission table.
//!
//! After `bind_vault` the vault's authority is the rbac `VaultAuthority` PDA and
//! every privileged vault instruction has to come through a proxy. The table
//! starts empty and fails closed, so a bind without grants leaves the vault
//! unusable.

use crate::rpc::{build_ix, send};
use crate::{ProgramIds, Result};
use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::solana_program::system_program;
use program_clients::{rbac as rbac_client, ZeroCopyAccountExt};
use rbac_client::accounts::VaultAuthority;
use solana_common::account_exists;
use solana_keypair::{Keypair, Signer};
use solana_rpc_client::rpc_client::RpcClient;

/// `set_vault_ix_permission` calls per transaction. The table is indexed by the
/// vault instruction's discriminator byte, so a full grant is a couple of dozen
/// calls and batching keeps that to a handful of transactions.
const GRANTS_PER_TX: usize = 8;

/// What a bind writes into the `VaultAuthority` beyond its principals. Grouped so
/// [`ensure_bound`] stays inside clippy's argument limit.
#[derive(Debug, Clone, Copy)]
pub struct BindSettings {
    /// Caps how far ahead a proxied transaction's `expires_at` may be set; `0`
    /// leaves it uncapped.
    pub expiry_window_seconds: u32,
    /// Where `reclaim_rent` sweeps the PDA's excess lamports.
    pub rent_destination: Pubkey,
}

/// `expiry_window_seconds` caps how far ahead a proxied transaction's
/// `expires_at` may be set; `0` leaves it uncapped.
pub fn bind_vault_ix(
    ids: &ProgramIds,
    vault: Pubkey,
    payer: Pubkey,
    bootstrap_authority: Pubkey,
    admin: Pubkey,
    expiry_window_seconds: u32,
) -> Instruction {
    build_ix(
        ids.rbac,
        rbac_client::client::accounts::BindVault {
            vault_authority: ids.vault_authority_pda(vault),
            payer,
            vault,
            bootstrap_authority,
            admin,
            vault_program: ids.vault,
            system_program: system_program::ID,
        },
        rbac_client::client::args::BindVault {
            expiry_window_seconds,
        },
    )
}

pub fn set_vault_ix_permission_ix(
    ids: &ProgramIds,
    vault_authority: Pubkey,
    admin: Pubkey,
    vault_ix_discriminator: u8,
    authority: Pubkey,
) -> Instruction {
    build_ix(
        ids.rbac,
        rbac_client::client::accounts::SetVaultIxPermission {
            vault_authority,
            admin,
        },
        rbac_client::client::args::SetVaultIxPermission {
            vault_ix_discriminator,
            authority,
        },
    )
}

pub fn set_rent_destination_ix(
    ids: &ProgramIds,
    vault_authority: Pubkey,
    admin: Pubkey,
    new_destination: Pubkey,
) -> Instruction {
    build_ix(
        ids.rbac,
        rbac_client::client::accounts::SetRentDestination {
            vault_authority,
            admin,
        },
        rbac_client::client::args::SetRentDestination { new_destination },
    )
}

pub fn set_expiry_window_ix(
    ids: &ProgramIds,
    vault_authority: Pubkey,
    admin: Pubkey,
    expiry_window_seconds: u32,
) -> Instruction {
    build_ix(
        ids.rbac,
        rbac_client::client::accounts::SetExpiryWindow {
            vault_authority,
            admin,
        },
        rbac_client::client::args::SetExpiryWindow {
            expiry_window_seconds,
        },
    )
}

/// Bind the vault to rbac under `admin`, unless it is already bound. `payer`
/// funds the PDA rent, the current vault authority co-signs to authorize the
/// handover, and the incoming admin signs to prove the key is reachable.
///
/// Two instructions in one transaction: `bind_vault` writes the admin as
/// `rent_destination`, so `set_rent_destination` follows it. The second sees the
/// first's state and needs no signature the bind does not already carry, so pairing
/// them leaves no window in which the destination is wrong.
///
/// `settings` only applies to a fresh bind — an already-bound vault keeps its
/// configured ceiling and rent destination; retune them with
/// [`set_expiry_window`] and [`set_rent_destination`].
pub fn ensure_bound(
    client: &RpcClient,
    ids: &ProgramIds,
    vault: Pubkey,
    payer: &Keypair,
    bootstrap_authority: &Keypair,
    admin: &Keypair,
    settings: BindSettings,
) -> Result<Pubkey> {
    let vault_authority = ids.vault_authority_pda(vault);
    if account_exists(client, vault_authority)? {
        return Ok(vault_authority);
    }
    let instructions = [
        bind_vault_ix(
            ids,
            vault,
            payer.pubkey(),
            bootstrap_authority.pubkey(),
            admin.pubkey(),
            settings.expiry_window_seconds,
        ),
        set_rent_destination_ix(
            ids,
            vault_authority,
            admin.pubkey(),
            settings.rent_destination,
        ),
    ];
    send(client, &instructions, payer, &[bootstrap_authority, admin])?;
    Ok(vault_authority)
}

/// Point `reclaim_rent` at `destination`. Only needed to move it off what
/// [`ensure_bound`] recorded.
///
/// `payer` covers the fee and `admin` only signs, so the admin key can hold no
/// SOL at all — which is what lets it be a key nothing ever funds.
pub fn set_rent_destination(
    client: &RpcClient,
    ids: &ProgramIds,
    vault_authority: Pubkey,
    payer: &Keypair,
    admin: &Keypair,
    destination: Pubkey,
) -> Result<()> {
    let ix = set_rent_destination_ix(ids, vault_authority, admin.pubkey(), destination);
    send(client, &[ix], payer, &[admin])
}

/// Retune the ceiling on how far ahead a proxied transaction's `expires_at` may
/// be set. `0` removes the ceiling.
///
/// `payer` covers the fee and `admin` only signs, as in [`set_rent_destination`],
/// so the admin key stays one that nothing has to fund.
pub fn set_expiry_window(
    client: &RpcClient,
    ids: &ProgramIds,
    vault_authority: Pubkey,
    payer: &Keypair,
    admin: &Keypair,
    expiry_window_seconds: u32,
) -> Result<()> {
    let ix = set_expiry_window_ix(ids, vault_authority, admin.pubkey(), expiry_window_seconds);
    send(client, &[ix], payer, &[admin])
}

/// Read the vault's rbac state: its admin, its rent destination, its expiry
/// window and the permission table, which is indexed by the vault instruction's
/// discriminator byte and holds `Pubkey::default()` where nothing is granted.
pub fn read_vault_authority(client: &RpcClient, vault_authority: Pubkey) -> Result<VaultAuthority> {
    let account = client
        .get_account_with_commitment(&vault_authority, client.commitment())
        .map_err(|e| crate::SetupError::Rpc(format!("{e:?}")))?
        .value
        .ok_or_else(|| {
            crate::SetupError::Precondition(format!(
                "no rbac VaultAuthority at {vault_authority}; the vault is not bound"
            ))
        })?;
    VaultAuthority::try_decode(&account.data).map_err(|e| {
        crate::SetupError::Precondition(format!("{vault_authority} is not a VaultAuthority: {e}"))
    })
}

/// Grant `authority` permission to call each vault instruction in
/// `discriminators`, signed by the rbac admin and paid for by `payer` — the
/// admin holds no SOL. See [`crate::proxies::proxied_discriminators`] for the
/// full proxied set.
pub fn grant(
    client: &RpcClient,
    ids: &ProgramIds,
    vault_authority: Pubkey,
    payer: &Keypair,
    admin: &Keypair,
    discriminators: &[u8],
    authority: Pubkey,
) -> Result<()> {
    for batch in discriminators.chunks(GRANTS_PER_TX) {
        let instructions: Vec<Instruction> = batch
            .iter()
            .map(|discriminator| {
                set_vault_ix_permission_ix(
                    ids,
                    vault_authority,
                    admin.pubkey(),
                    *discriminator,
                    authority,
                )
            })
            .collect();
        send(client, &instructions, payer, &[admin])?;
    }
    Ok(())
}
