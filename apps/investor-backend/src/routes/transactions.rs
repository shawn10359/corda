//! `POST /v1/transactions/{deposit,redemption}/build`
//!
//! Builds investor proposal transactions on the Rust backend. The browser remains
//! the owner signer: it receives the serialized transaction, asks Privy/the
//! connected wallet to sign it, then submits the signed bytes to its public RPC
//! endpoint.
//!
//! The protocol payer pays the fee and the proposal PDA's rent, so what comes back
//! already carries its signature and awaits only the investor's. A wallet that
//! replaces the transaction rather than adding to it drops that signature; the
//! browser has to merge, as `apps/corda-rr/src/lib/chain/vault-writes.ts` does.

use std::sync::Arc;

use crate::extract::Json;
use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    system_program,
};
use anchor_lang::{AccountDeserialize, AnchorSerialize};
use axum::{extract::State, http::HeaderMap, routing::post, Router};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use bff_core::redact_urls;
use investor_records::{
    Did, EntitySignatory, InvestorRecords, KycSubjectType, NewRedemptionAcceptance,
    NewSubscriptionSignature, RequestGuard, SolanaPubkey, TypedName,
};
use program_clients::oracle_wrapper::accounts::PriceFeed;
use program_clients::vault;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use solana_commitment_config::CommitmentConfig;
use solana_common::json::{Base58Pubkey, LosslessU64};
use solana_keypair::{Keypair, Signer};
use solana_message::v1::MAX_TRANSACTION_SIZE;
use solana_message::VersionedMessage;
use solana_rpc_client::nonblocking::rpc_client::RpcClient;
use solana_signer::null_signer::NullSigner;
use solana_transaction::versioned::VersionedTransaction;
use spl_associated_token_account::get_associated_token_address_with_program_id;
use spl_token::solana_program::program_pack::Pack;
use spl_token::state::Account as TokenAccount;
use vault_core::attestation::{ed25519_ix_from_parts, AttestationAction, AttestationWitness};
use vault_core::constants::PRICE_PRECISION;
use vault_core::state::{InvestmentProposal, RedemptionProposal, Vault, VaultWhitelistEntry};

use crate::error::InvestorBackendError;
use crate::nonce::{ensure_investor_nonce, InvestorNonce};
use crate::routes::agreements::{authenticate, fetch_user};
use crate::routes::attestation::obtain_attestation;
use crate::routes::vault::fetch_vault;
use crate::state::{AppState, PrivyClient};

const DEPOSIT_DISCRIMINATOR: u8 = 9;
const REDEMPTION_DISCRIMINATOR: u8 = 20;

/// One revision of the offering documents a deposit must acknowledge.
struct DocumentSet {
    id: &'static str,
    documents: &'static [(&'static str, &'static str)],
}

/// The document sets a deposit can be gated on; the last is current.
///
/// Acknowledgements are recorded against `id`, so give a revised set a new id rather
/// than reusing one.
///
/// The current set is the single source of truth for the request gate, and must
/// mirror `REQUIRED_DOCUMENTS` in the web app.
const DOCUMENT_SETS: &[DocumentSet] = &[DocumentSet {
    id: "2026-10-26",
    documents: &[
        ("offering-memorandum", "2026-09-10"),
        ("pricing-supplement", "2026-09-10"),
        ("subscription-agreement", "2026-10-26"),
        ("tokenized-loan-note", "2026-10-26"),
    ],
}];

/// `current_set` indexes the last entry, so an empty registry would panic on
/// every deposit. Caught at compile time instead.
const _: () = assert!(
    !DOCUMENT_SETS.is_empty(),
    "DOCUMENT_SETS must always name at least the current set"
);

/// The set a deposit must acknowledge today.
fn current_set() -> &'static DocumentSet {
    &DOCUMENT_SETS[DOCUMENT_SETS.len() - 1]
}

/// Version of the signing sentences the investor types under, the entity block included; mirrored
/// by `SUBSCRIPTION_WORDING_VERSION` in apps/corda-rr/src/lib/legal-documents.ts.
pub const SUBSCRIPTION_WORDING_VERSION: &str = "2026-11-13";

