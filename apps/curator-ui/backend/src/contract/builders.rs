use super::accounts::{
    fee_escrow_pda, read_vault, read_whitelist_entry_exists, vault_authority_pda,
    whitelist_entry_pda, CancelRedemptionProposalAccounts, OffsetDepositRedemptionAccounts,
    RejectInvestmentAccounts, SettleInvestmentAccounts, SettleRedemptionAccounts,
};
use super::error::ContractError;
use super::transaction::{
    build_ix, prepare_proxy_transaction, prepare_reclaiming_proxy_transaction, proxy_expires_at,
};
use super::types::{
    OracleAssetType, OracleWrapperUpdateRequest, PauseResumeRequest, PreparedCuratorTransaction,
    UpdateVaultConfigRequest,
};
use crate::config::CuratorContractSettings;
use anchor_lang::{
    prelude::Pubkey,
    solana_program::{
        instruction::{AccountMeta, Instruction},
        system_program,
    },
    InstructionData,
};
use program_clients::{rbac, vault::accounts::Vault};
use rbac::client::{accounts, args};
use rbac::types;
use solana_rpc_client::rpc_client::RpcClient;
use spl_associated_token_account::{
    get_associated_token_address_with_program_id,
    instruction::create_associated_token_account_idempotent,
};
use types::OracleWrapperUpdate;

pub(super) fn prepare_pause(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    request: PauseResumeRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    prepare_proxy_transaction(
        settings,
        rpc,
        "Pause deposits/redemptions",
        expires_at,
        vec![build_ix(
            settings.rbac_program_id,
            accounts::Pause {
                vault_authority,
                vault,
                signer: wallet,
                vault_program: settings.vault_program_id,
            },
            args::Pause {
                params: types::PauseParams {
                    deposits: request.deposits,
                    redemptions: request.redemptions,
                },
                expires_at,
            },
        )],
    )
}

pub(super) fn prepare_resume(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    request: PauseResumeRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    prepare_proxy_transaction(
        settings,
        rpc,
        "Resume deposits/redemptions",
        expires_at,
        vec![build_ix(
            settings.rbac_program_id,
            accounts::Resume {
                vault_authority,
                vault,
                signer: wallet,
                vault_program: settings.vault_program_id,
            },
            args::Resume {
                params: types::ResumeParams {
                    deposits: request.deposits,
                    redemptions: request.redemptions,
                },
                expires_at,
            },
        )],
    )
}

pub(super) fn prepare_update_vault_config(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    request: UpdateVaultConfigRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let fee_recipient = request.fee_recipient.as_deref().copied();
    let offramp_destination = request.offramp_destination.as_deref().copied();
    let params = types::UpdateVaultConfigParams {
        compliance_authority: request.compliance_authority.as_deref().copied(),
        min_investment: request.min_investment.as_deref().copied(),
        entry_fee_bps: request.entry_fee_bps,
        exit_fee_bps: request.exit_fee_bps,
        price_tolerance_bps: request.price_tolerance_bps,
        oracle_wrapper: request.oracle_wrapper.as_ref().map(oracle_wrapper_update),
    };
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    let ix = build_update_vault_config_ix(
        settings.rbac_program_id,
        settings.vault_program_id,
        vault_authority,
        vault,
        wallet,
        fee_recipient,
        offramp_destination,
        params,
        expires_at,
    );
    prepare_proxy_transaction(settings, rpc, "Update vault config", expires_at, vec![ix])
}

fn oracle_wrapper_update(update: &OracleWrapperUpdateRequest) -> OracleWrapperUpdate {
    OracleWrapperUpdate {
        oracle_wrapper_config: *update.oracle_wrapper_config,
        price_feed: *update.price_feed,
        asset_type: match update.asset_type {
            OracleAssetType::VToken => types::AssetType::VToken,
            OracleAssetType::Stablecoin => types::AssetType::StableCoin,
        },
    }
}

#[allow(clippy::too_many_arguments)]
fn build_update_vault_config_ix(
    rbac_program_id: Pubkey,
    vault_program_id: Pubkey,
    vault_authority: Pubkey,
    vault: Pubkey,
    signer: Pubkey,
    fee_recipient: Option<Pubkey>,
    offramp_destination: Option<Pubkey>,
    params: types::UpdateVaultConfigParams,
    expires_at: i64,
) -> Instruction {
    let oracle_wrapper_config = params
        .oracle_wrapper
        .as_ref()
        .map(|update| update.oracle_wrapper_config);
    // The generated client represents an omitted optional account with the
    // program id compiled into the client crate. Curator deployments can pin a
    // different RBAC program id at runtime, and Anchor expects that runtime id
    // as the `None` sentinel when it deserializes the accounts.
    let mut ix = build_ix(
        rbac_program_id,
        accounts::UpdateVaultConfig {
            vault_authority,
            vault,
            signer,
            vault_program: vault_program_id,
            fee_recipient,
            offramp_destination,
            oracle_wrapper_config,
        },
        args::UpdateVaultConfig { params, expires_at },
    );

    // fee_recipient / offramp_destination are supplied to the vault through the
    // optional accounts below, not the instruction args. An omitted account uses
    // the runtime RBAC program id as Anchor's `None` sentinel (the generated
    // client bakes in its own compiled-in id, which curator deployments override
    // at runtime).
    ix.accounts[4] = AccountMeta::new_readonly(fee_recipient.unwrap_or(rbac_program_id), false);
    ix.accounts[5] =
        AccountMeta::new_readonly(offramp_destination.unwrap_or(rbac_program_id), false);
    ix.accounts[6] =
        AccountMeta::new_readonly(oracle_wrapper_config.unwrap_or(rbac_program_id), false);
    ix
}

