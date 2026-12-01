use anchor_lang::prelude::Pubkey;
use axum::{
    body::{Body, Bytes},
    extract::{OriginalUri, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{Html, Response},
};
use bff_core::{join_url, ForwardedResponse, BUILD_VERSION};
use program_clients::rbac::accounts::VaultAuthority;
use program_clients::squads::proposal_pda;
use program_clients::squads::squads_multisig::accounts::Multisig;
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use solana_common::json::{Base58Pubkey, LosslessU64};
use solana_keypair::{Keypair, Signer};
use solana_rpc_client::rpc_client::RpcClient;
use std::{collections::BTreeMap, num::NonZeroU32};
use vault_core::state::{InvestmentProposal, RedemptionProposal};

use super::types::HealthzResponse;
use crate::auth::authorize;
use crate::extract::{Json, Query};
use crate::instructions::VaultInstruction;
use crate::{
    config::{
        check_squad, BackendSigningSettings, CuratorContractSettings, InstructionSigner,
        SquadsRoute,
    },
    constants::{
        CURATOR_ACTION_PATH, INDEXER_BATCH_SNAPSHOT_MEMBERS_PATH, INDEXER_EMERGENCY_EVENTS_PATH,
        INDEXER_INVESTORS_SUMMARY_PATH, INDEXER_PROPOSALS_PATH, INDEXER_STATE_PATH,
        INDEXER_VTOKEN_BALANCES_PATH, INDEXER_VTOKEN_NAV_PATH, INDEXER_VTOKEN_PRICES_PATH,
        INDEXER_VTOKEN_TOTAL_SUPPLY_PATH, INDEXER_WHITELIST_EVENTS_PATH,
    },
    contract,
    contract::{
        backend_signed, execute_local_oracle_price_transaction, on_chain_reason,
        prepare_add_to_deposit_snapshot_transaction,
        prepare_add_to_redemption_snapshot_transaction,
        prepare_cancel_redemption_proposal_transaction,
        prepare_create_deposit_snapshot_transaction,
        prepare_create_redemption_snapshot_transaction,
        prepare_discard_deposit_snapshot_transaction,
        prepare_discard_redemption_snapshot_transaction, prepare_engage_emergency_stop_transaction,
        prepare_finalize_deposit_snapshot_transaction,
        prepare_finalize_redemption_snapshot_transaction,
        prepare_freeze_vtoken_account_transaction, prepare_lift_emergency_stop_transaction,
        prepare_offset_deposit_redemption_transaction, prepare_pause_transaction,
        prepare_reject_investment_transaction, prepare_resume_transaction,
        prepare_seal_deposit_snapshot_transaction, prepare_seal_redemption_snapshot_transaction,
        prepare_set_deposit_snapshot_totals_transaction,
        prepare_set_redemption_snapshot_totals_transaction,
        prepare_settle_deposit_snapshot_transaction, prepare_settle_investment_transaction,
        prepare_settle_redemption_snapshot_transaction, prepare_settle_redemption_transaction,
        prepare_thaw_vtoken_account_transaction, prepare_transfer_to_tokenizer_batch_transaction,
        prepare_transfer_to_tokenizer_transaction, prepare_update_vault_config_transaction,
        refresh_vault_price_feeds, AddToSnapshotRequest, CancelRedemptionProposalRequest,
        ContractError, CreateSnapshotRequest, DurableNonceContext, LocalOraclePriceRequest,
        OffsetDepositRedemptionRequest, OracleRefresh, PauseResumeRequest,
        PreparedCuratorTransaction, PreparedCuratorTransactionResponse, ProposalAccountRequest,
        ProposalBatchAccountRequest, ProposalState, RejectInvestmentRequest,
        SetDepositSnapshotTotalsRequest, SetRedemptionSnapshotTotalsRequest,
        SettleDepositSnapshotRequest, SettleInvestmentRequest, SettleRedemptionRequest,
        SettleRedemptionSnapshotRequest, SignedCuratorTransaction, SnapshotAccountRequest,
        SquadsContext, SquadsProposalRef, UpdateVaultConfigRequest, VtokenAccountRequest,
        WalletRequest,
    },
    error::{bad_gateway, bad_request, conflict, service_unavailable, ApiError},
    proxy::{append_original_query, forwarded_into_response, proxy_get, proxy_post_to_url},
    state::AppState,
    validation::{body_to_string, curator_address_from_raw},
};

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PublicCuratorConfigResponse {
    solana_rpc_url: String,
    vault_program_id: Base58Pubkey,
    rbac_program_id: Base58Pubkey,
    oracle_wrapper_program_id: Base58Pubkey,
    vault_address: Base58Pubkey,
    vault_id: LosslessU64,
    privy_app_id: String,
    privy_client_id: String,
    /// The key the KYC webhook whitelists with.
    backend_signing_whitelist_address: Base58Pubkey,
    /// The protocol payer: what pays the fee and rent on every transaction this
    /// backend submits.
    backend_signing_payer_address: Base58Pubkey,
    /// The multisig each curator operation is proposed to, keyed by instruction.
    /// Empty where nothing is routed through one, which is every deployment that
    /// signs directly.
    #[serde(skip_serializing_if = "BTreeMap::is_empty")]
    squads: BTreeMap<String, PublicSquadsConfig>,
    /// Minutes between settlement cut-offs. Absent where the UI keeps its daily schedule.
    #[serde(skip_serializing_if = "Option::is_none")]
    cutoff_interval_minutes: Option<NonZeroU32>,
}

/// What the UI needs to explain a multisig-routed operation before it prepares one.
///
/// The vault PDA is included though it is derivable: it is the address rbac grants
/// to, and the UI compares against it — deriving a PDA in the browser to check a
/// permission is a way to get it subtly wrong.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct PublicSquadsConfig {
    multisig: Base58Pubkey,
    vault_index: u8,
    vault: Base58Pubkey,
    /// The wallet that signs the proposal transaction. Not the wallet that
    /// approves it, and not the address rbac authorizes.
    proposer: Base58Pubkey,
    /// Approvals a proposal needs, read from the multisig now.
    ///
    /// Reported here as well as on a proposal read so a page can say what a threshold
    /// is before any proposal exists — the difference between "waiting" and "ready to
    /// execute", which is the state where an operation stalls unnoticed.
    ///
    /// `None` when the multisig could not be read. Reporting the rest of the block
    /// anyway keeps signing working, which needs only the proposer and the vault.
    #[serde(skip_serializing_if = "Option::is_none")]
    threshold: Option<u16>,
}

