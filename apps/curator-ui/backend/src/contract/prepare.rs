use anchor_lang::prelude::Pubkey;

use crate::config::CuratorContractSettings;

/// The address that signs the rbac proxy: the request's `walletAddress`, or the multisig's vault
/// when the instruction goes through Squads.
///
/// Refuses a `walletAddress` other than the granted custody wallet or, under Squads, the
/// proposer.
fn signing_authority(
    settings: &CuratorContractSettings,
    request_wallet: Pubkey,
) -> Result<Pubkey, ContractError> {
    if let Some(squads) = &settings.squads {
        if request_wallet != squads.proposer {
            return Err(ContractError::invalid(format!(
                "walletAddress {request_wallet} cannot propose this operation to multisig {}, \
                 which {} proposes on",
                squads.multisig, squads.proposer
            )));
        }
        return Ok(squads.vault());
    }
    if let Some(custody_wallet) = settings.custody_wallet {
        if request_wallet != custody_wallet {
            return Err(ContractError::invalid(format!(
                "walletAddress {request_wallet} cannot sign this operation, which is granted to \
                 {custody_wallet}"
            )));
        }
    }
    Ok(request_wallet)
}

use super::accounts::{
    non_empty_pubkeys, read_vault, CancelRedemptionProposalAccounts,
    OffsetDepositRedemptionAccounts, RejectInvestmentAccounts,
};
use super::builders::*;
use super::error::ContractError;
use super::rpc::rpc_client;
use super::settlement::{
    resolve_settle_deposit_snapshot_accounts, resolve_settle_investment_accounts,
    resolve_settle_redemption_accounts, resolve_settle_redemption_snapshot_accounts,
};
use super::snapshots::*;
use super::types::*;

pub fn prepare_pause_transaction(
    settings: &CuratorContractSettings,
    request: PauseResumeRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let rpc = rpc_client(settings);
    prepare_pause(settings, &rpc, wallet, request)
}

pub fn prepare_resume_transaction(
    settings: &CuratorContractSettings,
    request: PauseResumeRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let rpc = rpc_client(settings);
    prepare_resume(settings, &rpc, wallet, request)
}

pub fn prepare_update_vault_config_transaction(
    settings: &CuratorContractSettings,
    request: UpdateVaultConfigRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    if !request.has_patch() {
        return Err(ContractError::invalid(
            "at least one vault config field must be provided",
        ));
    }
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let rpc = rpc_client(settings);
    prepare_update_vault_config(settings, &rpc, wallet, request)
}

pub fn prepare_engage_emergency_stop_transaction(
    settings: &CuratorContractSettings,
    request: WalletRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let rpc = rpc_client(settings);
    prepare_engage_emergency_stop(settings, &rpc, wallet)
}

pub fn prepare_lift_emergency_stop_transaction(
    settings: &CuratorContractSettings,
    request: WalletRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let rpc = rpc_client(settings);
    prepare_lift_emergency_stop(settings, &rpc, wallet)
}

pub fn prepare_transfer_to_tokenizer_transaction(
    settings: &CuratorContractSettings,
    request: ProposalAccountRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let proposal = *request.proposal_address;
    let rpc = rpc_client(settings);
    prepare_transfer_to_tokenizer(settings, &rpc, wallet, proposal)
}

pub fn prepare_transfer_to_tokenizer_batch_transaction(
    settings: &CuratorContractSettings,
    request: ProposalBatchAccountRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let proposals = request
        .proposal_addresses
        .iter()
        .map(|address| **address)
        .collect();
    let rpc = rpc_client(settings);
    prepare_transfer_to_tokenizer_batch(settings, &rpc, wallet, proposals)
}

pub fn prepare_reject_investment_transaction(
    settings: &CuratorContractSettings,
    request: RejectInvestmentRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let accounts = RejectInvestmentAccounts {
        proposal: *request.proposal_address,
        investor: *request.investor_address,
        investor_stablecoin: *request.investor_usdc_account,
    };
    let rpc = rpc_client(settings);
    prepare_reject_investment(settings, &rpc, wallet, accounts)
}