pub(super) fn prepare_add_to_vtoken_whitelist(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    owner: Pubkey,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let vtoken_mint = read_vault(rpc, vault)?.vtoken_mint;
    let whitelist_entry = whitelist_entry_pda(settings, vtoken_mint, owner);

    // Only a real entry is already whitelisted. An address someone pre-funded
    // holds a system-owned account and no entry, and `init` below takes it over,
    // which is how an owner blocked that way is repaired.
    if read_whitelist_entry_exists(rpc, settings, whitelist_entry)? {
        return Err(ContractError::invalid(
            "ownerAddress is already whitelisted for this vault",
        ));
    }

    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    prepare_proxy_transaction(
        settings,
        rpc,
        "Add wallet to vToken whitelist",
        expires_at,
        vec![build_ix(
            settings.rbac_program_id,
            accounts::AddToVtokenWhitelist {
                vault_authority,
                vault,
                signer: wallet,
                vault_program: settings.vault_program_id,
                payer: settings.payer,
                vtoken_mint,
                whitelist_entry,
                system_program: system_program::ID,
            },
            args::AddToVtokenWhitelist { owner, expires_at },
        )],
    )
}

pub(super) fn prepare_engage_emergency_stop(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    prepare_proxy_transaction(
        settings,
        rpc,
        "Engage emergency stop",
        expires_at,
        vec![build_ix(
            settings.rbac_program_id,
            accounts::EngageEmergencyStop {
                vault_authority,
                vault,
                signer: wallet,
                vault_program: settings.vault_program_id,
            },
            args::EngageEmergencyStop { expires_at },
        )],
    )
}

pub(super) fn prepare_lift_emergency_stop(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    prepare_proxy_transaction(
        settings,
        rpc,
        "Lift emergency stop",
        expires_at,
        vec![build_ix(
            settings.rbac_program_id,
            accounts::LiftEmergencyStop {
                vault_authority,
                vault,
                signer: wallet,
                vault_program: settings.vault_program_id,
            },
            args::LiftEmergencyStop { expires_at },
        )],
    )
}

pub(super) fn prepare_transfer_to_tokenizer(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    proposal: Pubkey,
) -> Result<PreparedCuratorTransaction, ContractError> {
    prepare_transfer_to_tokenizer_batch(settings, rpc, wallet, vec![proposal])
}

pub(super) fn prepare_transfer_to_tokenizer_batch(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    proposals: Vec<Pubkey>,
) -> Result<PreparedCuratorTransaction, ContractError> {
    if proposals.is_empty() {
        return Err(ContractError::invalid(
            "at least one proposal is required for a batched off-ramp",
        ));
    }
    if proposals.len() > 8 {
        return Err(ContractError::invalid(
            "select 8 or fewer proposals for one Solana off-ramp transaction",
        ));
    }

    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let vault_state = read_vault(rpc, vault)?;
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    let instructions = proposals
        .into_iter()
        .map(|proposal| {
            build_ix(
                settings.rbac_program_id,
                accounts::TransferToTokenizer {
                    vault_authority,
                    vault,
                    signer: wallet,
                    vault_program: settings.vault_program_id,
                    proposal,
                    stablecoin_vault: vault_state.stablecoin_vault,
                    destination: vault_state.offramp_destination,
                    stablecoin_mint: vault_state.stablecoin_mint,
                    token_program: spl_token::ID,
                },
                args::TransferToTokenizer { expires_at },
            )
        })
        .collect();

    prepare_proxy_transaction(
        settings,
        rpc,
        "Offboard selected proposals to the pinned destination",
        expires_at,
        instructions,
    )
}

pub(super) fn prepare_reject_investment(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    accounts: RejectInvestmentAccounts,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let vault_state = read_vault(rpc, vault)?;
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    prepare_proxy_transaction(
        settings,
        rpc,
        "Reject subscription proposal",
        expires_at,
        vec![build_ix(
            settings.rbac_program_id,
            accounts::RejectInvestment {
                vault_authority,
                vault,
                signer: wallet,
                vault_program: settings.vault_program_id,
                proposal: accounts.proposal,
                investor: accounts.investor,
                investor_stablecoin: accounts.investor_stablecoin,
                stablecoin_vault: vault_state.stablecoin_vault,
                fee_escrow: fee_escrow_pda(settings, vault),
                stablecoin_mint: vault_state.stablecoin_mint,
                token_program: spl_token::ID,
            },
            args::RejectInvestment { expires_at },
        )],
    )
}

