//! Inbound KYC / wallet webhooks that drive on-chain vault whitelisting.
//!
//! Both endpoints resolve a Privy DID to its linked Solana wallets and whitelist
//! them for the relevant vault(s), so both orderings end up whitelisted:
//!   * **KYC then add-wallet**: the Sumsub webhook (`externalUserId = {did}-{vault}`,
//!     or `{did}-company-{vault}` for a business) records the grant in the investor
//!     records database and whitelists the DID's current wallets for that vault.
//!   * **add-wallet then KYC**: the wallet-link event whitelists the DID's wallets
//!     for every vault with active access recorded (none -> no-op until a Sumsub
//!     approval records the first vault).
//!   * **wallet unlinked**: `user.unlinked_account` drops that wallet from every
//!     vault the DID holds active access to, unless another investor holds the
//!     wallet now. The access itself stays: the investor's review is unchanged.
//!
//! Multi-vault: the target vault comes from the Sumsub `externalUserId`, not a
//! single configured vault. Every request's raw body is HMAC-verified before it
//! is parsed. Processing is synchronous; a non-2xx makes the provider retry,
//! which is safe because every write is idempotent and handling is serialized
//! per DID (`AppState::lock_did`).

use anchor_lang::prelude::Pubkey;
use axum::{body::Bytes, extract::State, http::HeaderMap, Json};
use bff_core::Secret;
use investor_records::{AuditActor, Did, RecordsError, SolanaPubkey};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};

use crate::{
    contract::{
        execute_add_to_vtoken_whitelist_transaction,
        execute_remove_from_vtoken_whitelist_transaction, BackendAddToVtokenWhitelistRequest,
        BackendRemoveFromVtokenWhitelistRequest, VtokenWhitelist,
    },
    error::{self, ApiError},
    privy::PrivyApiClient,
    state::AppState,
    sumsub::SumsubWebhookPayload,
    webhook_sig,
};

const COMPANY_MARKER_SUFFIX: &str = "-company";

/// Every `externalUserId` this backend issues starts with the investor's Privy DID.
const PRIVY_DID_PREFIX: &str = "did:privy:";

const UNLINKED_ACCOUNT: &str = "user.unlinked_account";

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WebhookResponse {
    pub received: bool,
    /// Wallet×vault pairs newly whitelisted on-chain by this call.
    pub whitelisted: usize,
    /// Wallet×vault pairs already whitelisted (idempotent no-ops).
    pub already_whitelisted: usize,
    /// Wallet×vault pairs removed from the whitelist by this call.
    #[serde(default)]
    pub revoked: usize,
    /// Wallet×vault pairs that were not whitelisted anyway (idempotent no-ops).
    #[serde(default)]
    pub already_revoked: usize,
}

impl WebhookResponse {
    fn acked() -> Json<Self> {
        Json(Self {
            received: true,
            whitelisted: 0,
            already_whitelisted: 0,
            revoked: 0,
            already_revoked: 0,
        })
    }

    fn from_counts((whitelisted, already_whitelisted): (usize, usize)) -> Json<Self> {
        Json(Self {
            received: true,
            whitelisted,
            already_whitelisted,
            revoked: 0,
            already_revoked: 0,
        })
    }

    fn from_revoked_counts((revoked, already_revoked): (usize, usize)) -> Json<Self> {
        Json(Self {
            received: true,
            whitelisted: 0,
            already_whitelisted: 0,
            revoked,
            already_revoked,
        })
    }
}

/// What a wallet grant record says caused it.
#[derive(Clone, Copy)]
enum WalletGrantTrigger<'a> {
    SumsubReview,
    PrivyEvent { event_type: &'a str },
}

impl WalletGrantTrigger<'_> {
    fn details(self, on_chain: &str) -> Value {
        match self {
            Self::SumsubReview => json!({ "trigger": "sumsub_review", "on_chain": on_chain }),
            Self::PrivyEvent { event_type } => json!({
                "trigger": "privy_event", "event_type": event_type, "on_chain": on_chain,
            }),
        }
    }
}

fn records_unavailable(error: RecordsError) -> ApiError {
    error::service_unavailable("investor records unavailable").cause(format!("{error:?}"))
}

fn records_pubkey(key: &Pubkey) -> SolanaPubkey {
    SolanaPubkey::parse(&key.to_string()).expect("a Pubkey is 32 base58 bytes")
}

fn chain_pubkey(key: &SolanaPubkey) -> Pubkey {
    key.as_str()
        .parse()
        .expect("solana_pubkey is domain-checked base58")
}