/// The pair `/prepare` hands back, which derives every Squads account involved.
#[derive(Debug, Deserialize)]
pub(crate) struct SquadsProposalQuery {
    multisig: Base58Pubkey,
    transaction_index: LosslessU64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SquadsProposalStateResponse {
    multisig: Base58Pubkey,
    transaction_index: LosslessU64,
    proposal: Base58Pubkey,
    /// Approvals the proposal needs. `None` when the multisig could not be read.
    #[serde(skip_serializing_if = "Option::is_none")]
    threshold: Option<u16>,
    /// `None` when no proposal account exists — not yet landed, or already closed.
    #[serde(skip_serializing_if = "Option::is_none")]
    state: Option<ProposalState>,
}

pub(crate) async fn root() -> Html<&'static str> {
    Html(
        r#"<!doctype html>
<html lang="en">
  <head><meta charset="utf-8"><title>Curator Backend</title></head>
  <body>
    <h1>Curator Backend</h1>
    <p>Rust BFF for curator aggregate reads and operation forwarding.</p>
    <ul>
      <li><code>GET /healthz</code></li>
      <li><code>GET /api/curator/config</code></li>
      <li><code>GET /api/curator/state</code></li>
      <li><code>GET /api/curator/proposals</code></li>
      <li><code>GET /api/curator/batch-snapshot-members</code></li>
      <li><code>GET /api/curator/whitelist-events</code></li>
      <li><code>GET /api/curator/investors/summary</code></li>
      <li><code>GET /api/curator/vtoken/prices</code></li>
      <li><code>GET /api/curator/vtoken/nav</code></li>
      <li><code>GET /api/curator/vtoken/balances</code></li>
      <li><code>GET /api/curator/vtoken/total-supply</code></li>
      <li><code>GET /api/curator/vault/emergency-events</code></li>
      <li><code>POST /api/curator/actions</code></li>
      <li><code>POST /api/curator/transactions/*/prepare</code></li>
    </ul>
  </body>
</html>"#,
    )
}

pub(crate) async fn healthz() -> Json<HealthzResponse> {
    Json(HealthzResponse {
        status: "ok",
        service: "curator-backend",
        version: BUILD_VERSION,
    })
}

/// Answers 502 when the vault authority cannot be read, because without it the `squads` block
/// cannot say which operations go through a multisig.
pub(crate) async fn public_config(
    State(state): State<AppState>,
) -> Result<Json<PublicCuratorConfigResponse>, ApiError> {
    let contract = &state.settings.contract;
    Ok(Json(PublicCuratorConfigResponse {
        // The public endpoint, not the one this backend uses: this route is unauthenticated and
        // served from the curator ingress, so anything here reaches anyone who asks.
        solana_rpc_url: contract.public_rpc_url.clone(),
        vault_program_id: contract.vault_program_id.into(),
        rbac_program_id: contract.rbac_program_id.into(),
        oracle_wrapper_program_id: contract.oracle_wrapper_program_id.into(),
        vault_address: contract.vault_address.into(),
        vault_id: contract.vault_id.into(),
        privy_app_id: state.settings.privy_app_id.clone(),
        privy_client_id: state.settings.privy_client_id.clone(),
        backend_signing_whitelist_address: state
            .settings
            .backend_signing
            .whitelist_signer_address()
            .into(),
        backend_signing_payer_address: state.settings.backend_signing.payer_address().into(),
        squads: public_squads_config(&state)?,
        cutoff_interval_minutes: state.settings.test_cutoff_interval_minutes,
    }))
}

/// The reported `squads` block: one entry per instruction the vault authority grants to a
/// listed multisig's vault.
///
/// Thresholds are read per config load rather than cached at startup, because a
/// multisig's threshold can be changed and a stale one would have the UI calling a
/// proposal ready to execute when it is not. Read once per *multisig* rather than
/// once per instruction: a deployment routing a dozen operations to three multisigs
/// makes three reads, not a dozen.
fn public_squads_config(
    state: &AppState,
) -> Result<BTreeMap<String, PublicSquadsConfig>, ApiError> {
    let signing = &state.settings.backend_signing;
    let rpc = contract::rpc_client(&state.settings.contract);
    let authority = read_vault_authority(&state.settings.contract, &rpc, |reason| {
        bad_gateway("unable to read the vault authority").detail(reason)
    })?;
    let routes: Vec<(VaultInstruction, SquadsRoute)> = VaultInstruction::ALL
        .iter()
        .filter_map(|&instruction| {
            let grant = authority.granted_authority(instruction.discriminator());
            let signer = signing.instruction_signer(instruction, grant).ok()??;
            Some((instruction, signer.squads_route()?))
        })
        .collect();
    if routes.is_empty() {
        return Ok(BTreeMap::new());
    }

    let mut thresholds: BTreeMap<Pubkey, Option<u16>> = BTreeMap::new();
    for (_, route) in &routes {
        thresholds.entry(route.multisig).or_insert_with(|| {
            contract::read_multisig(&rpc, route.multisig)
                .ok()
                .map(|(_, threshold)| threshold)
        });
    }

    Ok(routes
        .into_iter()
        .map(|(instruction, route)| {
            (
                instruction.config_key().to_owned(),
                PublicSquadsConfig {
                    multisig: route.multisig.into(),
                    vault_index: route.vault_index,
                    vault: route.vault().into(),
                    proposer: route.proposer.into(),
                    threshold: thresholds.get(&route.multisig).copied().flatten(),
                },
            )
        })
        .collect())
}

pub(crate) async fn proxy_curator_state(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let path = append_original_query(INDEXER_STATE_PATH, &uri);
    proxy_get(&state, &state.settings.indexer_base_url, &path, &headers).await
}

pub(crate) async fn proxy_whitelist_events(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let path = append_original_query(INDEXER_WHITELIST_EVENTS_PATH, &uri);
    proxy_get(&state, &state.settings.indexer_base_url, &path, &headers).await
}

pub(crate) async fn proxy_curator_proposals(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let path = append_original_query(INDEXER_PROPOSALS_PATH, &uri);
    let target_url = join_url(&state.settings.indexer_base_url, &path);
    let forwarded = state
        .forwarder
        .forward_get(&target_url, &headers, &[])
        .await
        .map_err(|error| bad_gateway("failed to fetch upstream curator data").cause(error))?;

    let status = StatusCode::from_u16(forwarded.status).unwrap_or(StatusCode::BAD_GATEWAY);
    if !status.is_success() {
        return Ok(forwarded_into_response(forwarded));
    }

    let mut payload = match serde_json::from_str::<Value>(&forwarded.body) {
        Ok(payload) => payload,
        Err(_) => return Ok(forwarded_into_response(forwarded)),
    };
    repair_curator_proposal_accounts(&mut payload, &state.settings.contract);
    Ok(json_forwarded_response(status, payload, forwarded))
}

pub(crate) async fn proxy_curator_batch_snapshot_members(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let path = append_original_query(INDEXER_BATCH_SNAPSHOT_MEMBERS_PATH, &uri);
    proxy_get(&state, &state.settings.indexer_base_url, &path, &headers).await
}

pub(crate) async fn proxy_investors_summary(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let path = append_original_query(INDEXER_INVESTORS_SUMMARY_PATH, &uri);
    proxy_get(&state, &state.settings.indexer_base_url, &path, &headers).await
}

pub(crate) async fn proxy_vtoken_prices(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let path = append_original_query(INDEXER_VTOKEN_PRICES_PATH, &uri);
    proxy_get(&state, &state.settings.indexer_base_url, &path, &headers).await
}

/// The vToken's official NAV per UTC day: the oracle's price on days it priced, otherwise the
/// day's latest settlement price.
pub(crate) async fn proxy_vtoken_nav(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let path = append_original_query(INDEXER_VTOKEN_NAV_PATH, &uri);
    proxy_get(&state, &state.settings.indexer_base_url, &path, &headers).await
}

pub(crate) async fn proxy_vtoken_balances(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let path = append_original_query(INDEXER_VTOKEN_BALANCES_PATH, &uri);
    proxy_get(&state, &state.settings.indexer_base_url, &path, &headers).await
}

pub(crate) async fn proxy_vtoken_total_supply(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let path = append_original_query(INDEXER_VTOKEN_TOTAL_SUPPLY_PATH, &uri);
    proxy_get(&state, &state.settings.indexer_base_url, &path, &headers).await
}

pub(crate) async fn proxy_emergency_events(
    State(state): State<AppState>,
    OriginalUri(uri): OriginalUri,
    headers: HeaderMap,
) -> Result<Response, ApiError> {
    let path = append_original_query(INDEXER_EMERGENCY_EVENTS_PATH, &uri);
    proxy_get(&state, &state.settings.indexer_base_url, &path, &headers).await
}

/// Where a Squads proposal has got to, read from the accounts.
///
/// The proposal account is the only place `APPROVED` exists — no instruction
/// announces a threshold being met — and the multisig account is the only place the
/// threshold does, so both are read here rather than inferred from anything the
/// caller remembers.
pub(crate) async fn squads_proposal_state(
    State(state): State<AppState>,
    Query(request): Query<SquadsProposalQuery>,
) -> Result<Json<SquadsProposalStateResponse>, ApiError> {
    let multisig = *request.multisig;
    let transaction_index = *request.transaction_index;

    let rpc = contract::rpc_client(&state.settings.contract);
    let proposal = proposal_pda(multisig, transaction_index);
    let proposal_state = contract::read_proposal(&rpc, proposal)
        .map_err(|error| bad_gateway("unable to read the proposal").cause(error))?;
    // Read whatever the multisig says now: a threshold can be changed, and a stale one
    // would have a caller calling a proposal ready to execute when it is not.
    let threshold = contract::read_multisig(&rpc, multisig)
        .map(|(_, threshold)| threshold)
        .ok();

    Ok(Json(SquadsProposalStateResponse {
        multisig: request.multisig,
        transaction_index: request.transaction_index,
        proposal: proposal.into(),
        threshold,
        state: proposal_state,
    }))
}

pub(crate) async fn forward_curator_action(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Response, ApiError> {
    let raw_body = body_to_string(body)?;
    let _curator_address = curator_address_from_raw(&raw_body, &headers, &state.settings)?;

    let target_url = join_url(&state.settings.vault_base_url, CURATOR_ACTION_PATH);
    proxy_post_to_url(&state, &target_url, raw_body, &headers, &[]).await
}

pub(crate) async fn update_local_oracle_price(
    State(state): State<AppState>,
    Json(request): Json<LocalOraclePriceRequest>,
) -> Result<Json<SignedCuratorTransaction>, ApiError> {
    if state.settings.local_oracle_admin.is_none() {
        return Err(service_unavailable("local oracle unavailable").detail(
            "This endpoint is only enabled when the local-mode oracle admin is configured.",
        ));
    }

    map_signed_transaction(execute_local_oracle_price_transaction(
        &state.settings.contract,
        &state.settings.backend_signing,
        state.settings.local_oracle_admin.as_deref(),
        request,
    ))
}

fn json_forwarded_response(
    status: StatusCode,
    payload: Value,
    original: ForwardedResponse,
) -> Response {
    let body = serde_json::to_string(&payload).unwrap_or(original.body);
    let mut response = Response::new(Body::from(body));
    *response.status_mut() = status;
    let content_type = original
        .content_type_header
        .as_deref()
        .unwrap_or("application/json");
    if let Ok(value) = HeaderValue::from_str(content_type) {
        response.headers_mut().insert(header::CONTENT_TYPE, value);
    }
    response
}

fn repair_curator_proposal_accounts(payload: &mut Value, contract: &CuratorContractSettings) {
    if let Some(items) = payload.get_mut("items").and_then(Value::as_array_mut) {
        for item in items {
            repair_curator_proposal_account(item, contract);
        }
        return;
    }

    if let Some(items) = payload.as_array_mut() {
        for item in items {
            repair_curator_proposal_account(item, contract);
        }
    }
}

fn repair_curator_proposal_account(item: &mut Value, contract: &CuratorContractSettings) {
    let Some(object) = item.as_object_mut() else {
        return;
    };
    let Some(proposal_type) =
        string_field(object, "proposal_type").or_else(|| string_field(object, "proposalType"))
    else {
        return;
    };
    let Some(vault) = pubkey_field(object, "vault") else {
        return;
    };
    let Some(investor) = pubkey_field(object, "investor") else {
        return;
    };
    let Some(proposal_id) =
        u64_field(object, "proposal_id").or_else(|| u64_field(object, "proposalId"))
    else {
        return;
    };

    let seed_prefix = if proposal_type.eq_ignore_ascii_case("REDEMPTION") {
        RedemptionProposal::SEED_PREFIX
    } else {
        InvestmentProposal::SEED_PREFIX
    };
    let proposal_id_seed = proposal_id.to_le_bytes();
    let proposal_account = Pubkey::find_program_address(
        &[
            seed_prefix,
            vault.as_ref(),
            investor.as_ref(),
            proposal_id_seed.as_ref(),
        ],
        &contract.vault_program_id,
    )
    .0
    .to_string();

    object.insert(
        "proposal_account".to_string(),
        Value::String(proposal_account.clone()),
    );
    if object.contains_key("proposalAccount") {
        object.insert(
            "proposalAccount".to_string(),
            Value::String(proposal_account),
        );
    }
}

fn string_field(object: &Map<String, Value>, field: &str) -> Option<String> {
    match object.get(field)? {
        Value::String(value) if !value.trim().is_empty() => Some(value.trim().to_string()),
        value if !value.is_null() => {
            let value = value.to_string();
            let trimmed = value.trim_matches('"').trim();
            (!trimmed.is_empty()).then(|| trimmed.to_string())
        }
        _ => None,
    }
}

fn pubkey_field(object: &Map<String, Value>, field: &str) -> Option<Pubkey> {
    string_field(object, field)?.parse().ok()
}

fn u64_field(object: &Map<String, Value>, field: &str) -> Option<u64> {
    match object.get(field)? {
        Value::Number(value) => value
            .as_u64()
            .or_else(|| value.as_i64().map(|signed| signed as u64)),
        Value::String(value) if value.trim_start().starts_with('-') => {
            value.trim().parse::<i64>().ok().map(|signed| signed as u64)
        }
        Value::String(value) => value.trim().parse::<u64>().ok(),
        _ => None,
    }
}

/// Pull a fresh Chainlink report into the vault's price feeds.
///
/// Meant to be called between a custody wallet returning its signature and the
/// signed transaction being submitted, for operations the vault prices on chain.
/// It is deliberately not part of `prepare`: a report fetched at prepare time
/// would be as old as the approval took, which is the problem this exists to fix.
pub(crate) async fn refresh_oracle_prices(
    State(state): State<AppState>,
) -> Result<Json<OracleRefresh>, ApiError> {
    let Some(chainlink) = state.settings.chainlink.as_ref() else {
        return Err(service_unavailable("oracle refresh is not configured").cause(
            "this deployment has no `chainlink` config block or is missing CHAINLINK_API_KEY / CHAINLINK_API_SECRET",
        ));
    };
    refresh_vault_price_feeds(
        &state.settings.contract,
        &chainlink.settings,
        chainlink.access_controller,
        state.settings.backend_signing.payer(),
    )
    .await
    .map(Json)
    .map_err(|error| contract_failure(bad_gateway("unable to refresh oracle prices"), error))
}

pub(crate) async fn prepare_pause(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<PauseResumeRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_pause_transaction(settings, request)
    })
}

pub(crate) async fn prepare_resume(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<PauseResumeRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_resume_transaction(settings, request)
    })
}

pub(crate) async fn prepare_update_vault_config(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<UpdateVaultConfigRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_update_vault_config_transaction(settings, request)
    })
}

pub(crate) async fn prepare_create_deposit_snapshot(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<CreateSnapshotRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_create_deposit_snapshot_transaction(settings, request)
    })
}

pub(crate) async fn prepare_create_redemption_snapshot(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<CreateSnapshotRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_create_redemption_snapshot_transaction(settings, request)
    })
}

pub(crate) async fn prepare_seal_deposit_snapshot(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<SnapshotAccountRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_seal_deposit_snapshot_transaction(settings, request)
    })
}

pub(crate) async fn prepare_add_to_deposit_snapshot(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<AddToSnapshotRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_add_to_deposit_snapshot_transaction(settings, request)
    })
}

pub(crate) async fn prepare_set_deposit_snapshot_totals(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<SetDepositSnapshotTotalsRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_set_deposit_snapshot_totals_transaction(settings, request)
    })
}

pub(crate) async fn prepare_finalize_deposit_snapshot(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<SnapshotAccountRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_finalize_deposit_snapshot_transaction(settings, request)
    })
}

pub(crate) async fn prepare_discard_deposit_snapshot(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<SnapshotAccountRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_discard_deposit_snapshot_transaction(settings, request)
    })
}

pub(crate) async fn prepare_seal_redemption_snapshot(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<SnapshotAccountRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_seal_redemption_snapshot_transaction(settings, request)
    })
}

pub(crate) async fn prepare_add_to_redemption_snapshot(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<AddToSnapshotRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_add_to_redemption_snapshot_transaction(settings, request)
    })
}

pub(crate) async fn prepare_set_redemption_snapshot_totals(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<SetRedemptionSnapshotTotalsRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_set_redemption_snapshot_totals_transaction(settings, request)
    })
}

pub(crate) async fn prepare_finalize_redemption_snapshot(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<SnapshotAccountRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_finalize_redemption_snapshot_transaction(settings, request)
    })
}

pub(crate) async fn prepare_discard_redemption_snapshot(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<SnapshotAccountRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_discard_redemption_snapshot_transaction(settings, request)
    })
}

pub(crate) async fn prepare_settle_deposit_snapshot(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<SettleDepositSnapshotRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_settle_deposit_snapshot_transaction(settings, request)
    })
}

pub(crate) async fn prepare_settle_redemption_snapshot(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<SettleRedemptionSnapshotRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_settle_redemption_snapshot_transaction(settings, request)
    })
}

pub(crate) async fn prepare_engage_emergency_stop(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<WalletRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_engage_emergency_stop_transaction(settings, request)
    })
}

pub(crate) async fn prepare_lift_emergency_stop(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<WalletRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_lift_emergency_stop_transaction(settings, request)
    })
}

pub(crate) async fn prepare_transfer_to_tokenizer(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<ProposalAccountRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_transfer_to_tokenizer_transaction(settings, request)
    })
}

pub(crate) async fn prepare_transfer_to_tokenizer_batch(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<ProposalBatchAccountRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_transfer_to_tokenizer_batch_transaction(settings, request)
    })
}

pub(crate) async fn prepare_reject_investment(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<RejectInvestmentRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_reject_investment_transaction(settings, request)
    })
}

pub(crate) async fn prepare_settle_investment(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<SettleInvestmentRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_settle_investment_transaction(settings, request)
    })
}

pub(crate) async fn prepare_settle_redemption(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<SettleRedemptionRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_settle_redemption_transaction(settings, request)
    })
}

pub(crate) async fn prepare_cancel_redemption_proposal(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<CancelRedemptionProposalRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_cancel_redemption_proposal_transaction(settings, request)
    })
}

pub(crate) async fn prepare_offset_deposit_redemption(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<OffsetDepositRedemptionRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_offset_deposit_redemption_transaction(settings, request)
    })
}

pub(crate) async fn prepare_freeze_vtoken_account(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<VtokenAccountRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_freeze_vtoken_account_transaction(settings, request)
    })
}

pub(crate) async fn prepare_thaw_vtoken_account(
    State(state): State<AppState>,
    headers: HeaderMap,
    uri: OriginalUri,
    Json(request): Json<VtokenAccountRequest>,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError> {
    validate_wallet_header(&headers, *request.wallet_address, &state)?;
    map_prepared_transaction(&state, &uri, |settings| {
        prepare_thaw_vtoken_account_transaction(settings, request)
    })
}

fn validate_wallet_header(
    headers: &HeaderMap,
    request_wallet: Pubkey,
    state: &AppState,
) -> Result<(), ApiError> {
    let curator_address = curator_address_from_raw("{}", headers, &state.settings)?;
    if curator_address != request_wallet.to_string() {
        return Err(bad_request("wallet address mismatch")
            .detail("x-curator-address must match walletAddress"));
    }
    Ok(())
}

/// Build a transaction for the configured signer to complete, and add every signature the
/// backend can supply. Encoding to base64 happens here too — the contract layer passes a
/// `Transaction` around, and the wire format exists only because a browser wallet or a
/// custodian has to receive it over HTTP.
///
/// Every `/prepare` route funnels through here, so the payer signature cannot be forgotten
/// one route at a time — see [`backend_signed`].
///
/// `build` takes the settings rather than a finished transaction, because a signer's nonce
/// goes where the blockhash would. Resolving it here means no route can forget it.
///
/// Price sensitivity comes from the route's path rather than the request body, because
/// whether the vault reads the oracle belongs to the instruction. A caller therefore cannot
/// claim otherwise and skip a refresh the on-chain handler goes on to require.
/// Where the proposal this request opened can be found, for a multisig-routed
/// instruction.
///
/// Derived here rather than by the caller: the PDA seeds are Squads' business,
/// and a browser re-deriving them would be a second place to get them wrong.
fn squads_proposal_ref(settings: &CuratorContractSettings) -> Option<SquadsProposalRef> {
    let squads = settings.squads.as_ref()?;
    Some(SquadsProposalRef {
        multisig: squads.multisig.into(),
        vault_index: squads.vault_index,
        transaction_index: squads.transaction_index.into(),
        proposal: proposal_pda(squads.multisig, squads.transaction_index).into(),
        threshold: squads.threshold,
    })
}

fn map_prepared_transaction<F>(
    state: &AppState,
    uri: &OriginalUri,
    build: F,
) -> Result<Json<PreparedCuratorTransactionResponse>, ApiError>
where
    F: FnOnce(&CuratorContractSettings) -> Result<PreparedCuratorTransaction, ContractError>,
{
    let signing = &state.settings.backend_signing;
    let instruction = authorize::instruction_for_path(uri.path());
    let price_sensitive = instruction.is_some_and(|instruction| instruction.price_sensitive());
    let rpc = contract::rpc_client(&state.settings.contract);
    let mut settings = state.settings.contract.clone();
    // Refused before it is built, rather than after an operator has carried an unsignable
    // transaction to a custodian.
    let signer = instruction
        .map(|instruction| resolve_signer_on_chain(&mut settings, signing, &rpc, instruction))
        .transpose()?;
    let nonce_authority = signer.as_ref().and_then(InstructionSigner::nonce_authority);
    if let (Some(instruction), Some(authority)) = (instruction, nonce_authority) {
        settings.durable_nonce = Some(ensure_durable_nonce(
            &settings,
            &rpc,
            signing.payer(),
            authority.pubkey(),
            instruction,
        )?);
    }

    build(&settings)
        .and_then(|prepared| backend_signed(prepared, signing.payer(), nonce_authority))
        .and_then(|mut prepared| {
            // The backend lands payer-only ATA prerequisites before returning the
            // operation, whether split out for multisig signing or packet size.
            if let Some(prerequisite) = prepared.prerequisite.take() {
                rpc.send_and_confirm_transaction(&prerequisite)
                    .map_err(|error| {
                        // The RPC url is in the error, and it carries the provider api key.
                        format!(
                            "create the token account this operation needs: {}",
                            bff_core::redact_urls(&error)
                        )
                    })?;
            }
            Ok(prepared)
        })
        .and_then(PreparedCuratorTransactionResponse::try_from)
        .map(|response| {
            Json(
                response
                    .with_price_sensitivity(price_sensitive)
                    .with_squads_proposal(squads_proposal_ref(&settings)),
            )
        })
        .map_err(|error| {
            contract_failure(bad_request("unable to prepare curator transaction"), error)
        })
}

/// Works out who signs `instruction` from its grant on chain, checks that signer against the
/// chain, and sets `signer_ttl_minutes` and, for a multisig, `squads` or, for a custody wallet,
/// `custody_wallet` on `settings`. A closed
/// instruction answers 400. A grant this config cannot sign for, or a signer the chain does not
/// accept, answers 409, naming `instruction` and the reason, and only a failed RPC call answers
/// 502.
fn resolve_signer_on_chain(
    settings: &mut CuratorContractSettings,
    signing: &BackendSigningSettings,
    rpc: &RpcClient,
    instruction: VaultInstruction,
) -> Result<InstructionSigner, ApiError> {
    let refused = |reason: String| {
        conflict("This operation's signer cannot sign it on chain as configured.")
            .detail(format!("`{}`: {reason}", instruction.config_key()))
    };

    let authority = read_vault_authority(settings, rpc, refused)?;
    let grant = authority.granted_authority(instruction.discriminator());
    let Some(signer) = signing
        .instruction_signer(instruction, grant)
        .map_err(refused)?
    else {
        return Err(bad_request(
            "This operation is closed on this deployment and cannot be submitted.",
        )
        .detail(format!(
            "`{}` is granted to nobody, so no signature could authorize it.",
            instruction.config_key()
        )));
    };
    let ttl_minutes = signing
        .window(&signer)
        .ttl_minutes(authority.expiry_window_seconds())
        .map_err(refused)?;

    if let Some(route) = signer.squads_route() {
        let data = read_account_data(rpc, route.multisig)?
            .ok_or_else(|| refused(format!("there is no multisig at {}", route.multisig)))?;
        let multisig = Multisig::decode(&data)
            .map_err(|error| refused(format!("{} {error}", route.multisig)))?;
        check_squad(&route, &multisig, ttl_minutes).map_err(refused)?;
        settings.squads = Some(SquadsContext {
            multisig: route.multisig,
            vault_index: route.vault_index,
            proposer: route.proposer,
            transaction_index: contract::next_transaction_index(&multisig),
            threshold: multisig.threshold,
        });
    }
    if let InstructionSigner::Custody { address, .. } = &signer {
        settings.custody_wallet = Some(*address);
    }
    settings.signer_ttl_minutes = Some(ttl_minutes);
    Ok(signer)
}

fn ensure_durable_nonce(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    payer: &Keypair,
    authority: Pubkey,
    instruction: VaultInstruction,
) -> Result<DurableNonceContext, ApiError> {
    #[cfg(test)]
    if let Some(nonce) = &settings.durable_nonce_for_tests {
        return Ok(nonce.clone());
    }
    contract::ensure_durable_nonce(rpc, payer, authority, settings.vault_address, instruction)
        .map_err(|error| {
            contract_failure(bad_gateway("unable to prepare the durable nonce"), error)
        })
}

/// The vault's authority, answering `refused` when there is none or it does not decode, and
/// 502 when the RPC call fails.
fn read_vault_authority(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    refused: impl Fn(String) -> ApiError,
) -> Result<VaultAuthority, ApiError> {
    #[cfg(test)]
    if let Some(authority) = settings.vault_authority_for_tests {
        return Ok(authority);
    }
    let address = contract::vault_authority_pda(settings, settings.vault_address);
    let data = read_account_data(rpc, address)?
        .ok_or_else(|| refused(format!("there is no vault authority at {address}")))?;
    contract::decode_vault_authority(&data).map_err(|error| refused(format!("{address} {error}")))
}

/// The data of the account at `address`, or `None` when there is none. Unlike `get_account`, a
/// missing account is told apart from an unreachable node, which answers 502.
fn read_account_data(rpc: &RpcClient, address: Pubkey) -> Result<Option<Vec<u8>>, ApiError> {
    Ok(rpc
        .get_multiple_accounts(&[address])
        .map_err(|error| {
            bad_gateway("unable to read the signer's accounts").cause(bff_core::redact_urls(&error))
        })?
        .into_iter()
        .next()
        .flatten()
        .map(|account| account.data))
}

/// The only route by which a contract-layer failure reaches a caller. Two things get through:
/// what [`ContractError::invalid`] said about the request, and the on-chain program's own error.
fn contract_failure(error: ApiError, contract: ContractError) -> ApiError {
    let (public, internal) = contract.into_parts();
    let visible = public.or_else(|| on_chain_reason(&internal));
    match visible {
        Some(reason) => error.detail(reason),
        None => error,
    }
    .cause(internal)
}

fn map_signed_transaction(
    result: Result<SignedCuratorTransaction, ContractError>,
) -> Result<Json<SignedCuratorTransaction>, ApiError> {
    result
        .map(Json)
        .map_err(|error| contract_failure(bad_request("unable to send curator transaction"), error))
}

#[cfg(test)]
mod price_sensitivity_routes {
    use crate::auth::authorize::instruction_for_path;

    fn sensitive(path: &str) -> bool {
        instruction_for_path(path).is_some_and(|instruction| instruction.price_sensitive())
    }

    /// The flag the UI reads comes from the request path, so the mapping from
    /// route to instruction has to hold for the routes that matter — not just the
    /// enum behind it.
    #[test]
    fn price_sensitive_routes_are_flagged() {
        for path in [
            "/api/curator/transactions/proxy/settle-investment/prepare",
            "/api/curator/transactions/proxy/settle-redemption/prepare",
            "/api/curator/transactions/proxy/match-deposit-redemption/prepare",
            "/api/curator/transactions/proxy/price-deposit-snapshot/prepare",
            "/api/curator/transactions/proxy/price-redemption-snapshot/prepare",
        ] {
            assert!(sensitive(path), "{path} should require a fresh price");
        }
    }

    /// Settling from a sealed snapshot prices from `snapshot.vtoken_price`, so a
    /// refresh would cost a transaction and change nothing.
    #[test]
    fn routes_that_do_not_read_the_oracle_are_not_flagged() {
        for path in [
            "/api/curator/transactions/proxy/pause/prepare",
            "/api/curator/transactions/proxy/freeze-vtoken-account/prepare",
            "/api/curator/transactions/proxy/settle-deposit-snapshot/prepare",
            "/api/curator/transactions/proxy/create-deposit-snapshot/prepare",
            "/api/curator/oracle/refresh",
        ] {
            assert!(!sensitive(path), "{path} should not require a refresh");
        }
    }
}

#[cfg(test)]
mod tests {
    use crate::config::CuratorBackendSettings;
    use crate::contract::fixtures::squads_context;
    use crate::contract::PreparedCuratorTransactionStep;
    use rstest::rstest;

    #[rstest]
    fn a_squads_route_reports_where_its_proposal_lives(squads_context: SquadsContext) {
        let mut settings = CuratorContractSettings::for_tests();
        let multisig = Pubkey::new_unique();
        settings.squads = Some(SquadsContext {
            multisig,
            vault_index: 2,
            transaction_index: 41,
            threshold: 3,
            ..squads_context
        });

        let reference = super::squads_proposal_ref(&settings).expect("reported");
        assert_eq!(*reference.multisig, multisig);
        assert_eq!(reference.vault_index, 2);
        assert_eq!(*reference.transaction_index, 41);
        assert_eq!(reference.threshold, 3);
        assert_eq!(
            *reference.proposal,
            proposal_pda(multisig, 41),
            "the caller should not have to re-derive the pda"
        );
    }

    /// Every other signer reports nothing, so the field is absent rather than empty.
    #[test]
    fn a_non_squads_route_reports_no_proposal() {
        let settings = CuratorContractSettings::for_tests();
        assert!(super::squads_proposal_ref(&settings).is_none());
    }

    use super::*;
    use base64::{engine::general_purpose::STANDARD, Engine};
    use serde_json::json;

    #[test]
    fn repairs_created_proposal_accounts_with_configured_vault_program_id() {
        let contract = CuratorBackendSettings::for_tests().contract;
        let investor: Pubkey = "11111111111111111111111111111111"
            .parse()
            .expect("valid investor pubkey");
        let proposal_id = 8_968_726_041_771_170_634_u64;
        let proposal_id_seed = proposal_id.to_le_bytes();
        let wrong_program_id: Pubkey = "11111111111111111111111111111111"
            .parse()
            .expect("valid program id");
        let stale = Pubkey::find_program_address(
            &[
                InvestmentProposal::SEED_PREFIX,
                contract.vault_address.as_ref(),
                investor.as_ref(),
                proposal_id_seed.as_ref(),
            ],
            &wrong_program_id,
        )
        .0
        .to_string();
        let expected = Pubkey::find_program_address(
            &[
                InvestmentProposal::SEED_PREFIX,
                contract.vault_address.as_ref(),
                investor.as_ref(),
                proposal_id_seed.as_ref(),
            ],
            &contract.vault_program_id,
        )
        .0
        .to_string();
        assert_ne!(stale, expected);

        let mut payload = json!({
            "total": 1,
            "items": [{
                "proposal_type": "DEPOSIT",
                "proposal_id": proposal_id,
                "proposal_account": stale,
                "proposalAccount": stale,
                "vault": contract.vault_address.to_string(),
                "investor": investor.to_string()
            }]
        });

        repair_curator_proposal_accounts(&mut payload, &contract);

        assert_eq!(payload["items"][0]["proposal_account"], expected);
        assert_eq!(payload["items"][0]["proposalAccount"], expected);
    }

    #[test]
    fn repairs_signed_redemption_proposal_ids() {
        let contract = CuratorBackendSettings::for_tests().contract;
        let investor: Pubkey = "11111111111111111111111111111111"
            .parse()
            .expect("valid investor pubkey");
        let proposal_id = u64::MAX;
        let proposal_id_seed = proposal_id.to_le_bytes();
        let expected = Pubkey::find_program_address(
            &[
                RedemptionProposal::SEED_PREFIX,
                contract.vault_address.as_ref(),
                investor.as_ref(),
                proposal_id_seed.as_ref(),
            ],
            &contract.vault_program_id,
        )
        .0
        .to_string();
        let mut payload = json!({
            "items": [{
                "proposalType": "REDEMPTION",
                "proposalId": -1,
                "proposal_account": "11111111111111111111111111111111",
                "vault": contract.vault_address.to_string(),
                "investor": investor.to_string()
            }]
        });

        repair_curator_proposal_accounts(&mut payload, &contract);

        assert_eq!(payload["items"][0]["proposal_account"], expected);
    }

    /// A response without it is one the caller signs and the cluster then rejects,
    /// which is exactly what the curator UI's prepare-sign-submit flow would hit.
    #[tokio::test]
    async fn prepared_transactions_come_back_signed_by_the_payer() {
        use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
        use solana_hash::Hash;
        use solana_transaction::Transaction;

        let settings = CuratorBackendSettings::for_tests();
        let payer = settings.contract.payer;
        let nonce_authority = settings.backend_signing.nonce_authority_address();
        let curator = Pubkey::new_unique();
        let state = AppState::for_tests(settings);

        // Shaped like a custody proxy: the payer pays, the nonce authority advances the nonce,
        // and the curator's wallet authorizes.
        let build = |payer: Pubkey| {
            let mut transaction = Transaction::new_with_payer(
                &[Instruction {
                    program_id: Pubkey::new_unique(),
                    accounts: vec![
                        AccountMeta::new_readonly(nonce_authority, true),
                        AccountMeta::new_readonly(curator, true),
                    ],
                    data: vec![1],
                }],
                Some(&payer),
            );
            transaction.message.recent_blockhash = Hash::new_from_array([5u8; 32]);
            transaction
        };
        let prepared = PreparedCuratorTransaction {
            expires_at: None,
            prerequisite: None,
            action: "execute-proxy".to_string(),
            label: "Freeze vToken account".to_string(),
            description: "test".to_string(),
            transaction: build(payer),
            steps: vec![PreparedCuratorTransactionStep {
                label: "step".to_string(),
                description: "test".to_string(),
                transaction: build(payer),
            }],
        };

        let uri = OriginalUri(
            "/api/curator/transactions/proxy/freeze-vtoken-account/prepare"
                .parse()
                .expect("uri"),
        );
        let response =
            map_prepared_transaction(&state, &uri, |_| Ok(prepared)).expect("prepared response");
        assert!(
            !response.0.price_sensitive,
            "freezing an account does not read the oracle",
        );
        let signed_by_payer = |encoded: &str| {
            let bytes = STANDARD.decode(encoded.as_bytes()).expect("base64");
            let transaction: Transaction = bincode::deserialize(&bytes).expect("transaction");
            let slot = transaction
                .message
                .account_keys
                .iter()
                .position(|key| *key == payer)
                .expect("the payer is a required signer");
            (
                transaction.signatures[slot] != Default::default(),
                transaction.signatures[transaction
                    .message
                    .account_keys
                    .iter()
                    .position(|key| *key == curator)
                    .expect("the curator is a required signer")]
                    != Default::default(),
            )
        };

        let (payer_signed, curator_signed) = signed_by_payer(&response.0.transaction);
        assert!(payer_signed, "the payer must have signed");
        assert!(
            !curator_signed,
            "the curator's signature is the caller's to add"
        );
        let (step_payer_signed, _) = signed_by_payer(&response.0.steps[0].transaction);
        assert!(step_payer_signed, "every step must be signed too");
    }
}
