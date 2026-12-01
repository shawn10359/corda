use anchor_lang::{prelude::Pubkey, AccountDeserialize};
use bff_core::redact_urls;
use program_clients::{oracle_wrapper::accounts::PriceFeed, vault::accounts::Vault};
use solana_account::Account;
use solana_rpc_client::rpc_client::RpcClient;
use spl_associated_token_account::get_associated_token_address_with_program_id;
use vault_core::{
    constants::{BPS_DENOMINATOR, PRICE_PRECISION},
    state::{InvestmentProposal, ProposalStatus, RedemptionProposal},
};

use crate::config::CuratorContractSettings;

use super::accounts::{
    SettleDepositSnapshotAccounts, SettleInvestmentAccounts, SettleRedemptionAccounts,
    SettleRedemptionSnapshotAccounts,
};
use super::error::ContractError;

#[allow(clippy::too_many_arguments)]
pub(super) fn resolve_settle_investment_accounts(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    vault_state: &Vault,
    proposal_address: Pubkey,
    investor_override: Option<Pubkey>,
    investor_vtoken_override: Option<Pubkey>,
    investor_vtokens_override: Option<u64>,
    deposit_snapshot: Option<Pubkey>,
) -> Result<(SettleInvestmentAccounts, u64), ContractError> {
    let proposal = read_investment_proposal(settings, rpc, proposal_address)?;
    let remaining_stablecoin = validate_investment_proposal(settings, proposal_address, &proposal)?;
    let investor = checked_override("investorAddress", investor_override, proposal.investor)?;
    let expected_investor_vtoken = get_associated_token_address_with_program_id(
        &investor,
        &vault_state.vtoken_mint,
        &spl_token::ID,
    );
    let investor_vtoken = checked_override(
        "investorVtokenAccount",
        investor_vtoken_override,
        expected_investor_vtoken,
    )?;
    let investor_vtokens = match investor_vtokens_override {
        Some(0) => return Err(ContractError::invalid("investorVtokens must be positive")),
        Some(value) => value,
        None => derive_investor_vtokens(settings, rpc, vault_state, remaining_stablecoin)?,
    };
    if investor_vtokens == 0 {
        return Err(ContractError::invalid(
            "derived investorVtokens is zero for this proposal",
        ));
    }

    Ok((
        SettleInvestmentAccounts {
            proposal: proposal_address,
            investor,
            investor_vtoken,
            deposit_snapshot,
        },
        investor_vtokens,
    ))
}

#[allow(clippy::too_many_arguments)]
pub(super) fn resolve_settle_redemption_accounts(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    vault_state: &Vault,
    proposal_address: Pubkey,
    investor_override: Option<Pubkey>,
    investor_usdc_override: Option<Pubkey>,
    gross_usdc_override: Option<u64>,
    redemption_snapshot: Option<Pubkey>,
) -> Result<(SettleRedemptionAccounts, u64), ContractError> {
    let proposal = read_redemption_proposal(settings, rpc, proposal_address)?;
    let remaining_vtokens = validate_redemption_proposal(settings, proposal_address, &proposal)?;
    let investor = checked_override("investorAddress", investor_override, proposal.investor)?;
    let expected_investor_usdc = get_associated_token_address_with_program_id(
        &investor,
        &vault_state.stablecoin_mint,
        &spl_token::ID,
    );
    let investor_stablecoin = checked_override(
        "investorUsdcAccount",
        investor_usdc_override,
        expected_investor_usdc,
    )?;
    let gross_stablecoin = match gross_usdc_override {
        Some(0) => return Err(ContractError::invalid("grossStablecoin must be positive")),
        Some(value) => value,
        None => derive_gross_usdc(settings, rpc, vault_state, remaining_vtokens)?,
    };
    if gross_stablecoin == 0 {
        return Err(ContractError::invalid(
            "derived grossStablecoin is zero for this proposal",
        ));
    }

    Ok((
        SettleRedemptionAccounts {
            proposal: proposal_address,
            investor,
            investor_stablecoin,
            redemption_snapshot,
        },
        gross_stablecoin,
    ))
}

pub(super) fn resolve_settle_deposit_snapshot_accounts(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    vault_state: &Vault,
    snapshot: Pubkey,
    proposal_address: Pubkey,
    investor_override: Option<Pubkey>,
    investor_vtoken_override: Option<Pubkey>,
) -> Result<SettleDepositSnapshotAccounts, ContractError> {
    let proposal = read_investment_proposal(settings, rpc, proposal_address)?;
    validate_investment_proposal(settings, proposal_address, &proposal)?;
    let investor = checked_override("investorAddress", investor_override, proposal.investor)?;
    let expected_investor_vtoken = get_associated_token_address_with_program_id(
        &investor,
        &vault_state.vtoken_mint,
        &spl_token::ID,
    );
    let investor_vtoken = checked_override(
        "investorVtokenAccount",
        investor_vtoken_override,
        expected_investor_vtoken,
    )?;

    Ok(SettleDepositSnapshotAccounts {
        snapshot,
        proposal: proposal_address,
        investor,
        investor_vtoken,
    })
}