pub(super) fn prepare_settle_investment(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    vault_state: &Vault,
    wallet: Pubkey,
    accounts: SettleInvestmentAccounts,
    investor_vtokens: u64,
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
    let mut settle_ix = settle_investment_ix(
        settings,
        vault_authority,
        vault,
        wallet,
        vault_state,
        &accounts,
        investor_vtokens,
        expires_at,
    );
    settle_ix
        .accounts
        .extend(vault_state.oracle_accounts(settings.oracle_wrapper_program_id));
    instructions.push(settle_ix);
    prepare_proxy_transaction(
        settings,
        rpc,
        "Settle subscription proposal",
        expires_at,
        instructions,
    )
}

pub(super) fn prepare_settle_redemption(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    vault_state: &Vault,
    wallet: Pubkey,
    accounts: SettleRedemptionAccounts,
    gross_stablecoin: u64,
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
    let mut settle_ix = settle_redemption_ix(
        settings,
        vault_authority,
        vault,
        wallet,
        vault_state,
        &accounts,
        gross_stablecoin,
        expires_at,
    );
    settle_ix
        .accounts
        .extend(vault_state.oracle_accounts(settings.oracle_wrapper_program_id));
    instructions.push(settle_ix);
    prepare_reclaiming_proxy_transaction(
        settings,
        rpc,
        "Settle redemption proposal",
        expires_at,
        instructions,
    )
}

/// Anchor resolves an optional account to `None` only when its key equals the
/// id of the program being invoked — here the RBAC proxy, pinned per deployment
/// at runtime. Anything else (the vault program id, or the `rbac::ID` the
/// generated client compiles in) is read as `Some`, so the member snapshot's
/// `#[account(mut)]` is evaluated against a program account and fails with
/// `ConstraintMut`. A supplied snapshot must be writable: settlement bumps its
/// `resolved_count`.
fn optional_snapshot_meta(snapshot: Option<Pubkey>, rbac_program_id: Pubkey) -> AccountMeta {
    match snapshot {
        Some(snapshot) => AccountMeta::new(snapshot, false),
        None => AccountMeta::new_readonly(rbac_program_id, false),
    }
}

#[allow(clippy::too_many_arguments)]
fn settle_investment_ix(
    settings: &CuratorContractSettings,
    vault_authority: Pubkey,
    vault: Pubkey,
    wallet: Pubkey,
    vault_state: &Vault,
    accounts: &SettleInvestmentAccounts,
    investor_vtokens: u64,
    expires_at: i64,
) -> Instruction {
    let mut metas = vec![
        AccountMeta::new_readonly(vault_authority, false),
        AccountMeta::new(vault, false),
        AccountMeta::new_readonly(wallet, true),
        AccountMeta::new_readonly(settings.vault_program_id, false),
        AccountMeta::new(accounts.proposal, false),
        AccountMeta::new_readonly(accounts.investor, false),
        AccountMeta::new(accounts.investor_vtoken, false),
        AccountMeta::new(vault_state.stablecoin_vault, false),
        AccountMeta::new_readonly(vault_state.stablecoin_mint, false),
        AccountMeta::new(vault_state.vtoken_mint, false),
        AccountMeta::new(vault_state.fee_recipient, false),
        AccountMeta::new(fee_escrow_pda(settings, vault), false),
        AccountMeta::new_readonly(spl_token::ID, false),
    ];
    // `deposit_snapshot` is `#[account(mut)]` on both the proxy and the vault —
    // settlement bumps its `resolved_count`.
    metas.push(optional_snapshot_meta(
        accounts.deposit_snapshot,
        settings.rbac_program_id,
    ));

    Instruction {
        program_id: settings.rbac_program_id,
        accounts: metas,
        data: args::SettleInvestment {
            investor_vtokens,
            expires_at,
        }
        .data(),
    }
}

#[allow(clippy::too_many_arguments)]
fn settle_redemption_ix(
    settings: &CuratorContractSettings,
    vault_authority: Pubkey,
    vault: Pubkey,
    wallet: Pubkey,
    vault_state: &Vault,
    accounts: &SettleRedemptionAccounts,
    gross_stablecoin: u64,
    expires_at: i64,
) -> Instruction {
    let mut metas = vec![
        AccountMeta::new(vault_authority, false),
        AccountMeta::new(vault, false),
        AccountMeta::new_readonly(wallet, true),
        AccountMeta::new_readonly(settings.vault_program_id, false),
        AccountMeta::new(accounts.proposal, false),
        AccountMeta::new_readonly(accounts.investor, false),
        AccountMeta::new(accounts.investor_stablecoin, false),
        AccountMeta::new(vault_state.stablecoin_vault, false),
        AccountMeta::new_readonly(vault_state.stablecoin_mint, false),
        AccountMeta::new(vault_state.vtoken_vault, false),
        AccountMeta::new(vault_state.vtoken_mint, false),
        AccountMeta::new(vault_state.fee_recipient, false),
        AccountMeta::new_readonly(spl_token::ID, false),
    ];
    // Mutable for the same reason as `deposit_snapshot` above.
    metas.push(optional_snapshot_meta(
        accounts.redemption_snapshot,
        settings.rbac_program_id,
    ));

    Instruction {
        program_id: settings.rbac_program_id,
        accounts: metas,
        data: args::SettleRedemption {
            gross_stablecoin,
            expires_at,
        }
        .data(),
    }
}