pub fn prepare_settle_investment_transaction(
    settings: &CuratorContractSettings,
    request: SettleInvestmentRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let proposal = *request.proposal_address;
    let investor = request.investor_address.as_deref().copied();
    let investor_vtoken = request.investor_vtoken_account.as_deref().copied();
    let investor_vtokens = request.investor_vtokens.as_deref().copied();
    let deposit_snapshot = request.deposit_snapshot_address.as_deref().copied();
    let rpc = rpc_client(settings);
    let vault_state = read_vault(&rpc, settings.vault_address)?;
    let (accounts, investor_vtokens) = resolve_settle_investment_accounts(
        settings,
        &rpc,
        &vault_state,
        proposal,
        investor,
        investor_vtoken,
        investor_vtokens,
        deposit_snapshot,
    )?;
    prepare_settle_investment(
        settings,
        &rpc,
        &vault_state,
        wallet,
        accounts,
        investor_vtokens,
    )
}

pub fn prepare_settle_redemption_transaction(
    settings: &CuratorContractSettings,
    request: SettleRedemptionRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let proposal = *request.proposal_address;
    let investor = request.investor_address.as_deref().copied();
    let investor_stablecoin = request.investor_usdc_account.as_deref().copied();
    let gross_stablecoin = request.gross_stablecoin.as_deref().copied();
    let redemption_snapshot = request.redemption_snapshot_address.as_deref().copied();
    let rpc = rpc_client(settings);
    let vault_state = read_vault(&rpc, settings.vault_address)?;
    let (accounts, gross_stablecoin) = resolve_settle_redemption_accounts(
        settings,
        &rpc,
        &vault_state,
        proposal,
        investor,
        investor_stablecoin,
        gross_stablecoin,
        redemption_snapshot,
    )?;
    prepare_settle_redemption(
        settings,
        &rpc,
        &vault_state,
        wallet,
        accounts,
        gross_stablecoin,
    )
}

pub fn prepare_cancel_redemption_proposal_transaction(
    settings: &CuratorContractSettings,
    request: CancelRedemptionProposalRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let accounts = CancelRedemptionProposalAccounts {
        proposal: *request.proposal_address,
        investor: *request.investor_address,
        investor_vtoken: *request.investor_vtoken_account,
    };
    let rpc = rpc_client(settings);
    prepare_cancel_redemption_proposal(settings, &rpc, wallet, accounts)
}

pub fn prepare_offset_deposit_redemption_transaction(
    settings: &CuratorContractSettings,
    request: OffsetDepositRedemptionRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let accounts = OffsetDepositRedemptionAccounts {
        deposit_proposal: *request.deposit_proposal_address,
        redemption_proposal: *request.redemption_proposal_address,
        depositor: *request.depositor_address,
        redeemer: *request.redeemer_address,
        depositor_vtoken: *request.depositor_vtoken_account,
        redeemer_stablecoin: *request.redeemer_usdc_account,
        deposit_snapshot: request.deposit_snapshot_address.as_deref().copied(),
        redemption_snapshot: request.redemption_snapshot_address.as_deref().copied(),
    };
    let stablecoin_amount = *request.stablecoin_amount;
    let rpc = rpc_client(settings);
    prepare_offset_deposit_redemption(settings, &rpc, wallet, accounts, stablecoin_amount)
}

pub fn prepare_freeze_vtoken_account_transaction(
    settings: &CuratorContractSettings,
    request: VtokenAccountRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let target_vtoken = *request.target_vtoken_account;
    let rpc = rpc_client(settings);
    prepare_freeze_vtoken_account(settings, &rpc, wallet, target_vtoken)
}

pub fn prepare_thaw_vtoken_account_transaction(
    settings: &CuratorContractSettings,
    request: VtokenAccountRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let target_vtoken = *request.target_vtoken_account;
    let rpc = rpc_client(settings);
    prepare_thaw_vtoken_account(settings, &rpc, wallet, target_vtoken)
}

