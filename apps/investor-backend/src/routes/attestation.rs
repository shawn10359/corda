//! `POST /v1/attestation/{action}` — produce a compliance attestation.
//!
//! The attestation is Ed25519-signed by the vault's `compliance_authority` and
//! resolved by [`obtain_attestation`]. In every shipped build the only source
//! is the **investor gateway** (`GATEWAY_URL`): it screens the investor with
//! Hypernative and signs with its HSM, and this backend forwards the request
//! and embeds the returned signature.
//!
//! A `test-signer` build signs locally instead — for tests and gateway-less
//! local dev. It uses the key baked in via `TEST_SIGNER_KEYPAIR_PATH`; the feature is never
//! enabled in a CI-built image.
//!
//! Why the message layout lives in Rust:
//!
//! The on-chain `verify_attestation` rebuilds the message via
//! `borsh::to_vec(&ComplianceAttestationMessage::new(...))` and rejects the
//! transaction on any byte mismatch (programs/vault/src/attestation.rs). By
//! depending on the same type here, the layout has one source of truth — adding
//! a field is a compile error, surfaced before deploy. For the gateway path we
//! rebuild the expected bytes and compare against what the gateway signed, so a
//! program-id or layout mismatch fails here with a clear error rather than as
//! an opaque on-chain rejection at submit time.
//!
//! This standalone route and the transaction builder
//! (`routes::transactions`) both call [`obtain_attestation`], so they can never
//! disagree on where an attestation comes from.
//!
//! [`obtain_attestation`] caches by `(request_id, investor, action, amount)`.
//! A call with the same parameters as a prior one reuses that attestation
//! instead of re-fetching as long as it isn't within AttestationCache::REUSE_MARGIN_SECONDS
//! of expiry.

use std::time::{SystemTime, UNIX_EPOCH};
use std::{collections::HashMap, sync::Arc};

use crate::extract::Json;
use anchor_lang::prelude::Pubkey;
use anchor_lang::AnchorSerialize;
use axum::{
    extract::{Path, State},
    routing::post,
    Router,
};
use serde::{Deserialize, Serialize};
use serde_with::{base64::Base64, serde_as};
use solana_common::json::{Base58Pubkey, LosslessU64};
use tokio::sync::RwLock;
use vault_core::attestation::{
    AttestationAction, AttestationWitness, ComplianceAttestationMessage,
};

use crate::error::InvestorBackendError;
use crate::state::AppState;