/// `POST /api/webhooks/sumsub` — on a completed GREEN review, record vault access
/// for the applicant's DID and whitelist every Solana wallet linked to it for the
/// vault named in `externalUserId`; on any other completed review, take both away.
pub(crate) async fn sumsub_webhook(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<WebhookResponse>, ApiError> {
    let secret = state
        .settings
        .webhooks
        .sumsub_webhook_secret
        .as_ref()
        .map(Secret::reveal)
        .ok_or_else(|| {
            error::service_unavailable("sumsub webhook disabled")
                .cause("INVESTOR_SUMSUB_WEBHOOK_SECRET is not configured")
        })?;

    // Sumsub's default digest algorithm is SHA-1; new secrets should be
    // provisioned as HMAC_SHA256_HEX (enforced in `verify_sumsub_digest`).
    let alg = header_str(&headers, "x-payload-digest-alg").unwrap_or("HMAC_SHA256_HEX");
    let digest = header_str(&headers, "x-payload-digest").ok_or_else(|| {
        error::unauthorized("missing signature").detail("X-Payload-Digest header is required")
    })?;
    webhook_sig::verify_sumsub_digest(secret, alg, digest, &body).map_err(|detail| {
        tracing::warn!(%detail, "rejected sumsub webhook: signature verification failed");
        error::unauthorized("invalid signature").detail("sumsub webhook signature did not verify")
    })?;

    let payload: SumsubWebhookPayload = serde_json::from_slice(&body).map_err(|err| {
        error::bad_request("invalid payload").cause(format!("decode sumsub webhook: {err}"))
    })?;

    if !payload.is_approval() && !payload.is_revocation() {
        tracing::info!(event = %payload.event_type, "sumsub webhook acked without action");
        return Ok(WebhookResponse::acked());
    }

    let Some((did, vault)) = our_applicant(&payload) else {
        return Ok(WebhookResponse::acked());
    };
    let Ok(did) = Did::parse(did) else {
        tracing::info!(
            external_user_id = did,
            event = %payload.event_type,
            "sumsub review for an applicant this backend did not create; acked without action",
        );
        return Ok(WebhookResponse::acked());
    };
    let privy = privy_client(&state)?;
    let _did_guard = state.lock_did(did.as_str()).await;

    // Reported only once the work below succeeds: a failure makes Sumsub retry the
    // webhook, and reporting each attempt would count one review several times.
    let report_review = || {
        if let Some(analytics) = &state.analytics {
            analytics.kyc_reviewed(did.as_str(), &vault, &payload);
        }
    };

    if payload.is_revocation() {
        let answer = payload.review_answer().unwrap_or_default();
        let response = revoke_whitelist(&state, privy, &did, vault, answer).await?;
        report_review();
        return Ok(response);
    }

    let wallets = privy
        .linked_solana_wallets(did.as_str())
        .await
        .map_err(|detail| {
            tracing::warn!(did = did.as_str(), %detail, "failed to fetch linked wallets from Privy");
            error::bad_gateway("privy lookup failed").cause(detail)
        })?;

    // Recorded before the chain work: a crash between the two is healed by the
    // Sumsub retry or the next wallet-link event, whereas chain-first can leave
    // on-chain access nobody recorded once Sumsub stops retrying.
    let outcome = state
        .records
        .grant_vault_access(
            AuditActor::CuratorBackend,
            &did,
            &records_pubkey(&vault),
            json!({ "trigger": "sumsub_review", "review_answer": "GREEN" }),
        )
        .await
        .map_err(records_unavailable)?;
    tracing::info!(did = did.as_str(), %vault, ?outcome, "vault access recorded");

    let counts = whitelist_all(
        &state,
        &did,
        &vault,
        &wallets,
        WalletGrantTrigger::SumsubReview,
    )
    .await?;
    report_review();
    Ok(WebhookResponse::from_counts(counts))
}

/// `POST /api/webhooks/privy` — when a user links a wallet, whitelist their
/// Solana wallets for every vault they hold active access to in the investor
/// records database (recorded by the Sumsub webhook on approval).
pub(crate) async fn privy_webhook(
    State(state): State<AppState>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<Json<WebhookResponse>, ApiError> {
    let secret = state
        .settings
        .webhooks
        .privy_webhook_secret
        .as_ref()
        .map(Secret::reveal)
        .ok_or_else(|| {
            error::service_unavailable("privy webhook disabled")
                .cause("INVESTOR_PRIVY_WEBHOOK_SECRET is not configured")
        })?;

    let svix_id = header_str(&headers, "svix-id").ok_or_else(|| {
        error::unauthorized("missing signature").detail("svix-id header is required")
    })?;
    let svix_ts = header_str(&headers, "svix-timestamp").ok_or_else(|| {
        error::unauthorized("missing signature").detail("svix-timestamp header is required")
    })?;
    let svix_sig = header_str(&headers, "svix-signature").ok_or_else(|| {
        error::unauthorized("missing signature").detail("svix-signature header is required")
    })?;
    webhook_sig::verify_svix_signature(
        secret,
        svix_id,
        svix_ts,
        svix_sig,
        &body,
        webhook_sig::current_unix_time(),
    )
    .map_err(|detail| {
        tracing::warn!(%detail, "rejected privy webhook: signature verification failed");
        error::unauthorized("invalid signature").detail("privy webhook signature did not verify")
    })?;

    let event: PrivyWebhookEvent = serde_json::from_slice(&body).map_err(|err| {
        error::bad_request("invalid payload").cause(format!("decode privy webhook: {err}"))
    })?;

    let Some(did) = event.user_did() else {
        tracing::info!(event = %event.event_type, "privy webhook acked without action (no user DID)");
        return Ok(WebhookResponse::acked());
    };
    let Ok(did) = Did::parse(did) else {
        tracing::info!(
            event = %event.event_type,
            "privy webhook acked without action (user id is not a Privy DID)"
        );
        return Ok(WebhookResponse::acked());
    };
    let privy = privy_client(&state)?;
    let _did_guard = state.lock_did(did.as_str()).await;

    if let Some(wallet) = event.unlinked_solana_wallet() {
        return revoke_unlinked_wallet(&state, privy, &did, wallet).await;
    }

    let vaults = state
        .records
        .active_vaults(&did)
        .await
        .map_err(records_unavailable)?;
    if vaults.is_empty() {
        tracing::info!(
            did = did.as_str(),
            "privy event for a user with no active vault access; skipping"
        );
        return Ok(WebhookResponse::acked());
    }
    let wallets = privy
        .linked_solana_wallets(did.as_str())
        .await
        .map_err(|detail| {
            tracing::warn!(did = did.as_str(), %detail, "failed to fetch Privy user");
            error::bad_gateway("privy lookup failed").cause(detail)
        })?;
    let trigger = WalletGrantTrigger::PrivyEvent {
        event_type: &event.event_type,
    };
    let (mut whitelisted, mut already_whitelisted) = (0, 0);
    for vault in &vaults {
        let (w, a) = whitelist_all(&state, &did, &chain_pubkey(vault), &wallets, trigger).await?;
        whitelisted += w;
        already_whitelisted += a;
    }
    Ok(WebhookResponse::from_counts((
        whitelisted,
        already_whitelisted,
    )))
}

fn privy_client(state: &AppState) -> Result<&PrivyApiClient, ApiError> {
    state.privy.as_ref().ok_or_else(|| {
        error::service_unavailable("privy api disabled").cause("Privy credentials (INVESTOR_PRIVY_APP_ID / INVESTOR_PRIVY_APP_SECRET) are not configured")
    })
}

/// An unlinked wallet loses its entries now. A review only reaches the wallets
/// still linked or recorded, and until one comes whoever holds the key could
/// open proposals under the investor's KYC.
async fn revoke_unlinked_wallet(
    state: &AppState,
    privy: &PrivyApiClient,
    did: &Did,
    wallet: Pubkey,
) -> Result<Json<WebhookResponse>, ApiError> {
    let vaults = state
        .records
        .active_vaults(did)
        .await
        .map_err(records_unavailable)?;
    if vaults.is_empty() {
        tracing::info!(
            did = did.as_str(),
            %wallet,
            "wallet unlinked from a user with no active vault access; skipping"
        );
        return Ok(WebhookResponse::acked());
    }
    // Deliveries can be late or out of order: a wallet linked again since is
    // governed by its own link event.
    let linked = privy
        .linked_solana_wallets(did.as_str())
        .await
        .map_err(|detail| {
            tracing::warn!(did = did.as_str(), %detail, "failed to fetch linked wallets from Privy");
            error::bad_gateway("privy lookup failed").cause(detail)
        })?;
    if linked.contains(&wallet) {
        tracing::info!(did = did.as_str(), %wallet, "unlink event for a wallet linked again; skipping");
        return Ok(WebhookResponse::acked());
    }

    let wallet_key = records_pubkey(&wallet);
    let details = |on_chain: &str| {
        json!({
            "reason": "privy_event",
            "event_type": UNLINKED_ACCOUNT,
            "on_chain": on_chain,
        })
    };
    let (mut revoked, mut already_revoked) = (0, 0);
    let mut still_whitelisted = Vec::new();
    for vault_key in &vaults {
        let vault = chain_pubkey(vault_key);
        let holders: Vec<Did> = state
            .records
            .active_wallet_holders(vault_key, &wallet_key)
            .await
            .map_err(records_unavailable)?
            .into_iter()
            .filter(|holder| holder != did)
            .collect();
        if !holders.is_empty() {
            // The entry is the wallet's, not the user's: a late event for the old
            // owner must not take it from the investor who holds the wallet now.
            tracing::info!(
                did = did.as_str(), %vault, %wallet, ?holders,
                "wallet is held by another investor; leaving its entry",
            );
            let mut kept = details("kept");
            kept["held_by"] = json!(holders.iter().map(Did::as_str).collect::<Vec<_>>());
            state
                .records
                .revoke_wallet_grant(
                    AuditActor::CuratorBackend,
                    did,
                    vault_key,
                    &wallet_key,
                    kept,
                )
                .await
                .map_err(records_unavailable)?;
            continue;
        }
        let outcome = unwhitelist_all(state, did.as_str(), &vault, &[wallet]).await;
        for (wallet, on_chain) in outcome.closed() {
            state
                .records
                .revoke_wallet_grant(
                    AuditActor::CuratorBackend,
                    did,
                    vault_key,
                    &records_pubkey(wallet),
                    details(on_chain),
                )
                .await
                .map_err(records_unavailable)?;
        }
        revoked += outcome.revoked.len();
        already_revoked += outcome.already_revoked.len();
        if !outcome.still_whitelisted.is_empty() {
            still_whitelisted.push(vault);
        }
    }

    if !still_whitelisted.is_empty() {
        // Alert on this: a key the investor no longer holds keeps their access,
        // and the provider's retries are the only thing that will close it.
        tracing::error!(
            did = did.as_str(), %wallet, ?still_whitelisted,
            "unlinked wallet revocation incomplete",
        );
        return Err(
            error::bad_gateway("whitelist revoke incomplete").cause(format!(
                "unlinked wallet {wallet} is still whitelisted for {} vault(s)",
                still_whitelisted.len(),
            )),
        );
    }
    Ok(WebhookResponse::from_revoked_counts((
        revoked,
        already_revoked,
    )))
}

/// Whitelist every wallet for `vault`, idempotently, via the backend operator,
/// recording each wallet's grant once it is on-chain. Multi-vault: clones the
/// contract settings with the target `vault_address`, so it reuses the shared
/// whitelist path for any vault (not just the configured one).
/// Returns (newly whitelisted, already whitelisted). Fails on the first hard
/// error so the provider retries; already-submitted pairs re-run as no-ops.
async fn whitelist_all(
    state: &AppState,
    did: &Did,
    vault: &Pubkey,
    wallets: &[Pubkey],
    trigger: WalletGrantTrigger<'_>,
) -> Result<(usize, usize), ApiError> {
    let mut vault_settings = state.settings.contract.clone();
    vault_settings.vault_address = *vault;
    let vault_key = records_pubkey(vault);

    let mut whitelisted = 0;
    let mut already_whitelisted = 0;
    for wallet in wallets {
        // Screen the wallet (Hypernative, via the gateway's /api/screening)
        // before granting it on-chain access. A flagged wallet is skipped and
        // logged — the investor's KYC/identity state is untouched. A screening
        // transport error fails the webhook so the provider retries, so no
        // wallet is ever whitelisted without a successful screen.
        match state.screening.screen(wallet).await {
            Ok(verdict) if !verdict.allowed => {
                tracing::warn!(
                    did = did.as_str(), %vault, %wallet,
                    recommendation = ?verdict.recommendation,
                    severity = ?verdict.severity,
                    "skipping wallet: did not pass Hypernative screening",
                );
                continue;
            }
            Ok(_) => {}
            Err(detail) => {
                tracing::error!(did = did.as_str(), %vault, %wallet, %detail, "wallet screening failed");
                return Err(error::bad_gateway("wallet screening failed").cause(detail));
            }
        }

        let request = BackendAddToVtokenWhitelistRequest {
            owner_address: (*wallet).into(),
        };
        // Signs with the backend operator (the embedded devnet key when no
        // keypair path is set — see contract::signing). Errors when the entry
        // already exists, which we treat as an idempotent no-op. The operator
        // must hold the RBAC add_to_vtoken_whitelist grant on `vault`.
        let on_chain = match execute_add_to_vtoken_whitelist_transaction(
            &vault_settings,
            &state.settings.backend_signing,
            request,
        ) {
            Ok(tx) => {
                tracing::info!(did = did.as_str(), %vault, %wallet, signature = %tx.signature, "whitelisted wallet");
                whitelisted += 1;
                "whitelisted"
            }
            Err(detail) if detail.to_string().contains("already whitelisted") => {
                already_whitelisted += 1;
                "already_whitelisted"
            }
            Err(detail) => {
                tracing::error!(did = did.as_str(), %vault, %wallet, %detail, "failed to whitelist wallet");
                return Err(error::bad_gateway("whitelist submit failed").cause(detail));
            }
        };

        // Recorded for already-whitelisted wallets too: that is how wallets
        // whitelisted before records existed get a grant row.
        state
            .records
            .record_wallet_grant(
                AuditActor::CuratorBackend,
                did,
                &vault_key,
                &records_pubkey(wallet),
                trigger.details(on_chain),
            )
            .await
            .map_err(records_unavailable)?;
    }
    Ok((whitelisted, already_whitelisted))
}

/// Revoke the applicant's vault access in the records, then drop every wallet
/// linked to them or ever recorded for the vault from the vault's whitelist.
///
/// The whitelist gates proposal creation only, so this stops the investor
/// opening anything new. It does not touch proposals already in flight — those
/// settle on their own, and rejecting them is a curator decision.
async fn revoke_whitelist(
    state: &AppState,
    privy: &PrivyApiClient,
    did: &Did,
    vault: Pubkey,
    review_answer: &str,
) -> Result<Json<WebhookResponse>, ApiError> {
    let vault_key = records_pubkey(&vault);
    state
        .records
        .revoke_vault_access(
            AuditActor::CuratorBackend,
            did,
            &vault_key,
            json!({ "reason": "sumsub_review", "review_answer": review_answer }),
        )
        .await
        .map_err(records_unavailable)?;

    let linked = privy
        .linked_solana_wallets(did.as_str())
        .await
        .map_err(|detail| {
            tracing::warn!(did = did.as_str(), %detail, "failed to fetch linked wallets from Privy");
            error::bad_gateway("privy lookup failed").cause(detail)
        })?;
    let recorded = state
        .records
        .wallet_grants(did, &vault_key)
        .await
        .map_err(records_unavailable)?;
    let mut wallets = linked;
    for wallet in recorded.iter().map(chain_pubkey) {
        if !wallets.contains(&wallet) {
            wallets.push(wallet);
        }
    }

    let outcome = unwhitelist_all(state, did.as_str(), &vault, &wallets).await;

    for (wallet, on_chain) in outcome.closed() {
        state
            .records
            .revoke_wallet_grant(
                AuditActor::CuratorBackend,
                did,
                &vault_key,
                &records_pubkey(wallet),
                json!({ "reason": "sumsub_review", "on_chain": on_chain }),
            )
            .await
            .map_err(records_unavailable)?;
    }

    if !outcome.still_whitelisted.is_empty() {
        // Alert on this: an investor whose review was rejected still holds the
        // access the review was supposed to take away, and the provider's
        // retries are the only thing that will close the rest.
        tracing::error!(
            did = did.as_str(), %vault,
            still_whitelisted = ?outcome.still_whitelisted,
            "kyc revocation incomplete",
        );
        return Err(
            error::bad_gateway("whitelist revoke incomplete").cause(format!(
                "{} of {} wallets still whitelisted for {vault}",
                outcome.still_whitelisted.len(),
                wallets.len(),
            )),
        );
    }

    Ok(WebhookResponse::from_revoked_counts((
        outcome.revoked.len(),
        outcome.already_revoked.len(),
    )))
}

/// What one revocation run managed. Every wallet is attempted, so an entry that
/// cannot be closed does not leave the others open.
#[derive(Default)]
struct RevocationOutcome {
    revoked: Vec<Pubkey>,
    /// Wallets with no entry to close: never whitelisted, or an address
    /// pre-funded before the entry was created, which has none.
    already_revoked: Vec<Pubkey>,
    /// Wallets whose entry is still open, so the investor keeps access.
    still_whitelisted: Vec<Pubkey>,
}

impl RevocationOutcome {
    /// Every wallet without an entry now, and how it got that way.
    fn closed(&self) -> impl Iterator<Item = (&Pubkey, &'static str)> {
        self.revoked.iter().map(|wallet| (wallet, "removed")).chain(
            self.already_revoked
                .iter()
                .map(|wallet| (wallet, "already_absent")),
        )
    }
}

/// Remove every wallet from the vault's whitelist, attempting all of them: one
/// wallet whose entry cannot be closed must not leave the rest of the investor's
/// wallets whitelisted. Unlike whitelisting there is no screening step — taking
/// access away needs no permission from Hypernative.
async fn unwhitelist_all(
    state: &AppState,
    did: &str,
    vault: &Pubkey,
    wallets: &[Pubkey],
) -> RevocationOutcome {
    let mut vault_settings = state.settings.contract.clone();
    vault_settings.vault_address = *vault;

    let mut outcome = RevocationOutcome::default();
    // Opened once for the whole run: every entry address derives from the same
    // vToken mint.
    let whitelist = match VtokenWhitelist::open(&vault_settings) {
        Ok(whitelist) => whitelist,
        Err(detail) => {
            tracing::error!(%did, %vault, %detail, "failed to read the vault's vtoken whitelist");
            outcome.still_whitelisted = wallets.to_vec();
            return outcome;
        }
    };

    for wallet in wallets {
        // Read the entry rather than infer it from a failed removal: an address
        // pre-funded before the entry was created holds a system-owned account
        // the program will not close, and submitting that would fail the run.
        match whitelist.entry_exists(*wallet) {
            Ok(true) => {}
            Ok(false) => {
                outcome.already_revoked.push(*wallet);
                continue;
            }
            Err(detail) => {
                // An unanswered read is not an absent entry.
                tracing::error!(%did, %vault, %wallet, %detail, "failed to read whitelist entry");
                outcome.still_whitelisted.push(*wallet);
                continue;
            }
        }

        let request = BackendRemoveFromVtokenWhitelistRequest {
            owner_address: (*wallet).into(),
        };
        // The operator must hold the RBAC remove_from_vtoken_whitelist grant on
        // `vault`.
        match execute_remove_from_vtoken_whitelist_transaction(
            &vault_settings,
            &state.settings.backend_signing,
            request,
        ) {
            Ok(tx) => {
                tracing::info!(%did, %vault, %wallet, signature = %tx.signature, "revoked wallet from whitelist");
                outcome.revoked.push(*wallet);
            }
            Err(detail) if is_missing_whitelist_entry(&detail.to_string()) => {
                outcome.already_revoked.push(*wallet)
            }
            Err(detail) => {
                tracing::error!(%did, %vault, %wallet, %detail, "failed to revoke wallet from whitelist");
                outcome.still_whitelisted.push(*wallet);
            }
        }
    }
    outcome
}

/// Whether a failed removal had nothing left to remove — the entry was closed
/// between the read above and this submit. Anchor surfaces a closed entry as an
/// account-resolution failure rather than a named error, so this matches on what
/// the chain actually returns. A wrong owner is deliberately not in the list: on
/// this instruction it is as likely to mean a misconfigured vault program id as
/// an address with no entry, and the read already settles that case.
fn is_missing_whitelist_entry(detail: &str) -> bool {
    let detail = detail.to_ascii_lowercase();
    detail.contains("not whitelisted")
        || detail.contains("accountnotinitialized")
        || detail.contains("could not find account")
}

/// The DID and vault a review belongs to, or `None` when it is not ours.
///
/// KYB creates each beneficiary the investor adds as its own applicant with its
/// own review, under an `externalUserId` we never issued and naming no vault.
/// Acked rather than rejected: a 4xx would have Sumsub redeliver for days.
fn our_applicant(payload: &SumsubWebhookPayload) -> Option<(&str, Pubkey)> {
    let external_user_id = payload
        .external_user_id
        .as_deref()
        .filter(|id| !id.is_empty());
    if let Some(resolved) = external_user_id.and_then(parse_external_user_id) {
        return Some(resolved);
    }

    let applicant_type = payload.applicant_type.as_deref().unwrap_or("<unset>");
    match external_user_id {
        // Every id we issue starts with the DID; one that does not is a KYB
        // beneficiary Sumsub created for itself, and is expected noise.
        Some(id) if !issued_by_us(id) => tracing::info!(
            external_user_id = id,
            applicant_type,
            event = %payload.event_type,
            "sumsub review for an applicant this backend did not create; acked without action",
        ),
        // Ours and unparseable is a bug on our side. This log is the only
        // signal for it: a 4xx would have Sumsub redeliver it for days without
        // a retry ever fixing the id.
        other => tracing::warn!(
            external_user_id = other.unwrap_or("<missing>"),
            applicant_type,
            event = %payload.event_type,
            "sumsub review for an applicant we issued has an unusable externalUserId; acked without action",
        ),
    }
    None
}

/// Whether an `externalUserId` is one this backend handed to Sumsub, as opposed
/// to one Sumsub generated for a KYB beneficiary.
fn issued_by_us(external_user_id: &str) -> bool {
    external_user_id.starts_with(PRIVY_DID_PREFIX)
}

/// Split a Sumsub `externalUserId` — `{did}-{vault}`, or `{did}-company-{vault}`
/// for a business — into the DID and the vault. The vault is the segment after
/// the last `-` (a base58 pubkey has none), and a DID is `did:privy:<alnum>` so
/// it can never itself end in `-company`. Lockstep with corda-rr's
/// `sumsubExternalUserId`.
fn parse_external_user_id(external_user_id: &str) -> Option<(&str, Pubkey)> {
    let (head, vault_str) = external_user_id.rsplit_once('-')?;
    let vault = vault_str.parse::<Pubkey>().ok()?;
    let did = head.strip_suffix(COMPANY_MARKER_SUFFIX).unwrap_or(head);
    (!did.is_empty()).then_some((did, vault))
}

fn header_str<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    headers.get(name).and_then(|value| value.to_str().ok())
}

/// Privy webhook envelope. Privy places the user id at `user.id` or (some
/// events) `userId`; `account` names the login method an event is about.
#[derive(Debug, Deserialize)]
struct PrivyWebhookEvent {
    #[serde(rename = "type", default)]
    event_type: String,
    #[serde(default)]
    user: Option<PrivyEventUser>,
    #[serde(default, rename = "userId")]
    user_id: Option<String>,
    #[serde(default)]
    account: Option<PrivyEventAccount>,
}

#[derive(Debug, Deserialize)]
struct PrivyEventUser {
    #[serde(default)]
    id: Option<String>,
}

#[derive(Debug, Deserialize)]
struct PrivyEventAccount {
    #[serde(rename = "type", default)]
    account_type: String,
    #[serde(default)]
    chain_type: Option<String>,
    #[serde(default)]
    address: Option<String>,
}

impl PrivyWebhookEvent {
    fn user_did(&self) -> Option<&str> {
        self.user
            .as_ref()
            .and_then(|user| user.id.as_deref())
            .or(self.user_id.as_deref())
            .filter(|did| !did.is_empty())
    }

    /// The Solana wallet an unlink event took off the user.
    fn unlinked_solana_wallet(&self) -> Option<Pubkey> {
        if self.event_type != UNLINKED_ACCOUNT {
            return None;
        }
        let account = self.account.as_ref()?;
        if account.account_type != "wallet" || account.chain_type.as_deref() != Some("solana") {
            return None;
        }
        account.address.as_deref()?.parse().ok()
    }
}

#[cfg(test)]
mod mocks;
#[cfg(test)]
mod records_tests;

#[cfg(test)]
mod tests {
    use super::mocks::*;
    use super::*;

    fn payload(external_user_id: &str, answer: &str) -> SumsubWebhookPayload {
        serde_json::from_str(&format!(
            r#"{{"type":"applicantReviewed","externalUserId":"{external_user_id}","reviewResult":{{"reviewAnswer":"{answer}"}}}}"#
        ))
        .expect("valid payload")
    }

    #[test]
    fn parse_external_user_id_splits_did_and_vault() {
        let vault = Pubkey::new_unique();
        let did = "did:privy:clabc123def456";
        let external = format!("{did}-{vault}");
        let (parsed_did, parsed_vault) = parse_external_user_id(&external).expect("valid");
        assert_eq!(parsed_did, did);
        assert_eq!(parsed_vault, vault);
    }

    #[test]
    fn parse_external_user_id_strips_the_company_marker() {
        let vault = Pubkey::new_unique();
        let did = "did:privy:clabc123def456";
        let external = format!("{did}-company-{vault}");
        let (parsed_did, parsed_vault) = parse_external_user_id(&external).expect("valid");
        assert_eq!(parsed_did, did);
        assert_eq!(parsed_vault, vault);
    }

    #[test]
    fn parse_external_user_id_rejects_ids_we_did_not_issue() {
        let vault = Pubkey::new_unique();
        for external in [
            "did:privy:clabc".to_string(),              // no '-' at all
            "did:privy:clabc-not-a-pubkey".to_string(), // vault is not base58
            format!("-{vault}"),                        // empty DID
            format!("-company-{vault}"),                // empty DID, company form
        ] {
            assert!(
                parse_external_user_id(&external).is_none(),
                "{external} must not resolve"
            );
        }
    }

    #[test]
    fn a_malformed_id_of_ours_is_told_apart_from_beneficiary_noise() {
        // Both are acked, but only one is a bug on our side; the log level is
        // the only signal, so the classification has to hold.
        assert!(issued_by_us("did:privy:clabc-not-a-pubkey"));
        assert!(!issued_by_us("f4c1a0de-9e2b-4a10-91cc-3b5a7d0e1f22"));
    }

    #[test]
    fn a_beneficiary_review_is_acked_not_rejected() {
        let beneficiary = payload("f4c1a0de-9e2b-4a10-91cc-3b5a7d0e1f22", "RED");
        assert!(
            beneficiary.is_revocation(),
            "precondition: a completed review"
        );
        assert!(
            our_applicant(&beneficiary).is_none(),
            "a beneficiary's review must resolve to no applicant of ours"
        );
    }

    #[test]
    fn a_company_review_resolves_to_the_investors_did() {
        let vault = Pubkey::new_unique();
        let did = "did:privy:clabc123def456";
        let company = payload(&format!("{did}-company-{vault}"), "GREEN");
        let (parsed_did, parsed_vault) = our_applicant(&company).expect("ours");
        assert_eq!(parsed_did, did);
        assert_eq!(parsed_vault, vault);
    }

    #[test]
    fn an_approval_without_an_external_user_id_is_acked() {
        let orphan: SumsubWebhookPayload = serde_json::from_str(
            r#"{"type":"applicantReviewed","reviewResult":{"reviewAnswer":"GREEN"}}"#,
        )
        .expect("valid payload");
        assert!(orphan.is_approval());
        assert!(our_applicant(&orphan).is_none());
    }

    // ── KYC screening gate ───────────────────────────────────────────────────
    // The KYC webhook path (`whitelist_all`) must screen every wallet
    // (Hypernative, via the gateway) before whitelisting it, and must never
    // whitelist a wallet that fails or errors screening. These drive that gate
    // against an in-process mock gateway; both cases short-circuit before the
    // on-chain whitelist, so no validator/RPC is needed.
    use std::sync::atomic::Ordering;

    use crate::{config::CuratorBackendSettings, state::AppState};

    fn privy_event(json: &str) -> PrivyWebhookEvent {
        serde_json::from_str(json).expect("valid event")
    }

    #[test]
    fn an_unlinked_solana_wallet_is_read_from_the_event() {
        let wallet = Pubkey::new_unique();
        let account = format!(r#"{{"type":"wallet","chain_type":"solana","address":"{wallet}"}}"#);

        let unlinked = privy_event(&format!(
            r#"{{"type":"user.unlinked_account","user":{{"id":"did:privy:a"}},"account":{account}}}"#
        ));
        assert_eq!(unlinked.user_did(), Some("did:privy:a"));
        assert_eq!(unlinked.unlinked_solana_wallet(), Some(wallet));

        let linked = privy_event(&format!(
            r#"{{"type":"user.linked_account","user":{{"id":"did:privy:a"}},"account":{account}}}"#
        ));
        assert_eq!(linked.unlinked_solana_wallet(), None);

        let ethereum = privy_event(
            r#"{"type":"user.unlinked_account","user":{"id":"did:privy:a"},"account":{"type":"wallet","chain_type":"ethereum","address":"0xabc"}}"#,
        );
        assert_eq!(ethereum.unlinked_solana_wallet(), None);
    }

    fn state_with_gateway(base_url: String) -> AppState {
        let mut settings = CuratorBackendSettings::for_tests();
        settings.webhooks.screening_gateway_url = base_url;
        AppState::for_tests(settings)
    }

    #[tokio::test]
    async fn whitelist_all_screens_and_skips_flagged_wallet() {
        let (base_url, hits) = spawn_mock_gateway(Some(false)).await;
        let state = state_with_gateway(base_url);
        let counts = whitelist_all(
            &state,
            &Did::parse("did:privy:test").unwrap(),
            &Pubkey::new_unique(),
            &[Pubkey::new_unique()],
            WalletGrantTrigger::SumsubReview,
        )
        .await
        .expect("a flagged wallet is skipped, not a hard error");

        assert_eq!(counts, (0, 0), "flagged wallet must not be whitelisted");
        assert_eq!(
            hits.load(Ordering::SeqCst),
            1,
            "the wallet must be screened during KYC before any whitelist"
        );
    }

    #[tokio::test]
    async fn whitelist_all_fails_closed_when_screening_errors() {
        let (base_url, hits) = spawn_mock_gateway(None).await;
        let state = state_with_gateway(base_url);
        let result = whitelist_all(
            &state,
            &Did::parse("did:privy:test").unwrap(),
            &Pubkey::new_unique(),
            &[Pubkey::new_unique()],
            WalletGrantTrigger::SumsubReview,
        )
        .await;

        assert!(
            result.is_err(),
            "a screening transport error must fail closed — never whitelist unscreened"
        );
        assert_eq!(
            hits.load(Ordering::SeqCst),
            1,
            "screening must be attempted"
        );
    }

    // ── KYC revocation (CORDASC-14) ──────────────────────────────────────────
    // A rejected review has to cost the investor every wallet. This drives
    // `unwhitelist_all` against a mock Solana RPC, so no validator is needed.
    // The RPC client blocks, which a current-thread runtime refuses, hence the
    // flavor on the test.

    /// CORDASC-14: an investor who pre-funds a second wallet's entry address
    /// leaves a system-owned account where the entry would be, and the program
    /// will not close that. One such wallet used to abort the whole revocation
    /// on the first wallet it reached, so every wallet has to be attempted.
    #[tokio::test(flavor = "multi_thread")]
    async fn revocation_attempts_every_wallet_past_one_it_cannot_close() {
        let mut settings = CuratorBackendSettings::for_tests();
        let vault = settings.contract.vault_address;
        let vault_program = settings.contract.vault_program_id;
        let vtoken_mint = Pubkey::new_unique();

        // In the researcher's "blocker first" order: the wallet whose removal
        // fails comes before the two the run must still get to.
        let whitelisted = Pubkey::new_unique();
        let blocked = Pubkey::new_unique();
        let never_whitelisted = Pubkey::new_unique();

        // No vault_authority account is served, so the one real removal fails
        // when the rent destination is read.
        let (rpc_url, _chain) = spawn_mock_rpc(vec![
            (vault, vault_account(vault_program, vtoken_mint)),
            (
                entry_pda(vault_program, vtoken_mint, whitelisted),
                whitelist_entry(vault_program),
            ),
            (entry_pda(vault_program, vtoken_mint, blocked), pre_funded()),
        ])
        .await;
        settings.contract.internal_rpc_url = rpc_url.into();
        let state = AppState::for_tests(settings);

        let outcome = unwhitelist_all(
            &state,
            "did:privy:test",
            &vault,
            &[whitelisted, blocked, never_whitelisted],
        )
        .await;

        assert_eq!(
            outcome.still_whitelisted,
            vec![whitelisted],
            "only the wallet holding a real entry is left to close"
        );
        assert_eq!(
            outcome.already_revoked.len(),
            2,
            "a pre-funded address and an address with no entry each have nothing to close"
        );
        assert_eq!(outcome.revoked.len(), 0);
    }
}