pub(super) fn prepare_cancel_redemption_proposal(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    accounts: CancelRedemptionProposalAccounts,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let vault_state = read_vault(rpc, vault)?;
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    prepare_reclaiming_proxy_transaction(
        settings,
        rpc,
        "Cancel redemption proposal",
        expires_at,
        vec![build_ix(
            settings.rbac_program_id,
            accounts::CancelRedemptionProposal {
                vault_authority,
                vault,
                signer: wallet,
                vault_program: settings.vault_program_id,
                proposal: accounts.proposal,
                investor: accounts.investor,
                investor_vtoken: accounts.investor_vtoken,
                vtoken_vault: vault_state.vtoken_vault,
                vtoken_mint: vault_state.vtoken_mint,
                token_program: spl_token::ID,
            },
            args::CancelRedemptionProposal { expires_at },
        )],
    )
}

pub(super) fn prepare_offset_deposit_redemption(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    accounts: OffsetDepositRedemptionAccounts,
    stablecoin_amount: u64,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let vault_state = read_vault(rpc, vault)?;
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    let ix = offset_deposit_redemption_ix(
        settings,
        vault_authority,
        vault,
        wallet,
        &vault_state,
        &accounts,
        stablecoin_amount,
        expires_at,
    );
    prepare_proxy_transaction(
        settings,
        rpc,
        "Match subscription and redemption proposals",
        expires_at,
        vec![ix],
    )
}

#[allow(clippy::too_many_arguments)]
fn offset_deposit_redemption_ix(
    settings: &CuratorContractSettings,
    vault_authority: Pubkey,
    vault: Pubkey,
    wallet: Pubkey,
    vault_state: &Vault,
    accounts: &OffsetDepositRedemptionAccounts,
    stablecoin_amount: u64,
    expires_at: i64,
) -> Instruction {
    let mut ix = build_ix(
        settings.rbac_program_id,
        accounts::OffsetDepositRedemption {
            vault_authority,
            vault,
            signer: wallet,
            vault_program: settings.vault_program_id,
            deposit_proposal: accounts.deposit_proposal,
            redemption_proposal: accounts.redemption_proposal,
            depositor: accounts.depositor,
            redeemer: accounts.redeemer,
            depositor_vtoken: accounts.depositor_vtoken,
            redeemer_stablecoin: accounts.redeemer_stablecoin,
            fee_recipient: vault_state.fee_recipient,
            stablecoin_vault: vault_state.stablecoin_vault,
            fee_escrow: fee_escrow_pda(settings, vault),
            vtoken_vault: vault_state.vtoken_vault,
            stablecoin_mint: vault_state.stablecoin_mint,
            vtoken_mint: vault_state.vtoken_mint,
            token_program: spl_token::ID,
            deposit_snapshot: accounts.deposit_snapshot,
            redemption_snapshot: accounts.redemption_snapshot,
        },
        args::OffsetDepositRedemption {
            stablecoin_amount,
            expires_at,
        },
    );

    // The generated client emits its compiled-in `rbac::ID` for an omitted
    // optional account, so both trailing snapshots are rewritten to the RBAC
    // program id this deployment actually invokes.
    let last = ix.accounts.len() - 1;
    ix.accounts[last - 1] =
        optional_snapshot_meta(accounts.deposit_snapshot, settings.rbac_program_id);
    ix.accounts[last] =
        optional_snapshot_meta(accounts.redemption_snapshot, settings.rbac_program_id);
    ix
}

pub(super) fn prepare_remove_from_vtoken_whitelist(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    owner: Pubkey,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let vtoken_mint = read_vault(rpc, vault)?.vtoken_mint;
    let whitelist_entry = whitelist_entry_pda(settings, vtoken_mint, owner);
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    prepare_reclaiming_proxy_transaction(
        settings,
        rpc,
        "Remove vToken whitelist entry",
        expires_at,
        vec![build_ix(
            settings.rbac_program_id,
            accounts::RemoveFromVtokenWhitelist {
                vault_authority,
                vault,
                signer: wallet,
                vault_program: settings.vault_program_id,
                vtoken_mint,
                whitelist_entry,
            },
            args::RemoveFromVtokenWhitelist { owner, expires_at },
        )],
    )
}

pub(super) fn prepare_freeze_vtoken_account(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    target_vtoken: Pubkey,
) -> Result<PreparedCuratorTransaction, ContractError> {
    prepare_freeze_or_thaw_vtoken_account(settings, rpc, wallet, target_vtoken, true)
}

pub(super) fn prepare_thaw_vtoken_account(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    target_vtoken: Pubkey,
) -> Result<PreparedCuratorTransaction, ContractError> {
    prepare_freeze_or_thaw_vtoken_account(settings, rpc, wallet, target_vtoken, false)
}