pub fn router() -> Router<Arc<AppState>> {
    Router::new().route("/attestation/{action}", post(handler))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AttestationRequest {
    pub investor: Base58Pubkey,
    pub amount_atomic: LosslessU64,
    pub request_id: LosslessU64,
}

#[serde_as]
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AttestationResponse {
    #[serde_as(as = "Base64")]
    pub message_base64: Vec<u8>,
    #[serde_as(as = "Base64")]
    pub signature_base64: [u8; 64],
    #[serde_as(as = "Base64")]
    pub signer_public_key_base64: [u8; 32],
    pub attestation: WitnessResponse,
}

#[serde_as]
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct WitnessResponse {
    pub expires_at: i64,
    #[serde_as(as = "Base64")]
    pub nonce_base64: [u8; 32],
}

/// A signed compliance attestation, source-agnostic. Callers turn this into
/// either the JSON response above or the Ed25519 sigverify instruction embedded
/// in a proposal transaction (`routes::transactions`).
#[derive(Clone)]
pub(crate) struct SignedAttestation {
    /// Borsh bytes of the `ComplianceAttestationMessage` that was signed.
    pub message: Vec<u8>,
    pub signature: [u8; 64],
    pub signer: Pubkey,
    /// `expires_at` + `nonce`, echoed into the proposal instruction so the
    /// on-chain verifier can rebuild and match the signed bytes.
    pub witness: AttestationWitness,
}

/// Cache signed attestations for reuse for the same logical request
/// as long as the attestation has not expired.
pub(crate) struct AttestationCache {
    entries: RwLock<HashMap<(u64, Pubkey, u8, u64), SignedAttestation>>,
}

impl AttestationCache {
    /// Minimum remaining validity required to serve a cached attestation.
    /// On a durable nonce the attestation is the only bound on the transaction,
    /// so this is the shortest window a custodial approval policy gets.
    const REUSE_MARGIN_SECONDS: i64 = 30 * 60;

    pub fn new() -> Self {
        Self {
            entries: RwLock::new(HashMap::new()),
        }
    }

    fn is_entry_usable(entry: &SignedAttestation, now: i64) -> bool {
        entry.witness.expires_at > now + Self::REUSE_MARGIN_SECONDS
    }

    async fn get_if_valid(
        &self,
        request_id: u64,
        investor: Pubkey,
        action: AttestationAction,
        amount: u64,
        now: i64,
    ) -> Option<SignedAttestation> {
        self.entries
            .read()
            .await
            .get(&(request_id, investor, action as u8, amount))
            .filter(|s| Self::is_entry_usable(s, now))
            .cloned()
    }

    async fn insert(
        &self,
        request_id: u64,
        investor: Pubkey,
        action: AttestationAction,
        amount: u64,
        signed: SignedAttestation,
        now: i64,
    ) {
        let mut entries = self.entries.write().await;
        entries.insert((request_id, investor, action as u8, amount), signed);
        // Do a cheap pass to clear out any attestations that are expired or too close to expiry
        // to be reused.
        entries.retain(|_, s| Self::is_entry_usable(s, now));
    }
}

async fn handler(
    Path(action): Path<String>,
    State(state): State<Arc<AppState>>,
    Json(body): Json<AttestationRequest>,
) -> Result<Json<AttestationResponse>, InvestorBackendError> {
    let action = parse_action(&action)?;
    let investor = *body.investor;
    let amount_atomic = *body.amount_atomic;
    let request_id = *body.request_id;

    let program_id = state.config.vault_program_id;

    let signed = obtain_attestation(
        &state,
        program_id,
        state.config.vault_id,
        investor,
        action,
        amount_atomic,
        request_id,
    )
    .await?;

    Ok(Json(AttestationResponse {
        message_base64: signed.message,
        signature_base64: signed.signature,
        signer_public_key_base64: signed.signer.to_bytes(),
        attestation: WitnessResponse {
            expires_at: signed.witness.expires_at,
            nonce_base64: signed.witness.nonce,
        },
    }))
}

/// Resolve a compliance attestation for `(investor, action, amount, request_id)`
/// against the vault identified by `vault_id`. Both paths derive the vault PDA
/// from `vault_id` + `program_id` themselves. A default build fetches it from
/// the gateway (screening + HSM signing); a `test-signer` build signs locally.
pub(crate) async fn obtain_attestation(
    state: &AppState,
    program_id: Pubkey,
    vault_id: u64,
    investor: Pubkey,
    action: AttestationAction,
    amount: u64,
    request_id: u64,
) -> Result<SignedAttestation, InvestorBackendError> {
    let now = current_unix_seconds()? as i64;
    let cached_signed = state
        .attestation_cache
        .get_if_valid(request_id, investor, action, amount, now)
        .await;
    if let Some(cached_signed) = cached_signed {
        tracing::debug!(%investor, "returning cached attestation");
        return Ok(cached_signed);
    }

    let signed = fetch_attestation(
        state, program_id, vault_id, investor, action, amount, request_id,
    )
    .await?;
    state
        .attestation_cache
        .insert(request_id, investor, action, amount, signed.clone(), now)
        .await;
    Ok(signed)
}

async fn fetch_attestation(
    state: &AppState,
    program_id: Pubkey,
    vault_id: u64,
    investor: Pubkey,
    action: AttestationAction,
    amount: u64,
    request_id: u64,
) -> Result<SignedAttestation, InvestorBackendError> {
    #[cfg(not(feature = "test-signer"))]
    {
        tracing::debug!(%investor, "fetching attestation from gateway");
        gateway::attest(
            &state.gateway,
            vault_id,
            program_id,
            investor,
            action,
            amount,
            request_id,
        )
        .await
    }
    #[cfg(feature = "test-signer")]
    {
        tracing::debug!(%investor, "signing attestation locally (test-signer)");
        test_signer::sign(
            state.attestation_signer(),
            program_id,
            vault_id,
            investor,
            action,
            amount,
            request_id,
        )
    }
}

fn current_unix_seconds() -> Result<u64, InvestorBackendError> {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_secs())
        .map_err(|err| InvestorBackendError::AttestationSign(format!("clock: {err}")))
}