/// Mirrored by `REDEMPTION_WORDING_VERSION` in apps/corda-rr/src/lib/legal-documents.ts.
pub const REDEMPTION_WORDING_VERSION: &str = "2026-11-12";

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/transactions/deposit/build", post(build_deposit))
        .route("/transactions/redemption/build", post(build_redemption))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BuildTransactionRequest {
    pub investor: Base58Pubkey,
    pub amount_atomic: LosslessU64,
    #[serde(default)]
    pub document_acknowledgements: Vec<DepositDocumentAcknowledgement>,
    pub typed_name: Option<String>,
    pub investor_name: Option<String>,
    pub signatory_title: Option<String>,
    pub authority_confirmed: Option<bool>,
    pub redemption_wording_version: Option<String>,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DepositDocumentAcknowledgement {
    pub document: String,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct BuiltInvestorTransactionResponse {
    pub action: &'static str,
    pub transaction: String,
    pub proposal: Base58Pubkey,
    pub proposal_id: LosslessU64,
    pub investor: Base58Pubkey,
    /// Already signed for. Reported so a client can tell an outstanding investor
    /// signature from a missing payer one without decoding the bytes.
    pub payer: Base58Pubkey,
    pub amount_atomic: LosslessU64,
    /// The durable nonce's value, which stands in for the blockhash.
    pub recent_blockhash: String,
    pub durable_nonce: DurableNonceResponse,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub estimated_vtokens_atomic: Option<LosslessU64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub estimated_usdc_atomic: Option<LosslessU64>,
}

/// What the browser needs to confirm a durable-nonce transaction.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DurableNonceResponse {
    pub account: Base58Pubkey,
    pub min_context_slot: LosslessU64,
}

#[derive(AnchorSerialize)]
struct CreateProposalParams {
    stablecoin_amount: u64,
    proposal_id: u64,
    attestation_witness: AttestationWitness,
}

#[derive(AnchorSerialize)]
struct CreateRedemptionParams {
    vtoken_amount: u64,
    proposal_id: u64,
    attestation_witness: AttestationWitness,
}

async fn build_deposit(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(request): Json<BuildTransactionRequest>,
) -> Result<Json<BuiltInvestorTransactionResponse>, InvestorBackendError> {
    build_transaction(state, headers, request, InvestorAction::Deposit)
        .await
        .map(Json)
}

async fn build_redemption(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(request): Json<BuildTransactionRequest>,
) -> Result<Json<BuiltInvestorTransactionResponse>, InvestorBackendError> {
    build_transaction(state, headers, request, InvestorAction::Redemption)
        .await
        .map(Json)
}

async fn build_transaction(
    state: Arc<AppState>,
    headers: HeaderMap,
    request: BuildTransactionRequest,
    action: InvestorAction,
) -> Result<BuiltInvestorTransactionResponse, InvestorBackendError> {
    let idempotency_key = idempotency_key(&headers)?;
    let investor = *request.investor;
    let amount_atomic = *request.amount_atomic;
    if amount_atomic == 0 {
        return Err(InvestorBackendError::BadRequest(
            "amountAtomic must be greater than zero".into(),
        ));
    }
    let deposit_signing = match action {
        InvestorAction::Deposit => {
            resolve_deposit_signing(&state, &headers, &request, &investor).await?
        }
        InvestorAction::Redemption => None,
    };
    let redemption_acceptor = match action {
        InvestorAction::Deposit => None,
        InvestorAction::Redemption => {
            resolve_redemption_acceptor(&state, &headers, &request, &investor).await?
        }
    };
    let vault_program_id = state.config.vault_program_id;
    let vault_pda = vault::vault_pda(vault_program_id, state.config.vault_id);
    let vault = fetch_vault(&state.rpc, &vault_pda, state.config.commitment).await?;
    validate_vault_open(&vault, action)?;

    let proposal_id = proposal_id_for(
        action,
        &vault_program_id,
        &vault_pda,
        &investor,
        amount_atomic,
        &idempotency_key,
    );
    let proposal = proposal_pda(
        action,
        &vault_program_id,
        &vault_pda,
        &investor,
        proposal_id,
    );
    let whitelist_entry = whitelist_entry_pda(&vault_program_id, &vault.vtoken_mint, &investor);

    let investor_token = match action {
        InvestorAction::Deposit => associated_token(&investor, &vault.stablecoin_mint),
        InvestorAction::Redemption => associated_token(&investor, &vault.vtoken_mint),
    };
    validate_preconditions(
        &state.rpc,
        PreconditionInput {
            action,
            amount_atomic,
            proposal: &proposal,
            whitelist_entry: &whitelist_entry,
            investor_token: &investor_token,
            investor: &investor,
            vault: &vault,
            commitment: state.config.commitment,
        },
    )
    .await?;

    // Attestation source (gateway with screening, or local signer) is resolved
    // inside `obtain_attestation`. The gateway path may reject here with a 403
    // when the investor fails screening; that propagates to the client.
    let signed = obtain_attestation(
        &state,
        vault_program_id,
        state.config.vault_id,
        investor,
        action.attestation_action(),
        amount_atomic,
        proposal_id,
    )
    .await?;
    let attestation_ix = ed25519_ix_from_parts(
        &signed.message,
        &signed.signature,
        &signed.signer.to_bytes(),
    );
    let witness = signed.witness;
    let submit_by_unix = witness.expires_at;

    let payer = state.payer();
    let proposal_input = ProposalInstructionInput {
        vault_program_id,
        oracle_wrapper_program_id: state.config.oracle_wrapper_program_id,
        vault: &vault,
        vault_pda,
        proposal,
        payer: payer.pubkey(),
        investor,
        investor_token,
        whitelist_entry,
        amount_atomic,
        proposal_id,
        attestation_witness: witness,
    };
    let proposal_ix = match action {
        InvestorAction::Deposit => build_deposit_ix(proposal_input)?,
        InvestorAction::Redemption => build_redemption_ix(proposal_input)?,
    };

    let (estimated_vtokens_atomic, estimated_usdc_atomic) = estimate_amounts(
        &state.rpc,
        &vault,
        action,
        amount_atomic,
        state.config.commitment,
    )
    .await;

    let authority = state.nonce_authority();
    let nonce = NonceSigning {
        nonce: ensure_investor_nonce(&state.rpc, payer, authority.pubkey(), &vault_pda, &investor)
            .await?,
        authority,
        investor,
    };
    let serialized =
        serialize_transaction(&state.rpc, payer, nonce, vec![attestation_ix, proposal_ix]).await?;

    // Recorded last: a build that fails earlier leaves no signature behind.
    if let Some(signing) = &deposit_signing {
        let set = current_set();
        state
            .records
            .record_deposit_acknowledgement(
                &signing.did,
                set.id,
                &documents_of(set),
                &request_guard(&idempotency_key),
            )
            .await?;
        record_subscription_signature(
            &state.records,
            signing,
            SignatureFacts {
                vault: &vault_pda,
                wallet: &investor,
                proposal_id,
                proposal: &proposal,
                amount_atomic,
                submit_by_unix,
            },
        )
        .await?;
    }
    if let Some(did) = &redemption_acceptor {
        record_redemption_acceptance(
            &state.records,
            did,
            RedemptionFacts {
                vault: &vault_pda,
                wallet: &investor,
                proposal_id,
                proposal: &proposal,
                vtoken_amount_atomic: amount_atomic,
            },
        )
        .await?;
    }

    Ok(BuiltInvestorTransactionResponse {
        action: action.label(),
        transaction: serialized.transaction,
        proposal: proposal.into(),
        proposal_id: proposal_id.into(),
        investor: investor.into(),
        payer: payer.pubkey().into(),
        amount_atomic: amount_atomic.into(),
        recent_blockhash: serialized.recent_blockhash,
        durable_nonce: serialized.durable_nonce,
        estimated_vtokens_atomic,
        estimated_usdc_atomic,
    })
}

/// What a deposit must carry before anything is read from the chain.
pub struct DepositSigning {
    pub did: Did,
    pub typed_name: TypedName,
    pub subject_type: KycSubjectType,
    /// `None` for an individual.
    pub entity: Option<EntitySigning>,
}

/// The investor a business names and the signer's title, taken only with the signer's
/// confirmation of authority.
#[derive(Debug)]
pub struct EntitySigning {
    pub investor_name: TypedName,
    pub signatory_title: TypedName,
}

/// `Ok(None)` when Privy is not configured: the deposit is then ungated past the document check.
async fn resolve_deposit_signing(
    state: &AppState,
    headers: &HeaderMap,
    request: &BuildTransactionRequest,
    investor: &Pubkey,
) -> Result<Option<DepositSigning>, InvestorBackendError> {
    validate_deposit_documents(&request.document_acknowledgements)?;
    let Some(privy) = state.privy.as_ref() else {
        return Ok(None);
    };
    let typed_name = bounded(request.typed_name.as_deref(), "typedName")?;
    let did = authenticate_wallet_owner(privy, headers, investor).await?;
    let subject_type = state
        .records
        .kyc_subject_type(&did)
        .await?
        .unwrap_or(KycSubjectType::Individual);
    let entity = match subject_type {
        KycSubjectType::Company => Some(entity_signing(request)?),
        KycSubjectType::Individual => {
            reject_entity_block(request)?;
            None
        }
    };
    Ok(Some(DepositSigning {
        did,
        typed_name,
        subject_type,
        entity,
    }))
}

fn bounded(value: Option<&str>, field: &str) -> Result<TypedName, InvestorBackendError> {
    TypedName::parse(value.unwrap_or("")).map_err(|_| {
        InvestorBackendError::BadRequest(format!("{field} must be 1 to 256 characters"))
    })
}

fn entity_signing(
    request: &BuildTransactionRequest,
) -> Result<EntitySigning, InvestorBackendError> {
    let investor_name = bounded(request.investor_name.as_deref(), "investorName")?;
    let signatory_title = bounded(request.signatory_title.as_deref(), "signatoryTitle")?;
    if request.authority_confirmed != Some(true) {
        return Err(InvestorBackendError::BadRequest(
            "a business deposit requires the signer to confirm their authority".into(),
        ));
    }
    Ok(EntitySigning {
        investor_name,
        signatory_title,
    })
}

/// An individual's record has no room for the block, so it is refused rather than dropped.
fn reject_entity_block(request: &BuildTransactionRequest) -> Result<(), InvestorBackendError> {
    if request.investor_name.is_some()
        || request.signatory_title.is_some()
        || request.authority_confirmed.is_some()
    {
        return Err(InvestorBackendError::BadRequest(
            "the entity signature block is for a business investor".into(),
        ));
    }
    Ok(())
}

pub struct SignatureFacts<'a> {
    pub vault: &'a Pubkey,
    pub wallet: &'a Pubkey,
    pub proposal_id: u64,
    pub proposal: &'a Pubkey,
    pub amount_atomic: u64,
    pub submit_by_unix: i64,
}