pub fn prepare_create_deposit_snapshot_transaction(
    settings: &CuratorContractSettings,
    request: CreateSnapshotRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let snapshot_id = *request.snapshot_id;
    let proposals = request
        .proposal_addresses
        .as_deref()
        .map(|addresses| non_empty_pubkeys("proposalAddresses", addresses))
        .transpose()?;
    let rpc = rpc_client(settings);
    match proposals {
        Some(proposals) => {
            prepare_create_add_seal_deposit_snapshot(settings, &rpc, wallet, snapshot_id, proposals)
        }
        None => prepare_create_deposit_snapshot(settings, &rpc, wallet, snapshot_id),
    }
}

pub fn prepare_create_redemption_snapshot_transaction(
    settings: &CuratorContractSettings,
    request: CreateSnapshotRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let snapshot_id = *request.snapshot_id;
    let proposals = request
        .proposal_addresses
        .as_deref()
        .map(|addresses| non_empty_pubkeys("proposalAddresses", addresses))
        .transpose()?;
    let rpc = rpc_client(settings);
    match proposals {
        Some(proposals) => prepare_create_add_seal_redemption_snapshot(
            settings,
            &rpc,
            wallet,
            snapshot_id,
            proposals,
        ),
        None => prepare_create_redemption_snapshot(settings, &rpc, wallet, snapshot_id),
    }
}

pub fn prepare_seal_deposit_snapshot_transaction(
    settings: &CuratorContractSettings,
    request: SnapshotAccountRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let snapshot = *request.snapshot_address;
    let rpc = rpc_client(settings);
    prepare_seal_deposit_snapshot(settings, &rpc, wallet, snapshot)
}

pub fn prepare_add_to_deposit_snapshot_transaction(
    settings: &CuratorContractSettings,
    request: AddToSnapshotRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let snapshot = *request.snapshot_address;
    let proposals = non_empty_pubkeys("proposalAddresses", &request.proposal_addresses)?;
    let rpc = rpc_client(settings);
    prepare_add_to_deposit_snapshot(settings, &rpc, wallet, snapshot, proposals)
}

pub fn prepare_set_deposit_snapshot_totals_transaction(
    settings: &CuratorContractSettings,
    request: SetDepositSnapshotTotalsRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let snapshot = *request.snapshot_address;
    let total_vtokens_to_mint = *request.total_vtokens_to_mint;
    let rpc = rpc_client(settings);
    prepare_set_deposit_snapshot_totals(settings, &rpc, wallet, snapshot, total_vtokens_to_mint)
}

pub fn prepare_finalize_deposit_snapshot_transaction(
    settings: &CuratorContractSettings,
    request: SnapshotAccountRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let snapshot = *request.snapshot_address;
    let rpc = rpc_client(settings);
    prepare_finalize_deposit_snapshot(settings, &rpc, wallet, snapshot)
}

pub fn prepare_discard_deposit_snapshot_transaction(
    settings: &CuratorContractSettings,
    request: SnapshotAccountRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let snapshot = *request.snapshot_address;
    let rpc = rpc_client(settings);
    prepare_discard_deposit_snapshot(settings, &rpc, wallet, snapshot)
}

pub fn prepare_seal_redemption_snapshot_transaction(
    settings: &CuratorContractSettings,
    request: SnapshotAccountRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let snapshot = *request.snapshot_address;
    let rpc = rpc_client(settings);
    prepare_seal_redemption_snapshot(settings, &rpc, wallet, snapshot)
}

pub fn prepare_add_to_redemption_snapshot_transaction(
    settings: &CuratorContractSettings,
    request: AddToSnapshotRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let snapshot = *request.snapshot_address;
    let proposals = non_empty_pubkeys("proposalAddresses", &request.proposal_addresses)?;
    let rpc = rpc_client(settings);
    prepare_add_to_redemption_snapshot(settings, &rpc, wallet, snapshot, proposals)
}

