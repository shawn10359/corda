use anchor_lang::{prelude::Pubkey, solana_program::system_program};
use program_clients::{rbac, vault::accounts::Vault};
use solana_rpc_client::rpc_client::RpcClient;
use spl_associated_token_account::{
    get_associated_token_address_with_program_id,
    instruction::create_associated_token_account_idempotent,
};

use crate::config::CuratorContractSettings;

use super::accounts::{
    deposit_snapshot_pda, fee_escrow_pda, read_vault, redemption_snapshot_pda, vault_authority_pda,
    SettleDepositSnapshotAccounts, SettleRedemptionSnapshotAccounts,
};
use super::error::ContractError;
use super::transaction::{
    build_ix, prepare_proxy_transaction, prepare_reclaiming_proxy_transaction, proxy_expires_at,
    writable_remaining_accounts,
};
use super::PreparedCuratorTransaction;

pub(super) fn prepare_create_deposit_snapshot(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    snapshot_id: u64,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let snapshot = deposit_snapshot_pda(settings, vault, snapshot_id);
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    prepare_proxy_transaction(
        settings,
        rpc,
        "Create deposit settlement snapshot",
        expires_at,
        vec![build_ix(
            settings.rbac_program_id,
            rbac::client::accounts::CreateDepositSnapshot {
                vault_authority,
                vault,
                signer: wallet,
                vault_program: settings.vault_program_id,
                payer: settings.payer,
                snapshot,
                system_program: system_program::ID,
            },
            rbac::client::args::CreateDepositSnapshot {
                snapshot_id,
                expires_at,
            },
        )],
    )
}

pub(super) fn prepare_create_redemption_snapshot(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    snapshot_id: u64,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let snapshot = redemption_snapshot_pda(settings, vault, snapshot_id);
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    prepare_proxy_transaction(
        settings,
        rpc,
        "Create redemption settlement snapshot",
        expires_at,
        vec![build_ix(
            settings.rbac_program_id,
            rbac::client::accounts::CreateRedemptionSnapshot {
                vault_authority,
                vault,
                signer: wallet,
                vault_program: settings.vault_program_id,
                payer: settings.payer,
                snapshot,
                system_program: system_program::ID,
            },
            rbac::client::args::CreateRedemptionSnapshot {
                snapshot_id,
                expires_at,
            },
        )],
    )
}

/// Create, populate, and seal a deposit snapshot atomically.
///
/// The vault instructions are intentionally separate on-chain instructions: the
/// create must initialize the PDA before the add can mutate it, and the seal must
/// observe the populated total. Solana executes the instruction list atomically,
/// so callers get one approval and an all-or-nothing batch lifecycle.
pub(super) fn prepare_create_add_seal_deposit_snapshot(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    snapshot_id: u64,
    proposals: Vec<Pubkey>,
) -> Result<PreparedCuratorTransaction, ContractError> {
    if proposals.is_empty() {
        return Err(ContractError::invalid(
            "at least one proposal is required for a combined deposit snapshot",
        ));
    }

    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let snapshot = deposit_snapshot_pda(settings, vault, snapshot_id);
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    let create_ix = build_ix(
        settings.rbac_program_id,
        rbac::client::accounts::CreateDepositSnapshot {
            vault_authority,
            vault,
            signer: wallet,
            vault_program: settings.vault_program_id,
            payer: settings.payer,
            snapshot,
            system_program: system_program::ID,
        },
        rbac::client::args::CreateDepositSnapshot {
            snapshot_id,
            expires_at,
        },
    );
    let mut add_ix = build_ix(
        settings.rbac_program_id,
        rbac::client::accounts::AddToDepositSnapshot {
            vault_authority,
            vault,
            signer: wallet,
            vault_program: settings.vault_program_id,
            snapshot,
        },
        rbac::client::args::AddToDepositSnapshot { expires_at },
    );
    add_ix
        .accounts
        .extend(writable_remaining_accounts(&proposals));
    let seal_ix = build_ix(
        settings.rbac_program_id,
        rbac::client::accounts::SealDepositSnapshot {
            vault_authority,
            vault,
            signer: wallet,
            vault_program: settings.vault_program_id,
            snapshot,
        },
        rbac::client::args::SealDepositSnapshot { expires_at },
    );

    prepare_proxy_transaction(
        settings,
        rpc,
        "Create, add, and seal deposit settlement snapshot",
        expires_at,
        vec![create_ix, add_ix, seal_ix],
    )
}