pub async fn record_subscription_signature(
    records: &InvestorRecords,
    signing: &DepositSigning,
    facts: SignatureFacts<'_>,
) -> Result<(), InvestorBackendError> {
    let vault = records_pubkey(facts.vault)?;
    let wallet = records_pubkey(facts.wallet)?;
    let proposal_pda = records_pubkey(facts.proposal)?;
    let documents = documents_of(current_set());
    let signature = NewSubscriptionSignature {
        vault: &vault,
        wallet: &wallet,
        proposal_id: facts.proposal_id,
        proposal_pda: &proposal_pda,
        amount_atomic: facts.amount_atomic,
        typed_name: &signing.typed_name,
        subject_type: signing.subject_type,
        wording_version: SUBSCRIPTION_WORDING_VERSION,
        document_set_id: current_set().id,
        documents: &documents,
        submit_by_unix: facts.submit_by_unix,
        entity: signing.entity.as_ref().map(|entity| EntitySignatory {
            investor_name: &entity.investor_name,
            signatory_title: &entity.signatory_title,
        }),
    };
    records
        .record_subscription_signature(&signing.did, &signature)
        .await?;
    Ok(())
}

async fn resolve_redemption_acceptor(
    state: &AppState,
    headers: &HeaderMap,
    request: &BuildTransactionRequest,
    investor: &Pubkey,
) -> Result<Option<Did>, InvestorBackendError> {
    validate_redemption_wording(request.redemption_wording_version.as_deref())?;
    let Some(privy) = state.privy.as_ref() else {
        return Ok(None);
    };
    authenticate_wallet_owner(privy, headers, investor)
        .await
        .map(Some)
}

fn validate_redemption_wording(version: Option<&str>) -> Result<(), InvestorBackendError> {
    if version == Some(REDEMPTION_WORDING_VERSION) {
        Ok(())
    } else {
        Err(InvestorBackendError::BadRequest(
            "redemption requires accepting the current redemption terms".into(),
        ))
    }
}

pub struct RedemptionFacts<'a> {
    pub vault: &'a Pubkey,
    pub wallet: &'a Pubkey,
    pub proposal_id: u64,
    pub proposal: &'a Pubkey,
    pub vtoken_amount_atomic: u64,
}

pub async fn record_redemption_acceptance(
    records: &InvestorRecords,
    did: &Did,
    facts: RedemptionFacts<'_>,
) -> Result<(), InvestorBackendError> {
    let vault = records_pubkey(facts.vault)?;
    let wallet = records_pubkey(facts.wallet)?;
    let proposal_pda = records_pubkey(facts.proposal)?;
    let acceptance = NewRedemptionAcceptance {
        vault: &vault,
        wallet: &wallet,
        proposal_id: facts.proposal_id,
        proposal_pda: &proposal_pda,
        vtoken_amount_atomic: facts.vtoken_amount_atomic,
        wording_version: REDEMPTION_WORDING_VERSION,
    };
    records
        .record_redemption_acceptance(did, &acceptance)
        .await?;
    Ok(())
}

fn records_pubkey(key: &Pubkey) -> Result<SolanaPubkey, InvestorBackendError> {
    SolanaPubkey::parse(&key.to_string())
        .map_err(|err| InvestorBackendError::Internal(format!("records pubkey: {err}")))
}
async fn authenticate_wallet_owner(
    privy: &PrivyClient,
    headers: &HeaderMap,
    investor: &Pubkey,
) -> Result<Did, InvestorBackendError> {
    let did = authenticate(privy, headers).await?;
    let user = fetch_user(privy, did.as_str()).await?;
    let wallet = investor.to_string();
    let linked = user.linked_accounts.iter().any(|account| {
        account.account_type == "wallet"
            && account
                .chain_type
                .as_deref()
                .is_some_and(|chain| chain.eq_ignore_ascii_case("solana"))
            && account.address.as_deref().map(str::trim) == Some(wallet.as_str())
    });
    if !linked {
        return Err(InvestorBackendError::Unauthorized(
            "investor wallet is not linked to the authenticated Privy user".into(),
        ));
    }
    Ok(did)
}

fn validate_deposit_documents(
    acknowledgements: &[DepositDocumentAcknowledgement],
) -> Result<(), InvestorBackendError> {
    let required = current_set().documents;
    if acknowledgements.len() != required.len() {
        return Err(InvestorBackendError::BadRequest(
            "deposit requires acknowledgements for every offering document".into(),
        ));
    }
    // One tick per required document, no duplicates and nothing unrecognised.
    let mut seen = vec![false; required.len()];
    for acknowledgement in acknowledgements {
        let index = required
            .iter()
            .position(|(document, _)| *document == acknowledgement.document);
        match index {
            Some(index) if !seen[index] => seen[index] = true,
            _ => {
                return Err(InvestorBackendError::BadRequest(
                    "deposit documents are missing, duplicated, or not at their current version"
                        .into(),
                ))
            }
        }
    }
    if seen.iter().all(|accepted| *accepted) {
        Ok(())
    } else {
        Err(InvestorBackendError::BadRequest(
            "deposit requires acknowledgements for every offering document".into(),
        ))
    }
}