/// Gateway attestation path, compiled only into a gateway-backed build (the
/// default). Consolidates the gateway request/response shapes and the HTTP call
/// so the rest of the module stays gate-free, mirroring [`test_signer`]. Fetches
/// the attestation from the investor gateway and validates it against the bytes
/// the on-chain verifier will reconstruct.
#[cfg(not(feature = "test-signer"))]
mod gateway {
    use super::{serialize_message, SignedAttestation};
    use crate::error::InvestorBackendError;
    use crate::state::GatewayClient;
    use anchor_lang::prelude::Pubkey;
    use program_clients::vault::vault_pda;
    use serde::{Deserialize, Serialize};
    use serde_with::{base64::Base64, serde_as};
    use solana_common::json::{Base58Pubkey, LosslessU64};
    use vault_core::attestation::{AttestationAction, AttestationWitness};

    pub(crate) async fn attest(
        gateway: &GatewayClient,
        vault_id: u64,
        program_id: Pubkey,
        investor: Pubkey,
        action: AttestationAction,
        amount: u64,
        request_id: u64,
    ) -> Result<SignedAttestation, InvestorBackendError> {
        let url = format!(
            "{}/api/attestation/{}",
            gateway.base_url,
            action_path(action)
        );
        // Send the numeric vault id; the gateway derives the vault PDA itself.
        let request = GatewayAttestationRequest {
            vault_id: vault_id.into(),
            investor: investor.into(),
            amount_atomic: amount.into(),
            request_id: request_id.into(),
        };

        let response = gateway
            .http
            .post(&url)
            .json(&request)
            .send()
            .await
            .map_err(|err| InvestorBackendError::GatewayUpstream(format!("send: {err}")))?;

        let status = response.status();
        if status == reqwest::StatusCode::FORBIDDEN {
            // Screening rejection — surface the gateway's reason to the client.
            let message = response
                .json::<GatewayMessageBody>()
                .await
                .map(|body| body.message)
                .unwrap_or_else(|_| "investor address did not pass screening".to_string());
            return Err(InvestorBackendError::ScreeningBlocked(message));
        }
        if !status.is_success() {
            let body = response.text().await.unwrap_or_default();
            return Err(InvestorBackendError::GatewayUpstream(format!(
                "http {status}: {body}"
            )));
        }

        let payload = response
            .json::<GatewayAttestationResponse>()
            .await
            .map_err(|err| {
                InvestorBackendError::GatewayUpstream(format!("decode response: {err}"))
            })?
            .attestation;

        let GatewayAttestationPayload {
            message,
            signature,
            signer,
            expires_at,
            nonce,
        } = payload;
        let witness = AttestationWitness { expires_at, nonce };

        // The on-chain verifier rebuilds the message from the proposal
        // instruction context (program, vault, investor, action, amount,
        // request_id) plus this witness and byte-compares. Rebuild it here so a
        // gateway/vault program-id or layout mismatch fails now, with a clear
        // error, instead of as an opaque on-chain rejection after the user has
        // signed. The vault PDA is derived the same way the gateway derives it.
        let vault = vault_pda(program_id, vault_id);
        let expected = serialize_message(
            program_id, vault, investor, action, amount, request_id, witness,
        )?;
        if expected != message {
            return Err(InvestorBackendError::GatewayUpstream(
                "gateway attestation message does not match expected layout/params".into(),
            ));
        }

        Ok(SignedAttestation {
            message,
            signature,
            signer: *signer,
            witness,
        })
    }

    fn action_path(action: AttestationAction) -> &'static str {
        match action {
            AttestationAction::Investment => "investment",
            AttestationAction::Redemption => "redemption",
        }
    }

    /// Gateway request body. Carries the numeric `vaultId` — the gateway derives
    /// the vault PDA from it. `programId` is likewise omitted: the gateway uses
    /// its own configured vault program id, which must equal this backend's (the
    /// rebuild check in [`attest`] enforces the match).
    #[derive(Debug, Serialize)]
    #[serde(rename_all = "camelCase")]
    struct GatewayAttestationRequest {
        vault_id: LosslessU64,
        investor: Base58Pubkey,
        amount_atomic: LosslessU64,
        request_id: LosslessU64,
    }

    #[derive(Debug, Deserialize)]
    struct GatewayAttestationResponse {
        attestation: GatewayAttestationPayload,
    }

    #[serde_as]
    #[derive(Debug, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct GatewayAttestationPayload {
        #[serde_as(as = "Base64")]
        message: Vec<u8>,
        #[serde_as(as = "Base64")]
        signature: [u8; 64],
        signer: Base58Pubkey,
        expires_at: i64,
        #[serde_as(as = "Base64")]
        nonce: [u8; 32],
    }

    /// Shared shape of the gateway's blocked/error bodies — only the
    /// human-readable reason is needed here.
    #[derive(Debug, Deserialize)]
    struct GatewayMessageBody {
        message: String,
    }
}