pub(super) fn resolve_settle_redemption_snapshot_accounts(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    vault_state: &Vault,
    snapshot: Pubkey,
    proposal_address: Pubkey,
    investor_override: Option<Pubkey>,
    investor_usdc_override: Option<Pubkey>,
) -> Result<SettleRedemptionSnapshotAccounts, ContractError> {
    let proposal = read_redemption_proposal(settings, rpc, proposal_address)?;
    validate_redemption_proposal(settings, proposal_address, &proposal)?;
    let investor = checked_override("investorAddress", investor_override, proposal.investor)?;
    let expected_investor_usdc = get_associated_token_address_with_program_id(
        &investor,
        &vault_state.stablecoin_mint,
        &spl_token::ID,
    );
    let investor_stablecoin = checked_override(
        "investorUsdcAccount",
        investor_usdc_override,
        expected_investor_usdc,
    )?;

    Ok(SettleRedemptionSnapshotAccounts {
        snapshot,
        proposal: proposal_address,
        investor,
        investor_stablecoin,
    })
}

fn read_investment_proposal(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    proposal_address: Pubkey,
) -> Result<InvestmentProposal, ContractError> {
    read_anchor_account(settings, rpc, proposal_address, "investment proposal")
}

fn read_redemption_proposal(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    proposal_address: Pubkey,
) -> Result<RedemptionProposal, ContractError> {
    read_anchor_account(settings, rpc, proposal_address, "redemption proposal")
}

fn read_anchor_account<T: AccountDeserialize>(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    address: Pubkey,
    label: &str,
) -> Result<T, ContractError> {
    let account = rpc.get_account(&address).map_err(|error| {
        format!(
            "{label} {address} is not initialized: {}",
            redact_urls(&error)
        )
    })?;
    if account.owner != settings.vault_program_id {
        return Err(format!(
            "{label} {address} is owned by {}, expected vault program {}",
            account.owner, settings.vault_program_id
        )
        .into());
    }
    let mut data = account.data.as_slice();
    T::try_deserialize(&mut data)
        .map_err(|error| format!("{label} {address} could not be decoded: {error}").into())
}

fn validate_investment_proposal(
    settings: &CuratorContractSettings,
    proposal_address: Pubkey,
    proposal: &InvestmentProposal,
) -> Result<u64, ContractError> {
    if proposal.vault != settings.vault_address {
        return Err(format!(
            "proposalAddress belongs to vault {}, expected {}",
            proposal.vault, settings.vault_address
        )
        .into());
    }
    if !matches!(
        proposal.status,
        ProposalStatus::Pending | ProposalStatus::Accepted
    ) {
        return Err(format!(
            "investment proposal is {}, expected pending or accepted",
            proposal_status_label(proposal.status)
        )
        .into());
    }
    let expected = investment_proposal_pda(settings, proposal.investor, proposal.proposal_id);
    if expected != proposal_address {
        return Err(format!(
            "proposalAddress does not match the investment proposal PDA for investor {} and proposal id {}",
            proposal.investor, proposal.proposal_id
        ).into());
    }
    let remaining_stablecoin = proposal
        .stablecoin_amount
        .checked_sub(proposal.netted_stablecoin)
        .ok_or_else(|| {
            "investment proposal netted amount exceeds its deposit amount".to_string()
        })?;
    if remaining_stablecoin == 0 {
        return Err(ContractError::invalid(
            "investment proposal has no remaining USDC to settle",
        ));
    }
    Ok(remaining_stablecoin)
}

fn validate_redemption_proposal(
    settings: &CuratorContractSettings,
    proposal_address: Pubkey,
    proposal: &RedemptionProposal,
) -> Result<u64, ContractError> {
    if proposal.vault != settings.vault_address {
        return Err(format!(
            "proposalAddress belongs to vault {}, expected {}",
            proposal.vault, settings.vault_address
        )
        .into());
    }
    if !matches!(
        proposal.status,
        ProposalStatus::Pending | ProposalStatus::Accepted
    ) {
        return Err(format!(
            "redemption proposal is {}, expected pending or accepted",
            proposal_status_label(proposal.status)
        )
        .into());
    }
    let expected = redemption_proposal_pda(settings, proposal.investor, proposal.proposal_id);
    if expected != proposal_address {
        return Err(format!(
            "proposalAddress does not match the redemption proposal PDA for investor {} and proposal id {}",
            proposal.investor, proposal.proposal_id
        ).into());
    }
    let remaining_vtokens = proposal
        .vtoken_amount
        .checked_sub(proposal.offset_vtokens)
        .ok_or_else(|| {
            "redemption proposal matched amount exceeds its vToken amount".to_string()
        })?;
    if remaining_vtokens == 0 {
        return Err(ContractError::invalid(
            "redemption proposal has no remaining vTokens to settle",
        ));
    }
    Ok(remaining_vtokens)
}