fn documents_of(set: &DocumentSet) -> Value {
    Value::Object(
        set.documents
            .iter()
            .map(|(d, v)| ((*d).to_owned(), Value::from(*v)))
            .collect(),
    )
}

fn request_guard(idempotency_key: &str) -> RequestGuard {
    let hex: String = Sha256::digest(idempotency_key.as_bytes())
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect();
    RequestGuard::parse(&hex).expect("sha-256 hex")
}

#[cfg(test)]
mod acceptance_tests {
    use super::*;
    use serde_json::json;

    fn current_acknowledgements() -> Vec<DepositDocumentAcknowledgement> {
        current_set()
            .documents
            .iter()
            .map(|(document, _)| DepositDocumentAcknowledgement {
                document: (*document).into(),
            })
            .collect()
    }

    #[test]
    fn deposit_documents_require_exact_current_set() {
        assert!(validate_deposit_documents(&current_acknowledgements()).is_ok());

        let mut duplicate = current_acknowledgements();
        duplicate[1] = duplicate[0].clone();
        assert!(validate_deposit_documents(&duplicate).is_err());

        let mut unexpected = current_acknowledgements();
        unexpected[0].document = "terms".into();
        assert!(validate_deposit_documents(&unexpected).is_err());

        // A short set is rejected even when every document in it is recognised.
        let mut short = current_acknowledgements();
        short.pop();
        assert!(validate_deposit_documents(&short).is_err());
    }

    /// PROT-3906 requires the subscription agreement and the tokenized loan note
    /// (formerly the note agreement); a deposit that omits either must not build.
    #[test]
    fn subscription_agreement_and_tokenized_loan_note_are_required() {
        for required in ["subscription-agreement", "tokenized-loan-note"] {
            let without: Vec<_> = current_acknowledgements()
                .into_iter()
                .filter(|acknowledgement| acknowledgement.document != required)
                .collect();
            assert!(validate_deposit_documents(&without).is_err());
            assert!(current_set()
                .documents
                .iter()
                .any(|(document, _)| *document == required));
        }
    }

    /// The renamed note agreement is no longer accepted in place of the
    /// tokenized loan note.
    #[test]
    fn note_agreement_is_retired() {
        let stale: Vec<_> = current_acknowledgements()
            .into_iter()
            .map(|mut acknowledgement| {
                if acknowledgement.document == "tokenized-loan-note" {
                    acknowledgement.document = "note-agreement".into();
                }
                acknowledgement
            })
            .collect();
        assert!(validate_deposit_documents(&stale).is_err());
    }

    /// Document sets are append-only: acceptances already stored name a set by id,
    /// so a duplicated or reordered id reinterprets history.
    #[test]
    fn document_sets_are_well_formed() {
        // Non-emptiness is asserted at compile time beside `current_set`.
        for (index, set) in DOCUMENT_SETS.iter().enumerate() {
            assert!(!set.documents.is_empty(), "set {} has no documents", set.id);
            assert!(
                DOCUMENT_SETS[..index]
                    .iter()
                    .all(|other| other.id != set.id),
                "duplicate document-set id {}",
                set.id
            );
        }
        assert_eq!(current_set().id, DOCUMENT_SETS[DOCUMENT_SETS.len() - 1].id);
    }

    #[test]
    fn documents_name_the_current_set() {
        assert_eq!(
            documents_of(current_set()),
            json!({
                "offering-memorandum": "2026-09-10",
                "pricing-supplement": "2026-09-10",
                "subscription-agreement": "2026-10-26",
                "tokenized-loan-note": "2026-10-26",
            })
        );
        assert_eq!(current_set().id, "2026-10-26");
    }