fn prepare_freeze_or_thaw_vtoken_account(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    wallet: Pubkey,
    target_vtoken: Pubkey,
    freeze: bool,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault = settings.vault_address;
    let vault_authority = vault_authority_pda(settings, vault);
    let vtoken_mint = read_vault(rpc, vault)?.vtoken_mint;
    let label = if freeze {
        "Freeze vToken account"
    } else {
        "Thaw vToken account"
    };
    let expires_at = proxy_expires_at(rpc, settings.proxy_ttl_seconds())?;
    let ix = if freeze {
        build_ix(
            settings.rbac_program_id,
            accounts::FreezeVtokenAccount {
                vault_authority,
                vault,
                signer: wallet,
                vault_program: settings.vault_program_id,
                vtoken_mint,
                target_vtoken,
                token_program: spl_token::ID,
            },
            args::FreezeVtokenAccount { expires_at },
        )
    } else {
        build_ix(
            settings.rbac_program_id,
            accounts::ThawVtokenAccount {
                vault_authority,
                vault,
                signer: wallet,
                vault_program: settings.vault_program_id,
                vtoken_mint,
                target_vtoken,
                token_program: spl_token::ID,
            },
            args::ThawVtokenAccount { expires_at },
        )
    };
    prepare_proxy_transaction(settings, rpc, label, expires_at, vec![ix])
}

#[cfg(test)]
mod builder_tests {
    use super::super::transaction::{build_proxy_transaction, reclaim_rent_ix};
    use super::super::types::PreparedCuratorTransactionResponse;
    use super::*;
    use crate::config::{ttl_minutes_to_seconds, BLOCKHASH_BOUNDED_TTL_MINUTES};
    use crate::contract::fixtures::{nonce_context, squads_context};
    use crate::contract::{DurableNonceContext, SquadsContext};
    use anchor_lang::{AnchorDeserialize, Discriminator};
    use bytemuck::Zeroable;
    use rstest::rstest;
    use types::{AssetType, UpdateVaultConfigParams};

    #[test]
    fn prepared_response_reports_the_signed_proxy_expiry() {
        let settings = test_settings();
        let rpc = RpcClient::new_mock("succeeds");
        let prepared = prepare_pause(
            &settings,
            &rpc,
            Pubkey::new_unique(),
            PauseResumeRequest {
                wallet_address: Pubkey::new_unique().into(),
                deposits: true,
                redemptions: false,
            },
        )
        .unwrap();
        let expires_at = prepared.expires_at.expect("proxy expiry");
        let signed_ix = prepared
            .transaction
            .message
            .instructions
            .iter()
            .find(|ix| {
                ix.program_id(&prepared.transaction.message.account_keys)
                    == &settings.rbac_program_id
            })
            .expect("RBAC instruction");
        let mut data = &signed_ix.data[args::Pause::DISCRIMINATOR.len()..];
        types::PauseParams::deserialize(&mut data).unwrap();
        assert_eq!(i64::deserialize(&mut data).unwrap(), expires_at);

        let response = PreparedCuratorTransactionResponse::try_from(prepared).unwrap();
        assert_eq!(response.expires_at, Some(expires_at));
    }

    #[test]
    fn update_vault_config_uses_runtime_rbac_id_for_omitted_accounts() {
        let rbac_program_id = Pubkey::new_unique();
        assert_ne!(rbac_program_id, rbac::ID);

        let ix = build_update_vault_config_ix(
            rbac_program_id,
            Pubkey::new_unique(),
            Pubkey::new_unique(),
            Pubkey::new_unique(),
            Pubkey::new_unique(),
            None,
            None,
            UpdateVaultConfigParams {
                compliance_authority: None,
                min_investment: None,
                entry_fee_bps: Some(100),
                exit_fee_bps: None,
                price_tolerance_bps: None,
                oracle_wrapper: None,
            },
            ttl_minutes_to_seconds(BLOCKHASH_BOUNDED_TTL_MINUTES),
        );

        assert_eq!(ix.program_id, rbac_program_id);
        assert_eq!(
            ix.accounts[4],
            AccountMeta::new_readonly(rbac_program_id, false)
        );
        assert_eq!(
            ix.accounts[5],
            AccountMeta::new_readonly(rbac_program_id, false)
        );
        assert_eq!(
            ix.accounts[6],
            AccountMeta::new_readonly(rbac_program_id, false)
        );

        let mut data = &ix.data[args::UpdateVaultConfig::DISCRIMINATOR.len()..];
        let params = UpdateVaultConfigParams::deserialize(&mut data).expect("update config params");
        assert_eq!(params.compliance_authority, None);
        assert_eq!(params.min_investment, None);
        assert_eq!(params.entry_fee_bps, Some(100));
        assert_eq!(params.exit_fee_bps, None);
        assert_eq!(params.price_tolerance_bps, None);
        assert!(params.oracle_wrapper.is_none());

        // The signed anti-replay deadline follows the params, and nothing
        // trails it: fee_recipient / offramp_destination ride in the accounts
        // (asserted above), not the instruction args.
        let expires_at = i64::deserialize(&mut data).expect("expires_at");
        assert!(expires_at > 0);
        assert!(data.is_empty());
    }