/// Dev/test-only local attestation signing, gated behind `test-signer` and
/// never compiled into a shipped image. Consolidates every local-signing
/// import and helper so the rest of the module stays gate-free. Signs with the
/// key held in [`crate::state`] (loaded from `TEST_SIGNER_KEYPAIR_PATH`, or a
/// throwaway when unset).
#[cfg(feature = "test-signer")]
mod test_signer {
    use super::{current_unix_seconds, serialize_message, SignedAttestation};
    use crate::error::InvestorBackendError;
    use anchor_lang::prelude::Pubkey;
    use program_clients::vault::vault_pda;
    use rand::Rng;
    use solana_keypair::Keypair;
    use solana_signer::Signer;
    use vault_core::attestation::{AttestationAction, AttestationWitness};

    /// Attestation TTL (the gateway sets its own). Matches the gateway's window
    /// so retry behaviour stays consistent.
    const TTL_SECONDS: u64 = 60 * 60;

    /// Sign locally with a fresh nonce + TTL. Derives the vault PDA from
    /// `vault_id` + `program_id`, mirroring the gateway path.
    pub(crate) fn sign(
        signer: &Keypair,
        program_id: Pubkey,
        vault_id: u64,
        investor: Pubkey,
        action: AttestationAction,
        amount: u64,
        request_id: u64,
    ) -> Result<SignedAttestation, InvestorBackendError> {
        let vault = vault_pda(program_id, vault_id);
        let now = current_unix_seconds()?;
        let mut nonce = [0u8; 32];
        rand::rng().fill_bytes(&mut nonce);
        let witness = AttestationWitness {
            expires_at: (now + TTL_SECONDS) as i64,
            nonce,
        };

        let message = serialize_message(
            program_id, vault, investor, action, amount, request_id, witness,
        )?;
        let signature: [u8; 64] = signer
            .try_sign_message(&message)
            .map_err(|err| InvestorBackendError::AttestationSign(format!("ed25519 sign: {err}")))?
            .as_ref()
            .try_into()
            .map_err(|_| {
                InvestorBackendError::AttestationSign("signature is not 64 bytes".into())
            })?;

        Ok(SignedAttestation {
            message,
            signature,
            signer: signer.pubkey(),
            witness,
        })
    }
}

/// Borsh-serialize the attestation message. Anchor's `AnchorSerialize` is borsh
/// under the hood — the exact bytes the on-chain verifier rebuilds against.
fn serialize_message(
    program_id: Pubkey,
    vault: Pubkey,
    investor: Pubkey,
    action: AttestationAction,
    amount: u64,
    request_id: u64,
    witness: AttestationWitness,
) -> Result<Vec<u8>, InvestorBackendError> {
    let message = ComplianceAttestationMessage::new(
        program_id, vault, investor, action, amount, request_id, witness,
    );
    let mut bytes = Vec::with_capacity(184);
    message
        .serialize(&mut bytes)
        .map_err(|err| InvestorBackendError::AttestationSign(format!("borsh serialise: {err}")))?;
    Ok(bytes)
}