    #[test]
    fn request_guard_is_the_full_digest() {
        let guard = request_guard("local-deposit-1");
        assert_eq!(guard.as_str().len(), 64);
        assert!(guard
            .as_str()
            .bytes()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f')));
        assert_eq!(guard, request_guard("local-deposit-1"));
        assert_ne!(guard, request_guard("local-deposit-2"));
        assert_ne!(guard.as_str(), "local-deposit-1");
    }

    #[test]
    fn build_request_takes_an_optional_typed_name() {
        let with = serde_json::from_value::<BuildTransactionRequest>(json!({
            "investor": Pubkey::new_unique().to_string(),
            "amountAtomic": "1",
            "typedName": "Jane",
        }))
        .unwrap();
        assert_eq!(with.typed_name.as_deref(), Some("Jane"));

        let without = serde_json::from_value::<BuildTransactionRequest>(json!({
            "investor": Pubkey::new_unique().to_string(),
            "amountAtomic": "1",
        }))
        .unwrap();
        assert_eq!(without.typed_name, None);
    }

    fn deposit_request(fields: Value) -> BuildTransactionRequest {
        let mut body = json!({"investor": Pubkey::new_unique().to_string(), "amountAtomic": "1"});
        body.as_object_mut()
            .unwrap()
            .extend(fields.as_object().unwrap().clone());
        serde_json::from_value(body).unwrap()
    }

    #[test]
    fn a_business_signs_with_the_whole_entity_block() {
        let full = deposit_request(json!({
            "investorName": "Acme Ltd",
            "signatoryTitle": "Director",
            "authorityConfirmed": true,
        }));
        let entity = entity_signing(&full).unwrap();
        assert_eq!(entity.investor_name.as_str(), "Acme Ltd");
        assert_eq!(entity.signatory_title.as_str(), "Director");
        assert!(reject_entity_block(&full).is_err());

        for (fields, message) in [
            (
                json!({"signatoryTitle": "Director", "authorityConfirmed": true}),
                "investorName must be 1 to 256 characters",
            ),
            (
                json!({"investorName": "Acme Ltd", "signatoryTitle": "  ", "authorityConfirmed": true}),
                "signatoryTitle must be 1 to 256 characters",
            ),
            (
                json!({"investorName": "Acme Ltd", "signatoryTitle": "Director", "authorityConfirmed": false}),
                "a business deposit requires the signer to confirm their authority",
            ),
            (
                json!({"investorName": "Acme Ltd", "signatoryTitle": "Director"}),
                "a business deposit requires the signer to confirm their authority",
            ),
        ] {
            let error = entity_signing(&deposit_request(fields)).unwrap_err();
            assert!(
                matches!(&error, InvestorBackendError::BadRequest(m) if m == message),
                "{error:?}"
            );
        }

        assert!(reject_entity_block(&deposit_request(json!({}))).is_ok());
        let unticked = deposit_request(json!({"authorityConfirmed": false}));
        assert!(reject_entity_block(&unticked).is_err());
    }

    #[test]
    fn wording_versions_are_dates() {
        for version in [SUBSCRIPTION_WORDING_VERSION, REDEMPTION_WORDING_VERSION] {
            assert_eq!(version.len(), 10);
            for (index, byte) in version.bytes().enumerate() {
                if index == 4 || index == 7 {
                    assert_eq!(byte, b'-', "{version}");
                } else {
                    assert!(byte.is_ascii_digit(), "{version}");
                }
            }
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum InvestorAction {
    Deposit,
    Redemption,
}

impl InvestorAction {
    fn label(self) -> &'static str {
        match self {
            Self::Deposit => "deposit",
            Self::Redemption => "redemption",
        }
    }

    fn attestation_action(self) -> AttestationAction {
        match self {
            Self::Deposit => AttestationAction::Investment,
            Self::Redemption => AttestationAction::Redemption,
        }
    }

    fn seed(self) -> &'static [u8] {
        match self {
            Self::Deposit => InvestmentProposal::SEED_PREFIX,
            Self::Redemption => RedemptionProposal::SEED_PREFIX,
        }
    }
}

struct ProposalInstructionInput<'a> {
    vault_program_id: Pubkey,
    oracle_wrapper_program_id: Pubkey,
    vault: &'a Vault,
    vault_pda: Pubkey,
    proposal: Pubkey,
    /// Funds the proposal PDA. Separate from `investor` precisely so the investor
    /// needs no SOL.
    payer: Pubkey,
    investor: Pubkey,
    investor_token: Pubkey,
    whitelist_entry: Pubkey,
    amount_atomic: u64,
    proposal_id: u64,
    attestation_witness: AttestationWitness,
}

fn build_deposit_ix(
    input: ProposalInstructionInput<'_>,
) -> Result<Instruction, InvestorBackendError> {
    let params = CreateProposalParams {
        stablecoin_amount: input.amount_atomic,
        proposal_id: input.proposal_id,
        attestation_witness: input.attestation_witness,
    };
    // Vault-owned fee-escrow token account (PDA ["fee_escrow", vault]). The
    // deposit-fees-via-escrow change splits the deposit and routes the entry fee
    // here at subscription; create_investment_proposal declares it (writable)
    // between stablecoin_vault and stablecoin_mint, so it must sit in the same slot below.
    let fee_escrow = Pubkey::find_program_address(
        &[Vault::FEE_ESCROW_SEED, input.vault_pda.as_ref()],
        &input.vault_program_id,
    )
    .0;
    Ok(Instruction {
        program_id: input.vault_program_id,
        accounts: vec![
            AccountMeta::new(input.vault_pda, false),
            AccountMeta::new(input.proposal, false),
            AccountMeta::new(input.payer, true),
            AccountMeta::new(input.investor, true),
            AccountMeta::new(input.investor_token, false),
            AccountMeta::new(input.vault.stablecoin_vault, false),
            AccountMeta::new(fee_escrow, false),
            AccountMeta::new_readonly(input.vault.stablecoin_mint, false),
            AccountMeta::new_readonly(input.vault.vtoken_mint, false),
            AccountMeta::new_readonly(input.whitelist_entry, false),
            AccountMeta::new_readonly(solana_instructions_sysvar::ID, false),
            AccountMeta::new_readonly(spl_token::ID, false),
            AccountMeta::new_readonly(system_program::ID, false),
        ],
        data: instruction_data(DEPOSIT_DISCRIMINATOR, params)?,
    })
}

fn build_redemption_ix(
    input: ProposalInstructionInput<'_>,
) -> Result<Instruction, InvestorBackendError> {
    let params = CreateRedemptionParams {
        vtoken_amount: input.amount_atomic,
        proposal_id: input.proposal_id,
        attestation_witness: input.attestation_witness,
    };
    Ok(Instruction {
        program_id: input.vault_program_id,
        accounts: vec![
            AccountMeta::new(input.vault_pda, false),
            AccountMeta::new(input.proposal, false),
            AccountMeta::new(input.payer, true),
            AccountMeta::new(input.investor, true),
            AccountMeta::new_readonly(input.vault.vtoken_mint, false),
            AccountMeta::new(input.investor_token, false),
            AccountMeta::new(input.vault.vtoken_vault, false),
            AccountMeta::new_readonly(input.vault.stablecoin_vault, false),
            AccountMeta::new_readonly(input.whitelist_entry, false),
            AccountMeta::new_readonly(solana_instructions_sysvar::ID, false),
            AccountMeta::new_readonly(spl_token::ID, false),
            AccountMeta::new_readonly(system_program::ID, false),
            AccountMeta::new_readonly(input.oracle_wrapper_program_id, false),
            AccountMeta::new_readonly(input.vault.vtoken_oracle_wrapper_config, false),
            AccountMeta::new_readonly(input.vault.vtoken_price_feed, false),
            AccountMeta::new_readonly(input.vault.stablecoin_oracle_wrapper_config, false),
            AccountMeta::new_readonly(input.vault.stablecoin_price_feed, false),
        ],
        data: instruction_data(REDEMPTION_DISCRIMINATOR, params)?,
    })
}

fn instruction_data<T: AnchorSerialize>(
    discriminator: u8,
    params: T,
) -> Result<Vec<u8>, InvestorBackendError> {
    let mut data = Vec::with_capacity(57);
    data.push(discriminator);
    params
        .serialize(&mut data)
        .map_err(|err| InvestorBackendError::Internal(format!("encode instruction: {err}")))?;
    Ok(data)
}

struct SerializedTransaction {
    transaction: String,
    recent_blockhash: String,
    durable_nonce: DurableNonceResponse,
}

/// What a durable-nonce build needs beyond the instructions.
struct NonceSigning<'a> {
    nonce: InvestorNonce,
    authority: &'a Keypair,
    /// Signs in the browser, so its slot is left empty here.
    investor: Pubkey,
}