/// Create, populate, and seal a redemption snapshot atomically.
pub(super) fn prepare_create_add_seal_redemption_snapshot(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    snapshot_id: u64,
    proposals: Vec<Pubkey>,
) -> Result<PreparedCuratorTransaction, ContractError> {
    if proposals.is_empty() {
        return Err(ContractError::invalid(
            "at least one proposal is required for a combined redemption snapshot",
        ));
    }

    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let snapshot = redemption_snapshot_pda(settings, vault, snapshot_id);
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    let create_ix = build_ix(
        settings.rbac_program_id,
        rbac::client::accounts::CreateRedemptionSnapshot {
            vault_authority,
            vault,
            signer: wallet,
            vault_program: settings.vault_program_id,
            payer: settings.payer,
            snapshot,
            system_program: system_program::ID,
        },
        rbac::client::args::CreateRedemptionSnapshot {
            snapshot_id,
            expires_at,
        },
    );
    let mut add_ix = build_ix(
        settings.rbac_program_id,
        rbac::client::accounts::AddToRedemptionSnapshot {
            vault_authority,
            vault,
            signer: wallet,
            vault_program: settings.vault_program_id,
            snapshot,
        },
        rbac::client::args::AddToRedemptionSnapshot { expires_at },
    );
    add_ix
        .accounts
        .extend(writable_remaining_accounts(&proposals));
    let seal_ix = build_ix(
        settings.rbac_program_id,
        rbac::client::accounts::SealSnapshot {
            vault_authority,
            vault,
            signer: wallet,
            vault_program: settings.vault_program_id,
            snapshot,
        },
        rbac::client::args::SealSnapshot { expires_at },
    );

    prepare_proxy_transaction(
        settings,
        rpc,
        "Create, add, and seal redemption settlement snapshot",
        expires_at,
        vec![create_ix, add_ix, seal_ix],
    )
}

pub(super) fn prepare_add_to_deposit_snapshot(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    snapshot: Pubkey,
    proposals: Vec<Pubkey>,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    let mut ix = build_ix(
        settings.rbac_program_id,
        rbac::client::accounts::AddToDepositSnapshot {
            vault_authority,
            vault,
            signer: wallet,
            vault_program: settings.vault_program_id,
            snapshot,
        },
        rbac::client::args::AddToDepositSnapshot { expires_at },
    );
    ix.accounts.extend(writable_remaining_accounts(&proposals));
    prepare_proxy_transaction(
        settings,
        rpc,
        "Add proposals to deposit snapshot",
        expires_at,
        vec![ix],
    )
}

pub(super) fn prepare_seal_deposit_snapshot(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    snapshot: Pubkey,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    prepare_proxy_transaction(
        settings,
        rpc,
        "Seal deposit settlement snapshot",
        expires_at,
        vec![build_ix(
            settings.rbac_program_id,
            rbac::client::accounts::SealDepositSnapshot {
                vault_authority,
                vault,
                signer: wallet,
                vault_program: settings.vault_program_id,
                snapshot,
            },
            rbac::client::args::SealDepositSnapshot { expires_at },
        )],
    )
}

pub(super) fn prepare_set_deposit_snapshot_totals(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    snapshot: Pubkey,
    total_vtokens_to_mint: u64,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let vault_state = read_vault(rpc, vault)?;
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    let mut ix = build_ix(
        settings.rbac_program_id,
        rbac::client::accounts::SetDepositSnapshotTotals {
            vault_authority,
            vault,
            signer: wallet,
            vault_program: settings.vault_program_id,
            snapshot,
        },
        rbac::client::args::SetDepositSnapshotTotals {
            total_vtokens_to_mint,
            expires_at,
        },
    );
    ix.accounts
        .extend(vault_state.oracle_accounts(settings.oracle_wrapper_program_id));
    prepare_proxy_transaction(
        settings,
        rpc,
        "Price deposit settlement snapshot",
        expires_at,
        vec![ix],
    )
}