    #[test]
    fn update_vault_config_forwards_the_oracle_pair_and_asset_in_one_instruction() {
        for asset in ["vtoken", "stablecoin"] {
            let wrapper = Pubkey::new_unique();
            let feed = Pubkey::new_unique();
            let request: UpdateVaultConfigRequest = serde_json::from_value(serde_json::json!({
                "walletAddress": Pubkey::new_unique().to_string(),
                "oracleWrapper": {
                    "oracleWrapperConfig": wrapper.to_string(),
                    "priceFeed": feed.to_string(),
                    "assetType": asset,
                },
            }))
            .expect("complete oracle update");
            assert!(request.has_patch());
            let rbac_program_id = Pubkey::new_unique();
            let expires_at = 1_800_000_000;
            let ix = build_update_vault_config_ix(
                rbac_program_id,
                Pubkey::new_unique(),
                Pubkey::new_unique(),
                Pubkey::new_unique(),
                Pubkey::new_unique(),
                None,
                None,
                UpdateVaultConfigParams {
                    compliance_authority: None,
                    min_investment: None,
                    entry_fee_bps: None,
                    exit_fee_bps: None,
                    price_tolerance_bps: None,
                    oracle_wrapper: Some(oracle_wrapper_update(
                        request.oracle_wrapper.as_ref().unwrap(),
                    )),
                },
                expires_at,
            );
            assert_eq!(ix.program_id, rbac_program_id);
            assert_eq!(ix.accounts.len(), 7);
            assert_eq!(
                ix.accounts[4],
                AccountMeta::new_readonly(rbac_program_id, false)
            );
            assert_eq!(
                ix.accounts[5],
                AccountMeta::new_readonly(rbac_program_id, false)
            );
            assert_eq!(ix.accounts[6], AccountMeta::new_readonly(wrapper, false));

            let mut data = &ix.data[args::UpdateVaultConfig::DISCRIMINATOR.len()..];
            let params = UpdateVaultConfigParams::deserialize(&mut data).unwrap();
            let oracle = params.oracle_wrapper.unwrap();
            assert_eq!(oracle.oracle_wrapper_config, wrapper);
            assert_eq!(oracle.price_feed, feed);
            match oracle.asset_type {
                AssetType::VToken => assert_eq!(asset, "vtoken"),
                AssetType::StableCoin => assert_eq!(asset, "stablecoin"),
            }
            assert_eq!(i64::deserialize(&mut data).unwrap(), expires_at);
            assert!(data.is_empty());
        }
    }

    #[test]
    fn update_vault_config_rejects_incomplete_or_unknown_oracle_updates() {
        let complete = serde_json::json!({
            "oracleWrapperConfig": Pubkey::new_unique().to_string(),
            "priceFeed": Pubkey::new_unique().to_string(),
            "assetType": "vtoken",
        });
        for missing in ["oracleWrapperConfig", "priceFeed", "assetType"] {
            let mut incomplete = complete.clone();
            incomplete.as_object_mut().unwrap().remove(missing);
            assert!(
                serde_json::from_value::<UpdateVaultConfigRequest>(serde_json::json!({
                    "walletAddress": Pubkey::new_unique().to_string(),
                    "oracleWrapper": incomplete,
                }))
                .is_err(),
                "accepted missing {missing}"
            );
        }
        let mut unknown = complete;
        unknown["assetType"] = serde_json::json!("unknown");
        assert!(serde_json::from_value::<OracleWrapperUpdateRequest>(unknown).is_err());
    }

    /// Any positive value: these tests assert account metas, not expiry.
    const NEVER_EXPIRES_TEST: i64 = i64::MAX;

    fn test_settings() -> CuratorContractSettings {
        CuratorContractSettings {
            internal_rpc_url: String::new().into(),
            public_rpc_url: String::new(),
            vault_program_id: Pubkey::new_unique(),
            rbac_program_id: Pubkey::new_unique(),
            oracle_wrapper_program_id: Pubkey::new_unique(),
            vault_address: Pubkey::new_unique(),
            vault_id: 1,
            payer: Pubkey::new_unique(),
            signer_ttl_minutes: None,
            durable_nonce: None,
            squads: None,
            custody_wallet: None,
            vault_authority_for_tests: None,
            durable_nonce_for_tests: None,
        }
    }

    fn test_vault_state() -> Vault {
        Vault {
            stablecoin_mint: Pubkey::new_unique(),
            vtoken_mint: Pubkey::new_unique(),
            stablecoin_vault: Pubkey::new_unique(),
            vtoken_vault: Pubkey::new_unique(),
            fee_recipient: Pubkey::new_unique(),
            ..Zeroable::zeroed()
        }
    }