/// `AdvanceNonceAccount` goes first and the nonce takes the blockhash's place, which
/// is what keeps the transaction landable for as long as a custodial approval takes.
///
/// Partial rather than full signing: the investor's signature is still outstanding,
/// and signing over the final message here means all signatures cover identical bytes.
async fn serialize_transaction(
    rpc: &RpcClient,
    payer: &Keypair,
    signing: NonceSigning<'_>,
    instructions: Vec<Instruction>,
) -> Result<SerializedTransaction, InvestorBackendError> {
    let NonceSigning {
        nonce,
        authority,
        investor,
    } = signing;
    let mut all = Vec::with_capacity(instructions.len() + 1);
    all.push(nonce.advance_ix());
    all.extend(instructions);
    let mut message = solana_priority_fees::build_v1_message_async(rpc, payer.pubkey(), all)
        .await
        .map_err(|err| InvestorBackendError::Internal(format!("prepare transaction: {err}")))?;
    message.lifetime_specifier = nonce.value;
    let investor = NullSigner::new(&investor);
    let transaction = VersionedTransaction::try_new(
        VersionedMessage::V1(message),
        &[payer as &dyn Signer, authority, &investor],
    )
    .map_err(|err| InvestorBackendError::Internal(format!("sign transaction: {err}")))?;
    // v1 has its own wire format, which only wincode writes.
    let bytes = wincode::serialize(&transaction)
        .map_err(|err| InvestorBackendError::Internal(format!("serialize transaction: {err}")))?;
    // Refused here rather than by the RPC after the investor has approved it.
    if bytes.len() > MAX_TRANSACTION_SIZE {
        return Err(InvestorBackendError::Internal(format!(
            "transaction is {} bytes, over the {MAX_TRANSACTION_SIZE}-byte limit",
            bytes.len()
        )));
    }
    Ok(SerializedTransaction {
        transaction: BASE64.encode(bytes),
        recent_blockhash: nonce.value.to_string(),
        durable_nonce: DurableNonceResponse {
            account: nonce.account.into(),
            min_context_slot: nonce.context_slot.into(),
        },
    })
}

struct PreconditionInput<'a> {
    action: InvestorAction,
    amount_atomic: u64,
    proposal: &'a Pubkey,
    whitelist_entry: &'a Pubkey,
    investor_token: &'a Pubkey,
    investor: &'a Pubkey,
    vault: &'a Vault,
    commitment: CommitmentConfig,
}

async fn validate_preconditions(
    rpc: &RpcClient,
    input: PreconditionInput<'_>,
) -> Result<(), InvestorBackendError> {
    let response = rpc
        .get_multiple_accounts_with_commitment(
            &[
                *input.proposal,
                *input.whitelist_entry,
                *input.investor_token,
            ],
            input.commitment,
        )
        .await
        .map_err(|err| {
            InvestorBackendError::Rpc(format!(
                "read proposal prerequisites: {}",
                redact_urls(&err)
            ))
        })?;
    let mut accounts = response.value.into_iter();
    if accounts.next().flatten().is_some() {
        return Err(InvestorBackendError::BadRequest(format!(
            "{} proposal already exists for this idempotency key",
            input.action.label()
        )));
    }
    if accounts.next().flatten().is_none() {
        return Err(InvestorBackendError::BadRequest(
            "investor wallet is not whitelisted for this vault".into(),
        ));
    }
    let token_account = accounts.next().flatten().ok_or_else(|| {
        InvestorBackendError::BadRequest(format!(
            "investor {} token account does not exist",
            input.action.label()
        ))
    })?;
    let token = TokenAccount::unpack(&token_account.data)
        .map_err(|err| InvestorBackendError::Internal(format!("decode token account: {err}")))?;
    let expected_mint = match input.action {
        InvestorAction::Deposit => input.vault.stablecoin_mint,
        InvestorAction::Redemption => input.vault.vtoken_mint,
    };
    if token.owner != *input.investor || token.mint != expected_mint {
        return Err(InvestorBackendError::BadRequest(
            "investor token account owner or mint does not match the request".into(),
        ));
    }
    if token.amount < input.amount_atomic {
        return Err(InvestorBackendError::BadRequest(format!(
            "insufficient {} balance",
            match input.action {
                InvestorAction::Deposit => "USDC",
                InvestorAction::Redemption => "vToken",
            }
        )));
    }
    Ok(())
}

async fn estimate_amounts(
    rpc: &RpcClient,
    vault: &Vault,
    action: InvestorAction,
    amount_atomic: u64,
    commitment: CommitmentConfig,
) -> (Option<LosslessU64>, Option<LosslessU64>) {
    let Ok(vtoken_price) = fetch_vtoken_price_in_usdc(rpc, vault, commitment).await else {
        return (None, None);
    };
    match action {
        InvestorAction::Deposit => vault
            .compute_investment_settlement(amount_atomic, vtoken_price)
            .ok()
            .map(|settlement| (Some(settlement.investor_vtokens.into()), None))
            .unwrap_or((None, None)),
        InvestorAction::Redemption => vault
            .compute_redemption_settlement(amount_atomic, vtoken_price)
            .ok()
            .map(|settlement| (None, Some(settlement.investor_payout.into())))
            .unwrap_or((None, None)),
    }
}

async fn fetch_vtoken_price_in_usdc(
    rpc: &RpcClient,
    vault: &Vault,
    commitment: CommitmentConfig,
) -> Result<u64, InvestorBackendError> {
    if vault.vtoken_price_feed == Pubkey::default()
        || vault.stablecoin_price_feed == Pubkey::default()
    {
        return Err(InvestorBackendError::OraclePriceFeedNotFound);
    }
    let response = rpc
        .get_multiple_accounts_with_commitment(
            &[vault.vtoken_price_feed, vault.stablecoin_price_feed],
            commitment,
        )
        .await
        .map_err(|err| {
            InvestorBackendError::Rpc(format!("read oracle feeds: {}", redact_urls(&err)))
        })?;
    let mut accounts = response.value.into_iter();
    let vtoken = accounts
        .next()
        .flatten()
        .ok_or(InvestorBackendError::OraclePriceFeedNotFound)?;
    let usdc = accounts
        .next()
        .flatten()
        .ok_or(InvestorBackendError::OraclePriceFeedNotFound)?;
    let mut vtoken_slice = vtoken.data.as_slice();
    let vtoken_price = PriceFeed::try_deserialize(&mut vtoken_slice)
        .map_err(|err| InvestorBackendError::OracleMalformed(format!("vToken price: {err}")))?;
    let mut usdc_slice = usdc.data.as_slice();
    let usdc_price = PriceFeed::try_deserialize(&mut usdc_slice)
        .map_err(|err| InvestorBackendError::OracleMalformed(format!("USDC price: {err}")))?;
    vtoken_price
        .price
        .checked_mul(PRICE_PRECISION)
        .and_then(|value| value.checked_div(usdc_price.price))
        .ok_or_else(|| InvestorBackendError::OracleMalformed("invalid oracle price ratio".into()))
}