pub(super) fn prepare_finalize_deposit_snapshot(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    snapshot: Pubkey,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    prepare_reclaiming_proxy_transaction(
        settings,
        rpc,
        "Finalize deposit settlement snapshot",
        expires_at,
        vec![build_ix(
            settings.rbac_program_id,
            rbac::client::accounts::FinalizeDepositSnapshot {
                vault_authority,
                vault,
                signer: wallet,
                vault_program: settings.vault_program_id,
                snapshot,
            },
            rbac::client::args::FinalizeDepositSnapshot { expires_at },
        )],
    )
}

pub(super) fn prepare_discard_deposit_snapshot(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    snapshot: Pubkey,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    prepare_reclaiming_proxy_transaction(
        settings,
        rpc,
        "Discard deposit settlement snapshot",
        expires_at,
        vec![build_ix(
            settings.rbac_program_id,
            rbac::client::accounts::DiscardDepositSnapshot {
                vault_authority,
                vault,
                signer: wallet,
                vault_program: settings.vault_program_id,
                snapshot,
            },
            rbac::client::args::DiscardDepositSnapshot { expires_at },
        )],
    )
}

pub(super) fn prepare_seal_redemption_snapshot(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    snapshot: Pubkey,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    prepare_proxy_transaction(
        settings,
        rpc,
        "Seal redemption settlement snapshot",
        expires_at,
        vec![build_ix(
            settings.rbac_program_id,
            rbac::client::accounts::SealSnapshot {
                vault_authority,
                vault,
                signer: wallet,
                vault_program: settings.vault_program_id,
                snapshot,
            },
            rbac::client::args::SealSnapshot { expires_at },
        )],
    )
}

pub(super) fn prepare_add_to_redemption_snapshot(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    snapshot: Pubkey,
    proposals: Vec<Pubkey>,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    let mut ix = build_ix(
        settings.rbac_program_id,
        rbac::client::accounts::AddToRedemptionSnapshot {
            vault_authority,
            vault,
            signer: wallet,
            vault_program: settings.vault_program_id,
            snapshot,
        },
        rbac::client::args::AddToRedemptionSnapshot { expires_at },
    );
    ix.accounts.extend(writable_remaining_accounts(&proposals));
    prepare_proxy_transaction(
        settings,
        rpc,
        "Add proposals to redemption snapshot",
        expires_at,
        vec![ix],
    )
}

pub(super) fn prepare_set_redemption_snapshot_totals(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    snapshot: Pubkey,
    total_gross_stablecoin: u64,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let vault_state = read_vault(rpc, vault)?;
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    let mut ix = build_ix(
        settings.rbac_program_id,
        rbac::client::accounts::SetRedemptionSnapshotTotals {
            vault_authority,
            vault,
            signer: wallet,
            vault_program: settings.vault_program_id,
            snapshot,
        },
        rbac::client::args::SetRedemptionSnapshotTotals {
            total_gross_stablecoin,
            expires_at,
        },
    );
    ix.accounts
        .extend(vault_state.oracle_accounts(settings.oracle_wrapper_program_id));
    prepare_proxy_transaction(
        settings,
        rpc,
        "Price redemption settlement snapshot",
        expires_at,
        vec![ix],
    )
}

pub(super) fn prepare_finalize_redemption_snapshot(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    snapshot: Pubkey,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    prepare_reclaiming_proxy_transaction(
        settings,
        rpc,
        "Finalize redemption settlement snapshot",
        expires_at,
        vec![build_ix(
            settings.rbac_program_id,
            rbac::client::accounts::FinalizeRedemptionSnapshot {
                vault_authority,
                vault,
                signer: wallet,
                vault_program: settings.vault_program_id,
                snapshot,
            },
            rbac::client::args::FinalizeRedemptionSnapshot { expires_at },
        )],
    )
}