    #[rstest]
    fn largest_config_change_fits_a_squads_proposal_with_a_nonce(
        squads_context: SquadsContext,
        nonce_context: DurableNonceContext,
    ) {
        let mut settings = test_settings();
        settings.squads = Some(squads_context);
        settings.durable_nonce = Some(nonce_context);
        let update = build_update_vault_config_ix(
            settings.rbac_program_id,
            settings.vault_program_id,
            Pubkey::new_unique(),
            settings.vault_address,
            squads_context.vault(),
            Some(Pubkey::new_unique()),
            Some(Pubkey::new_unique()),
            UpdateVaultConfigParams {
                compliance_authority: Some(Pubkey::new_unique()),
                min_investment: Some(u64::MAX),
                entry_fee_bps: Some(u16::MAX),
                exit_fee_bps: Some(u16::MAX),
                price_tolerance_bps: Some(u16::MAX),
                oracle_wrapper: Some(OracleWrapperUpdate {
                    oracle_wrapper_config: Pubkey::new_unique(),
                    price_feed: Pubkey::new_unique(),
                    asset_type: AssetType::VToken,
                }),
            },
            NEVER_EXPIRES_TEST,
        );

        let rpc = RpcClient::new_mock("succeeds");
        let proposal = build_proxy_transaction(&settings, &rpc, vec![update])
            .expect("every field of update_vault_config set fits");
        assert_eq!(
            proposal.transaction.message.recent_blockhash,
            settings.durable_nonce.unwrap().nonce,
        );
    }

    #[rstest]
    fn a_settlement_does_not_fit_a_squads_proposal_with_a_nonce(
        squads_context: SquadsContext,
        nonce_context: DurableNonceContext,
    ) {
        let mut settings = test_settings();
        settings.squads = Some(squads_context);
        let vault_state = test_vault_state();
        let vault_authority = Pubkey::new_unique();
        let mut settle = settle_redemption_ix(
            &settings,
            vault_authority,
            settings.vault_address,
            squads_context.vault(),
            &vault_state,
            &SettleRedemptionAccounts {
                proposal: Pubkey::new_unique(),
                investor: Pubkey::new_unique(),
                investor_stablecoin: Pubkey::new_unique(),
                redemption_snapshot: Some(Pubkey::new_unique()),
            },
            1_000_000,
            NEVER_EXPIRES_TEST,
        );
        settle
            .accounts
            .extend((0..5).map(|_| AccountMeta::new_readonly(Pubkey::new_unique(), false)));
        let instructions = vec![
            settle,
            reclaim_rent_ix(&settings, vault_authority, settings.payer),
        ];
        let rpc = RpcClient::new_mock("succeeds");

        build_proxy_transaction(&settings, &rpc, instructions.clone())
            .expect("fits without a nonce");
        settings.durable_nonce = Some(nonce_context);
        let Err(error) = build_proxy_transaction(&settings, &rpc, instructions) else {
            panic!("too large with a nonce");
        };
        assert!(
            error
                .to_string()
                .contains("cannot be routed through a multisig"),
            "{error}"
        );
    }

    #[rstest]
    fn largest_closing_path_fits_a_transaction(nonce_context: DurableNonceContext) {
        let mut settings = test_settings();
        settings.durable_nonce = Some(nonce_context);
        // Distinct addresses throughout, so nothing dedupes.
        let vault_state = test_vault_state();
        let investor = Pubkey::new_unique();
        let mut settle = settle_redemption_ix(
            &settings,
            Pubkey::new_unique(),
            settings.vault_address,
            Pubkey::new_unique(),
            &vault_state,
            &SettleRedemptionAccounts {
                proposal: Pubkey::new_unique(),
                investor,
                investor_stablecoin: Pubkey::new_unique(),
                redemption_snapshot: Some(Pubkey::new_unique()),
            },
            1_000_000,
            NEVER_EXPIRES_TEST,
        );
        settle
            .accounts
            .extend((0..5).map(|_| AccountMeta::new_readonly(Pubkey::new_unique(), false)));

        let rpc = RpcClient::new_mock("succeeds");
        let transaction = build_proxy_transaction(
            &settings,
            &rpc,
            vec![
                create_associated_token_account_idempotent(
                    &settings.payer,
                    &investor,
                    &vault_state.stablecoin_mint,
                    &spl_token::ID,
                ),
                settle,
                reclaim_rent_ix(&settings, Pubkey::new_unique(), settings.payer),
            ],
        )
        .expect("prepare the nonce transaction with a priority fee");

        let size = bincode::serialize(&transaction.transaction)
            .expect("serialize")
            .len();
        // SIMD-0296 raises the limit to 4096 bytes, but only for v1 transactions.
        assert!(
            size <= 1232,
            "a custodied settle_redemption with the rent sweep serializes to {size} bytes, \
             over the 1232 a legacy transaction may carry"
        );
        let prerequisite = transaction
            .prerequisite
            .expect("ATA creation is split out to fit the fee");
        assert!(bincode::serialized_size(&prerequisite).unwrap() <= 1232);
        let ata = &prerequisite.message.instructions[0];
        assert_eq!(
            prerequisite.message.program_id(0),
            Some(&spl_associated_token_account::ID)
        );
        assert_eq!(ata.data, [1], "the prerequisite is idempotent ATA creation");
        assert_eq!(prerequisite.message.instructions.last().unwrap().data[0], 3);
        assert_eq!(
            transaction
                .transaction
                .message
                .instructions
                .last()
                .unwrap()
                .data[0],
            3
        );
        assert_eq!(
            transaction.transaction.message.recent_blockhash,
            settings.durable_nonce.unwrap().nonce,
        );
    }