fn validate_vault_open(vault: &Vault, action: InvestorAction) -> Result<(), InvestorBackendError> {
    if vault.is_emergency_stopped() {
        return Err(InvestorBackendError::BadRequest(
            "vault is emergency stopped".into(),
        ));
    }
    match action {
        InvestorAction::Deposit if vault.is_deposits_paused() => Err(
            InvestorBackendError::BadRequest("vault deposits are paused".into()),
        ),
        InvestorAction::Redemption if vault.is_redemptions_paused() => Err(
            InvestorBackendError::BadRequest("vault redemptions are paused".into()),
        ),
        _ => Ok(()),
    }
}

fn proposal_id_for(
    action: InvestorAction,
    program_id: &Pubkey,
    vault: &Pubkey,
    investor: &Pubkey,
    amount_atomic: u64,
    idempotency_key: &str,
) -> u64 {
    let mut hasher = Sha256::new();
    hasher.update(b"corda-investor-proposal-v1");
    hasher.update(action.label().as_bytes());
    hasher.update(program_id.as_ref());
    hasher.update(vault.as_ref());
    hasher.update(investor.as_ref());
    hasher.update(amount_atomic.to_le_bytes());
    hasher.update(idempotency_key.as_bytes());
    let bytes = hasher.finalize();
    let mut out = [0u8; 8];
    out.copy_from_slice(&bytes[..8]);
    let id = u64::from_le_bytes(out);
    if id == 0 {
        1
    } else {
        id
    }
}

fn proposal_pda(
    action: InvestorAction,
    program_id: &Pubkey,
    vault: &Pubkey,
    investor: &Pubkey,
    proposal_id: u64,
) -> Pubkey {
    Pubkey::find_program_address(
        &[
            action.seed(),
            vault.as_ref(),
            investor.as_ref(),
            proposal_id.to_le_bytes().as_ref(),
        ],
        program_id,
    )
    .0
}

fn whitelist_entry_pda(program_id: &Pubkey, vtoken_mint: &Pubkey, investor: &Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[
            VaultWhitelistEntry::SEED_PREFIX,
            vtoken_mint.as_ref(),
            investor.as_ref(),
        ],
        program_id,
    )
    .0
}

fn associated_token(owner: &Pubkey, mint: &Pubkey) -> Pubkey {
    get_associated_token_address_with_program_id(owner, mint, &spl_token::ID)
}