fn checked_override(
    field: &str,
    override_value: Option<Pubkey>,
    derived_value: Pubkey,
) -> Result<Pubkey, ContractError> {
    if let Some(value) = override_value {
        if value != derived_value {
            return Err(
                format!("{field} does not match proposal-derived account {derived_value}").into(),
            );
        }
    }
    Ok(derived_value)
}

fn derive_investor_vtokens(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    vault_state: &Vault,
    remaining_stablecoin: u64,
) -> Result<u64, ContractError> {
    let entry_fee_bps = u64::from(vault_state.entry_fee_bps);
    let entry_fee = remaining_stablecoin
        .checked_mul(entry_fee_bps)
        .ok_or_else(|| ContractError::from("entry fee calculation overflowed"))?
        / BPS_DENOMINATOR;
    let investor_net = remaining_stablecoin
        .checked_sub(entry_fee)
        .ok_or_else(|| ContractError::invalid("entry fee exceeds proposal amount"))?;
    let price = read_vtoken_price_in_usdc(settings, rpc, vault_state)?;
    investor_net
        .checked_mul(PRICE_PRECISION)
        .and_then(|value| value.checked_div(price))
        .ok_or_else(|| ContractError::from("investment settlement amount calculation overflowed"))
}

fn derive_gross_usdc(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    vault_state: &Vault,
    remaining_vtokens: u64,
) -> Result<u64, ContractError> {
    let price = read_vtoken_price_in_usdc(settings, rpc, vault_state)?;
    remaining_vtokens
        .checked_mul(price)
        .and_then(|value| value.checked_div(PRICE_PRECISION))
        .ok_or_else(|| ContractError::from("redemption settlement amount calculation overflowed"))
}

fn read_vtoken_price_in_usdc(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    vault_state: &Vault,
) -> Result<u64, ContractError> {
    let vtoken_feed = vault_state.vtoken_price_feed;
    let usdc_feed = vault_state.stablecoin_price_feed;
    if vtoken_feed == Pubkey::default() || usdc_feed == Pubkey::default() {
        return Err(ContractError::invalid(
            "vault oracle price feeds are not configured",
        ));
    }
    let mut accounts = rpc
        .get_multiple_accounts(&[vtoken_feed, usdc_feed])
        .map_err(|error| {
            format!(
                "read price feeds {vtoken_feed} and {usdc_feed}: {}",
                redact_urls(&error)
            )
        })?
        .into_iter();
    let vtoken_price =
        decode_price_feed_price(settings, vtoken_feed, accounts.next().flatten(), "vToken")?;
    let usdc_price =
        decode_price_feed_price(settings, usdc_feed, accounts.next().flatten(), "USDC")?;
    if usdc_price == 0 {
        return Err(ContractError::invalid("USDC oracle price is zero"));
    }
    vtoken_price
        .checked_mul(PRICE_PRECISION)
        .and_then(|value| value.checked_div(usdc_price))
        .ok_or_else(|| ContractError::from("oracle price ratio calculation overflowed"))
}

fn decode_price_feed_price(
    settings: &CuratorContractSettings,
    feed: Pubkey,
    account: Option<Account>,
    label: &str,
) -> Result<u64, ContractError> {
    let account = account.ok_or_else(|| format!("{label} price feed {feed} does not exist"))?;
    if account.owner != settings.oracle_wrapper_program_id {
        return Err(format!(
            "{label} price feed {feed} is owned by {}, expected oracle wrapper program {}",
            account.owner, settings.oracle_wrapper_program_id
        )
        .into());
    }
    PriceFeed::try_deserialize(&mut account.data.as_slice())
        .map(|price_feed| price_feed.price)
        .map_err(|error| format!("decode {label} price feed {feed}: {error}").into())
}

fn investment_proposal_pda(
    settings: &CuratorContractSettings,
    investor: Pubkey,
    proposal_id: u64,
) -> Pubkey {
    Pubkey::find_program_address(
        &[
            InvestmentProposal::SEED_PREFIX,
            settings.vault_address.as_ref(),
            investor.as_ref(),
            proposal_id.to_le_bytes().as_ref(),
        ],
        &settings.vault_program_id,
    )
    .0
}

fn redemption_proposal_pda(
    settings: &CuratorContractSettings,
    investor: Pubkey,
    proposal_id: u64,
) -> Pubkey {
    Pubkey::find_program_address(
        &[
            RedemptionProposal::SEED_PREFIX,
            settings.vault_address.as_ref(),
            investor.as_ref(),
            proposal_id.to_le_bytes().as_ref(),
        ],
        &settings.vault_program_id,
    )
    .0
}

fn proposal_status_label(status: ProposalStatus) -> &'static str {
    match status {
        ProposalStatus::Pending => "pending",
        ProposalStatus::Accepted => "accepted",
        ProposalStatus::Rejected => "rejected",
        ProposalStatus::Settled => "settled",
        ProposalStatus::Cancelled => "cancelled",
        ProposalStatus::Expired => "expired",
    }
}