    /// Both the RBAC proxy and the vault declare the member snapshot
    /// `#[account(mut)]` — settlement bumps its `resolved_count`. Passing it
    /// read-only fails simulation with `ConstraintMut` (0x7d0), and only for
    /// batched proposals, since the `None` placeholder skips the constraint.
    #[test]
    fn settlement_marks_a_supplied_member_snapshot_writable() {
        let settings = test_settings();
        let vault_state = test_vault_state();
        let snapshot = Pubkey::new_unique();

        let ix = settle_investment_ix(
            &settings,
            Pubkey::new_unique(),
            Pubkey::new_unique(),
            Pubkey::new_unique(),
            &vault_state,
            &SettleInvestmentAccounts {
                proposal: Pubkey::new_unique(),
                investor: Pubkey::new_unique(),
                investor_vtoken: Pubkey::new_unique(),
                deposit_snapshot: Some(snapshot),
            },
            1,
            NEVER_EXPIRES_TEST,
        );
        assert_eq!(
            *ix.accounts.last().unwrap(),
            AccountMeta::new(snapshot, false)
        );

        let ix = settle_redemption_ix(
            &settings,
            Pubkey::new_unique(),
            Pubkey::new_unique(),
            Pubkey::new_unique(),
            &vault_state,
            &SettleRedemptionAccounts {
                proposal: Pubkey::new_unique(),
                investor: Pubkey::new_unique(),
                investor_stablecoin: Pubkey::new_unique(),
                redemption_snapshot: Some(snapshot),
            },
            1,
            NEVER_EXPIRES_TEST,
        );
        assert_eq!(
            *ix.accounts.last().unwrap(),
            AccountMeta::new(snapshot, false)
        );
    }

    /// `offset_deposit_redemption` goes through the generated client, which
    /// emits its compiled-in `rbac::ID` for an omitted optional account. Both
    /// trailing snapshots are rewritten to the runtime RBAC id; the account
    /// count is asserted so the positional rewrite can't drift silently.
    #[test]
    fn offset_rewrites_both_trailing_snapshots_to_the_runtime_rbac_id() {
        let settings = test_settings();
        let vault_state = test_vault_state();
        let deposit_snapshot = Pubkey::new_unique();
        let redemption_snapshot = Pubkey::new_unique();

        let ix = offset_deposit_redemption_ix(
            &settings,
            Pubkey::new_unique(),
            settings.vault_address,
            Pubkey::new_unique(),
            &vault_state,
            &OffsetDepositRedemptionAccounts {
                deposit_proposal: Pubkey::new_unique(),
                redemption_proposal: Pubkey::new_unique(),
                depositor: Pubkey::new_unique(),
                redeemer: Pubkey::new_unique(),
                depositor_vtoken: Pubkey::new_unique(),
                redeemer_stablecoin: Pubkey::new_unique(),
                deposit_snapshot: Some(deposit_snapshot),
                redemption_snapshot: Some(redemption_snapshot),
            },
            1,
            NEVER_EXPIRES_TEST,
        );

        // vault_authority, vault, signer, vault_program + 15 vault-side accounts.
        assert_eq!(ix.accounts.len(), 19);
        assert_eq!(
            ix.accounts[17],
            AccountMeta::new(deposit_snapshot, false),
            "supplied deposit_snapshot must be writable"
        );
        assert_eq!(
            ix.accounts[18],
            AccountMeta::new(redemption_snapshot, false),
            "supplied redemption_snapshot must be writable"
        );
        assert_ne!(settings.rbac_program_id, settings.vault_program_id);
    }

    /// Anchor reads an omitted optional account as `None` only when its key is
    /// the invoked program's id — the RBAC proxy, not the vault program and not
    /// the `rbac::ID` compiled into the generated client. Getting this wrong
    /// fails simulation with `ConstraintMut` on every non-batched settlement.
    #[test]
    fn settlement_leaves_an_omitted_member_snapshot_readonly() {
        let settings = test_settings();
        let vault_state = test_vault_state();

        let ix = settle_investment_ix(
            &settings,
            Pubkey::new_unique(),
            Pubkey::new_unique(),
            Pubkey::new_unique(),
            &vault_state,
            &SettleInvestmentAccounts {
                proposal: Pubkey::new_unique(),
                investor: Pubkey::new_unique(),
                investor_vtoken: Pubkey::new_unique(),
                deposit_snapshot: None,
            },
            1,
            NEVER_EXPIRES_TEST,
        );
        assert_eq!(
            *ix.accounts.last().unwrap(),
            AccountMeta::new_readonly(settings.rbac_program_id, false)
        );

        let ix = settle_redemption_ix(
            &settings,
            Pubkey::new_unique(),
            Pubkey::new_unique(),
            Pubkey::new_unique(),
            &vault_state,
            &SettleRedemptionAccounts {
                proposal: Pubkey::new_unique(),
                investor: Pubkey::new_unique(),
                investor_stablecoin: Pubkey::new_unique(),
                redemption_snapshot: None,
            },
            1,
            NEVER_EXPIRES_TEST,
        );
        assert_eq!(
            *ix.accounts.last().unwrap(),
            AccountMeta::new_readonly(settings.rbac_program_id, false)
        );
    }
}