fn idempotency_key(headers: &HeaderMap) -> Result<String, InvestorBackendError> {
    let raw = headers
        .get("idempotency-key")
        .ok_or_else(|| InvestorBackendError::BadRequest("missing Idempotency-Key header".into()))?
        .to_str()
        .map_err(|_| InvestorBackendError::BadRequest("Idempotency-Key is not valid UTF-8".into()))?
        .trim()
        .to_string();
    if raw.is_empty() {
        return Err(InvestorBackendError::BadRequest(
            "Idempotency-Key header is empty".into(),
        ));
    }
    Ok(raw)
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::http::StatusCode;
    use axum::response::IntoResponse;
    use solana_hash::Hash;
    use solana_message::v1::V1_PREFIX;
    use solana_signature::Signature;

    /// The vault finds the oracle wrapper among the redemption's accounts by the id it was
    /// compiled against, which on a real deploy is never the localnet one this binary
    /// carries. Passing the compiled-in id fails every redemption with
    /// `PriceOracleAccountMissing`.
    #[test]
    fn redemption_carries_the_deployed_oracle_wrapper() {
        use bytemuck::Zeroable;

        let deployed = Pubkey::new_unique();
        let vault = Vault::zeroed();
        let ix = build_redemption_ix(ProposalInstructionInput {
            vault_program_id: Pubkey::new_unique(),
            oracle_wrapper_program_id: deployed,
            vault: &vault,
            vault_pda: Pubkey::new_unique(),
            proposal: Pubkey::new_unique(),
            payer: Pubkey::new_unique(),
            investor: Pubkey::new_unique(),
            investor_token: Pubkey::new_unique(),
            whitelist_entry: Pubkey::new_unique(),
            amount_atomic: 1_000_000,
            proposal_id: 7,
            attestation_witness: AttestationWitness {
                expires_at: 1234,
                nonce: [5; 32],
            },
        })
        .unwrap();

        let keys: Vec<Pubkey> = ix.accounts.iter().map(|meta| meta.pubkey).collect();
        assert!(keys.contains(&deployed));
        assert!(!keys.contains(&program_clients::oracle_wrapper::ID));
    }

    /// The attestation and proposal instructions a build sends, with every account distinct
    /// so the packet size is the real one.
    fn sample_build(
        action: InvestorAction,
        payer: &Keypair,
        investor: &Keypair,
    ) -> (Instruction, Instruction) {
        use bytemuck::Zeroable;
        use vault_core::attestation::ComplianceAttestationMessage;

        let program_id = Pubkey::new_unique();
        let oracle_wrapper_program_id = Pubkey::new_unique();
        let vault_pda = Pubkey::new_unique();
        let witness = AttestationWitness {
            expires_at: 1234,
            nonce: [5; 32],
        };
        let attestation = ComplianceAttestationMessage::new(
            program_id,
            vault_pda,
            investor.pubkey(),
            action.attestation_action(),
            1_000_000,
            7,
            witness,
        )
        .signed_ed25519_ix(&Keypair::new());
        let vault = Vault {
            stablecoin_mint: Pubkey::new_unique(),
            stablecoin_vault: Pubkey::new_unique(),
            vtoken_mint: Pubkey::new_unique(),
            vtoken_vault: Pubkey::new_unique(),
            vtoken_oracle_wrapper_config: Pubkey::new_unique(),
            vtoken_price_feed: Pubkey::new_unique(),
            stablecoin_oracle_wrapper_config: Pubkey::new_unique(),
            stablecoin_price_feed: Pubkey::new_unique(),
            ..Vault::zeroed()
        };
        let input = ProposalInstructionInput {
            vault_program_id: program_id,
            oracle_wrapper_program_id,
            vault: &vault,
            vault_pda,
            proposal: Pubkey::new_unique(),
            payer: payer.pubkey(),
            investor: investor.pubkey(),
            investor_token: Pubkey::new_unique(),
            whitelist_entry: Pubkey::new_unique(),
            amount_atomic: 1_000_000,
            proposal_id: 7,
            attestation_witness: witness,
        };
        let proposal = match action {
            InvestorAction::Deposit => build_deposit_ix(input).unwrap(),
            InvestorAction::Redemption => build_redemption_ix(input).unwrap(),
        };
        (attestation, proposal)
    }

    fn fee_mock_rpc() -> RpcClient {
        RpcClient::new_mock_with_mocks(
            "succeeds".into(),
            [(
                solana_priority_fees::ESTIMATE_METHOD,
                serde_json::json!({"priorityFeeEstimate": 42000}),
            )]
            .into(),
        )
    }

    #[rstest::rstest]
    #[case::deposit(InvestorAction::Deposit)]
    #[case::redemption(InvestorAction::Redemption)]
    #[tokio::test]
    async fn durable_nonce_transaction_fits_and_awaits_only_the_investor(
        #[case] action: InvestorAction,
    ) {
        let payer = Keypair::new();
        let investor = Keypair::new();
        let authority = Keypair::new();
        let (attestation, proposal) = sample_build(action, &payer, &investor);
        let nonce = InvestorNonce {
            account: Pubkey::new_unique(),
            authority: authority.pubkey(),
            value: Hash::new_unique(),
            context_slot: 99,
        };
        let serialized = serialize_transaction(
            &fee_mock_rpc(),
            &payer,
            NonceSigning {
                nonce,
                authority: &authority,
                investor: investor.pubkey(),
            },
            vec![attestation.clone(), proposal],
        )
        .await
        .unwrap();
        let bytes = BASE64.decode(&serialized.transaction).unwrap();
        assert!(
            bytes.len() <= MAX_TRANSACTION_SIZE,
            "{} transaction is {} bytes",
            action.label(),
            bytes.len()
        );
        assert_eq!(bytes[0], V1_PREFIX);
        let mut transaction: VersionedTransaction = wincode::deserialize_exact(&bytes).unwrap();
        assert_eq!(*transaction.message.recent_blockhash(), nonce.value);
        assert_eq!(serialized.recent_blockhash, nonce.value.to_string());
        assert_eq!(
            serialized.durable_nonce,
            DurableNonceResponse {
                account: nonce.account.into(),
                min_context_slot: 99.into(),
            }
        );

        let VersionedMessage::V1(message) = &transaction.message else {
            panic!("expected a v1 message");
        };
        let advance = &message.instructions[0];
        assert_eq!(
            message.account_keys[usize::from(advance.program_id_index)],
            system_program::ID
        );
        assert_eq!(advance.data, nonce.advance_ix().data);
        assert_eq!(message.instructions[1].data, attestation.data);
        // v1 prices in the header: no compute-budget instruction, three instructions'
        // worth of compute at 42000 µL/CU.
        assert_eq!(message.instructions.len(), 3);
        assert_eq!(message.config.compute_unit_limit, Some(600_000));
        assert_eq!(message.config.priority_fee, Some(25_200));

        // Payer and nonce authority have signed; the investor's slot is the one left.
        let data = transaction.message.serialize();
        let keys = transaction.message.static_account_keys().to_vec();
        let investor_index = keys
            .iter()
            .position(|key| *key == investor.pubkey())
            .unwrap();
        for (index, signature) in transaction.signatures.iter().enumerate() {
            if index == investor_index {
                assert_eq!(*signature, Signature::default());
            } else {
                assert!(signature.verify(keys[index].as_ref(), &data));
            }
        }
        transaction.signatures[investor_index] = investor.sign_message(&data);
        for (signature, key) in transaction.signatures.iter().zip(&keys) {
            assert!(signature.verify(key.as_ref(), &data));
        }
    }

    #[test]
    fn proposal_id_is_stable_for_same_idempotency_key() {
        let program_id = Pubkey::new_unique();
        let vault = Pubkey::new_unique();
        let investor = Pubkey::new_unique();
        let first = proposal_id_for(
            InvestorAction::Deposit,
            &program_id,
            &vault,
            &investor,
            1_000_000,
            "idem-1",
        );
        let second = proposal_id_for(
            InvestorAction::Deposit,
            &program_id,
            &vault,
            &investor,
            1_000_000,
            "idem-1",
        );
        assert_eq!(first, second);
    }

    #[test]
    fn proposal_id_changes_with_amount() {
        let program_id = Pubkey::new_unique();
        let vault = Pubkey::new_unique();
        let investor = Pubkey::new_unique();
        let first = proposal_id_for(
            InvestorAction::Deposit,
            &program_id,
            &vault,
            &investor,
            1_000_000,
            "idem-1",
        );
        let second = proposal_id_for(
            InvestorAction::Deposit,
            &program_id,
            &vault,
            &investor,
            2_000_000,
            "idem-1",
        );
        assert_ne!(first, second);
    }

    #[test]
    fn instruction_data_uses_one_byte_discriminator() {
        let data = instruction_data(
            DEPOSIT_DISCRIMINATOR,
            CreateProposalParams {
                stablecoin_amount: 1,
                proposal_id: 2,
                attestation_witness: AttestationWitness {
                    expires_at: 3,
                    nonce: [4u8; 32],
                },
            },
        )
        .expect("encode");
        assert_eq!(data[0], DEPOSIT_DISCRIMINATOR);
        assert_eq!(data.len(), 57);
        assert_eq!(&data[1..9], &1u64.to_le_bytes());
        assert_eq!(&data[9..17], &2u64.to_le_bytes());
        assert_eq!(&data[17..25], &3i64.to_le_bytes());
        assert_eq!(&data[25..57], &[4u8; 32]);
    }

    #[test]
    fn response_omits_absent_estimates() {
        let json = serde_json::to_value(BuiltInvestorTransactionResponse {
            action: "deposit",
            transaction: "abc".into(),
            proposal: Pubkey::new_unique().into(),
            proposal_id: 1.into(),
            investor: Pubkey::new_unique().into(),
            payer: Pubkey::new_unique().into(),
            amount_atomic: 1_000_000.into(),
            recent_blockhash: "hash".into(),
            durable_nonce: DurableNonceResponse {
                account: Pubkey::new_unique().into(),
                min_context_slot: 7.into(),
            },
            estimated_vtokens_atomic: None,
            estimated_usdc_atomic: None,
        })
        .unwrap();
        assert!(json.get("estimatedVtokensAtomic").is_none());
        assert!(json.get("estimatedUsdcAtomic").is_none());
        assert_eq!(json["durableNonce"]["minContextSlot"], "7");
    }

    #[test]
    fn missing_idempotency_key_is_bad_request() {
        let err = idempotency_key(&HeaderMap::new()).expect_err("missing key");
        let status = err.into_response().status();
        assert_eq!(status, StatusCode::BAD_REQUEST);
    }
}