pub(super) fn prepare_discard_redemption_snapshot(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    snapshot: Pubkey,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    prepare_reclaiming_proxy_transaction(
        settings,
        rpc,
        "Discard redemption settlement snapshot",
        expires_at,
        vec![build_ix(
            settings.rbac_program_id,
            rbac::client::accounts::DiscardRedemptionSnapshot {
                vault_authority,
                vault,
                signer: wallet,
                vault_program: settings.vault_program_id,
                snapshot,
            },
            rbac::client::args::DiscardRedemptionSnapshot { expires_at },
        )],
    )
}

pub(super) fn prepare_settle_deposit_snapshot(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    vault_state: &Vault,
    wallet: Pubkey,
    accounts: SettleDepositSnapshotAccounts,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let expected_investor_vtoken = get_associated_token_address_with_program_id(
        &accounts.investor,
        &vault_state.vtoken_mint,
        &spl_token::ID,
    );
    let mut instructions = Vec::new();
    if accounts.investor_vtoken == expected_investor_vtoken {
        instructions.push(create_associated_token_account_idempotent(
            &settings.payer,
            &accounts.investor,
            &vault_state.vtoken_mint,
            &spl_token::ID,
        ));
    }
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    instructions.push(build_ix(
        settings.rbac_program_id,
        rbac::client::accounts::SettleFromDepositSnapshot {
            vault_authority,
            vault,
            signer: wallet,
            vault_program: settings.vault_program_id,
            snapshot: accounts.snapshot,
            proposal: accounts.proposal,
            investor: accounts.investor,
            investor_vtoken: accounts.investor_vtoken,
            stablecoin_vault: vault_state.stablecoin_vault,
            stablecoin_mint: vault_state.stablecoin_mint,
            vtoken_mint: vault_state.vtoken_mint,
            fee_recipient: vault_state.fee_recipient,
            fee_escrow: fee_escrow_pda(settings, vault),
            token_program: spl_token::ID,
        },
        rbac::client::args::SettleFromDepositSnapshot { expires_at },
    ));
    prepare_proxy_transaction(
        settings,
        rpc,
        "Settle subscription from deposit snapshot",
        expires_at,
        instructions,
    )
}

pub(super) fn prepare_settle_redemption_snapshot(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    vault_state: &Vault,
    wallet: Pubkey,
    accounts: SettleRedemptionSnapshotAccounts,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let expected_investor_usdc = get_associated_token_address_with_program_id(
        &accounts.investor,
        &vault_state.stablecoin_mint,
        &spl_token::ID,
    );
    let mut instructions = Vec::new();
    if accounts.investor_stablecoin == expected_investor_usdc {
        instructions.push(create_associated_token_account_idempotent(
            &settings.payer,
            &accounts.investor,
            &vault_state.stablecoin_mint,
            &spl_token::ID,
        ));
    }
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    instructions.push(build_ix(
        settings.rbac_program_id,
        rbac::client::accounts::SettleFromSnapshot {
            vault_authority,
            vault,
            signer: wallet,
            vault_program: settings.vault_program_id,
            snapshot: accounts.snapshot,
            proposal: accounts.proposal,
            investor: accounts.investor,
            investor_stablecoin: accounts.investor_stablecoin,
            stablecoin_vault: vault_state.stablecoin_vault,
            stablecoin_mint: vault_state.stablecoin_mint,
            vtoken_vault: vault_state.vtoken_vault,
            vtoken_mint: vault_state.vtoken_mint,
            fee_recipient: vault_state.fee_recipient,
            token_program: spl_token::ID,
        },
        rbac::client::args::SettleFromSnapshot { expires_at },
    ));
    prepare_reclaiming_proxy_transaction(
        settings,
        rpc,
        "Settle redemption from redemption snapshot",
        expires_at,
        instructions,
    )
}