pub fn prepare_set_redemption_snapshot_totals_transaction(
    settings: &CuratorContractSettings,
    request: SetRedemptionSnapshotTotalsRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let snapshot = *request.snapshot_address;
    let total_gross_stablecoin = *request.total_gross_stablecoin;
    let rpc = rpc_client(settings);
    prepare_set_redemption_snapshot_totals(settings, &rpc, wallet, snapshot, total_gross_stablecoin)
}

pub fn prepare_finalize_redemption_snapshot_transaction(
    settings: &CuratorContractSettings,
    request: SnapshotAccountRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let snapshot = *request.snapshot_address;
    let rpc = rpc_client(settings);
    prepare_finalize_redemption_snapshot(settings, &rpc, wallet, snapshot)
}

pub fn prepare_discard_redemption_snapshot_transaction(
    settings: &CuratorContractSettings,
    request: SnapshotAccountRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let snapshot = *request.snapshot_address;
    let rpc = rpc_client(settings);
    prepare_discard_redemption_snapshot(settings, &rpc, wallet, snapshot)
}

pub fn prepare_settle_deposit_snapshot_transaction(
    settings: &CuratorContractSettings,
    request: SettleDepositSnapshotRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let snapshot = *request.snapshot_address;
    let proposal = *request.proposal_address;
    let investor = request.investor_address.as_deref().copied();
    let investor_vtoken = request.investor_vtoken_account.as_deref().copied();
    let rpc = rpc_client(settings);
    let vault_state = read_vault(&rpc, settings.vault_address)?;
    let accounts = resolve_settle_deposit_snapshot_accounts(
        settings,
        &rpc,
        &vault_state,
        snapshot,
        proposal,
        investor,
        investor_vtoken,
    )?;
    prepare_settle_deposit_snapshot(settings, &rpc, &vault_state, wallet, accounts)
}

pub fn prepare_settle_redemption_snapshot_transaction(
    settings: &CuratorContractSettings,
    request: SettleRedemptionSnapshotRequest,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let wallet = signing_authority(settings, *request.wallet_address)?;
    let snapshot = *request.snapshot_address;
    let proposal = *request.proposal_address;
    let investor = request.investor_address.as_deref().copied();
    let investor_stablecoin = request.investor_usdc_account.as_deref().copied();
    let rpc = rpc_client(settings);
    let vault_state = read_vault(&rpc, settings.vault_address)?;
    let accounts = resolve_settle_redemption_snapshot_accounts(
        settings,
        &rpc,
        &vault_state,
        snapshot,
        proposal,
        investor,
        investor_stablecoin,
    )?;
    prepare_settle_redemption_snapshot(settings, &rpc, &vault_state, wallet, accounts)
}

#[cfg(test)]
mod signing_authority {
    use anchor_lang::prelude::Pubkey;
    use rstest::rstest;

    use super::super::fixtures::squads_context;
    use super::super::SquadsContext;
    use super::*;

    #[rstest]
    fn a_squads_route_signs_as_the_vault_when_the_proposer_asks(squads_context: SquadsContext) {
        let mut settings = CuratorContractSettings::for_tests();
        settings.squads = Some(squads_context);
        assert_eq!(
            signing_authority(&settings, squads_context.proposer),
            Ok(squads_context.vault())
        );
    }

    #[rstest]
    fn a_squads_route_refuses_any_other_wallet(squads_context: SquadsContext) {
        let mut settings = CuratorContractSettings::for_tests();
        settings.squads = Some(squads_context);
        let other = Pubkey::new_unique();
        let error = signing_authority(&settings, other).expect_err("refused");
        let (public, _) = error.into_parts();
        let public = public.expect("shown to the caller");
        assert!(
            public.contains(&other.to_string())
                && public.contains(&squads_context.proposer.to_string()),
            "{public}"
        );
    }
}