fn parse_action(raw: &str) -> Result<AttestationAction, InvestorBackendError> {
    match raw {
        "investment" => Ok(AttestationAction::Investment),
        "redemption" => Ok(AttestationAction::Redemption),
        other => Err(InvestorBackendError::BadRequest(format!(
            "unknown action `{other}` (expected `investment` | `redemption`)"
        ))),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use anchor_lang::AnchorDeserialize;
    use program_clients::vault::vault_pda;

    #[test]
    fn parse_action_recognises_known_kinds() {
        assert!(matches!(
            parse_action("investment"),
            Ok(AttestationAction::Investment)
        ));
        assert!(matches!(
            parse_action("redemption"),
            Ok(AttestationAction::Redemption)
        ));
    }

    #[test]
    fn parse_action_rejects_unknown() {
        assert!(matches!(
            parse_action("bogus"),
            Err(InvestorBackendError::BadRequest(_))
        ));
    }

    /// The byte-layout invariant this crate exists to enforce: if anyone
    /// reorders `ComplianceAttestationMessage`'s fields without updating both
    /// the on-chain verifier and this crate, the deserialise below trips. The
    /// gateway path's rebuild check depends on this exact layout too, so this
    /// guards both and is compiled in every build.
    #[test]
    fn message_round_trips_through_borsh() {
        let program_id = Pubkey::new_unique();
        let investor = Pubkey::new_unique();
        let vault = vault_pda(program_id, 42);
        let witness = AttestationWitness {
            expires_at: 1_700_000_000,
            nonce: [9u8; 32],
        };

        let bytes = serialize_message(
            program_id,
            vault,
            investor,
            AttestationAction::Investment,
            1_000_000,
            17,
            witness,
        )
        .expect("serialise succeeds");

        let decoded = ComplianceAttestationMessage::deserialize(&mut bytes.as_slice()).unwrap();
        assert_eq!(decoded.program_id, program_id);
        assert_eq!(decoded.vault, vault);
        assert_eq!(decoded.investor, investor);
        assert_eq!(decoded.action, AttestationAction::Investment);
        assert_eq!(decoded.amount, 1_000_000);
        assert_eq!(decoded.request_id, 17);
        assert_eq!(decoded.witness, witness);
    }

    /// End-to-end local signing → verification, mirroring what the on-chain
    /// ed25519 sigverify instruction does. Only compiled with the local signer.
    #[cfg(feature = "test-signer")]
    #[test]
    fn local_signature_verifies_against_signer_pubkey() {
        use solana_keypair::Keypair;
        use solana_signature::Signature;
        use solana_signer::Signer;

        let signer = Keypair::new();
        let program_id = Pubkey::new_unique();

        let signed = test_signer::sign(
            &signer,
            program_id,
            42,
            Pubkey::new_unique(),
            AttestationAction::Investment,
            10,
            1,
        )
        .expect("sign succeeds");

        assert_eq!(signed.signer, signer.pubkey());
        let signature =
            Signature::try_from(signed.signature.as_slice()).expect("64-byte signature");
        assert!(
            signature.verify(&signed.signer.to_bytes(), &signed.message),
            "signature must verify"
        );
    }

    fn cached_attestation(expires_at: i64) -> SignedAttestation {
        SignedAttestation {
            message: vec![1, 2, 3],
            signature: [0u8; 64],
            signer: Pubkey::new_unique(),
            witness: AttestationWitness {
                expires_at,
                nonce: [0u8; 32],
            },
        }
    }

    #[tokio::test]
    async fn attestation_cache_hits_well_within_ttl() {
        let cache = AttestationCache::new();
        let now = 1_000;
        let investor = Pubkey::new_unique();
        let signed = cached_attestation(now + 3600);
        cache
            .insert(
                7,
                investor,
                AttestationAction::Investment,
                500,
                signed.clone(),
                now,
            )
            .await;

        let hit = cache
            .get_if_valid(7, investor, AttestationAction::Investment, 500, now)
            .await
            .expect("expected cache hit");
        assert_eq!(hit.signature, signed.signature);
        assert_eq!(hit.witness, signed.witness);
    }

    #[tokio::test]
    async fn attestation_cache_misses_within_the_reuse_margin_of_expiry() {
        let cache = AttestationCache::new();
        let now = 1_000;
        let investor = Pubkey::new_unique();
        let expires_at = now + AttestationCache::REUSE_MARGIN_SECONDS;
        cache
            .insert(
                7,
                investor,
                AttestationAction::Investment,
                500,
                cached_attestation(expires_at),
                now,
            )
            .await;

        assert!(cache
            .get_if_valid(7, investor, AttestationAction::Investment, 500, now)
            .await
            .is_none());
    }

    /// `insert` doubles as the cache's only eviction point. A stale entry left
    /// behind by an earlier request should not survive a later, unrelated insert.
    #[tokio::test]
    async fn attestation_cache_evicts_unusable_entries_on_insert() {
        let cache = AttestationCache::new();
        let now = 1_000;
        let investor = Pubkey::new_unique();
        cache
            .insert(
                1,
                investor,
                AttestationAction::Investment,
                500,
                cached_attestation(now + 1),
                now,
            )
            .await;
        cache
            .insert(
                2,
                investor,
                AttestationAction::Investment,
                500,
                cached_attestation(now + 3600),
                now,
            )
            .await;

        let entries = cache.entries.read().await;
        assert!(
            !entries.contains_key(&(1, investor, AttestationAction::Investment as u8, 500)),
            "stale entry should have been evicted"
        );
        assert!(entries.contains_key(&(2, investor, AttestationAction::Investment as u8, 500)));
    }
}
