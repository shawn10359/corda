use std::{collections::HashMap, thread::sleep, time::Duration};

use anchor_lang::solana_program::pubkey::Pubkey;
use dfns_client::{DfnsClient, SignatureRequest, SignatureRequestBody, SignatureStatus, Wallet};
use retry_prompt::retry;
use solana_message::VersionedMessage;
use solana_signature::Signature;
use solana_transaction::versioned::VersionedTransaction;
use tokio::runtime::Runtime;

use crate::{
    display,
    transaction::{signer_index, unsigned_tx},
    types::{NamedSigner, SignerKind},
    Error,
};

const POLL_INTERVAL: Duration = Duration::from_secs(5);

pub fn require_client_for_dfns_signers(
    client: Option<&DfnsClient>,
    signers: &[NamedSigner],
) -> Result<(), Error> {
    if let Some(signer) = signers.iter().find(|s| s.kind == SignerKind::DFNS) {
        if client.is_none() {
            return Err(format!(
                "{} signs with DFNS, but no DFNS client was given",
                signer.name
            )
            .into());
        }
    }
    Ok(())
}

pub fn fetch_dfns_key_ids(
    runtime: &Runtime,
    client: &DfnsClient,
    signers: &[NamedSigner],
) -> Result<HashMap<Pubkey, String>, Error> {
    let wallets = retry("listing DFNS wallets", || {
        runtime
            .block_on(client.list_wallets())
            .map_err(|e| Error::Failed(format!("list DFNS wallets: {e}")))
    })?;
    signers
        .iter()
        .filter(|signer| signer.kind == SignerKind::DFNS)
        .map(|signer| {
            let key_id = find_signing_key_id(&wallets, signer)?;
            Ok((signer.key, key_id.to_string()))
        })
        .collect()
}

fn find_signing_key_id<'a>(wallets: &'a [Wallet], signer: &NamedSigner) -> Result<&'a str, Error> {
    let address = signer.key.to_string();
    wallets
        .iter()
        .find(|wallet| wallet.address.as_deref() == Some(address.as_str()))
        .map(|wallet| wallet.signing_key.id.as_str())
        .ok_or_else(|| {
            format!(
                "no DFNS wallet visible to this token has {}'s address {}",
                signer.name, signer.key
            )
            .into()
        })
}

pub fn sign_with_dfns(
    runtime: &Runtime,
    client: &DfnsClient,
    key_id: &str,
    transaction: &mut VersionedTransaction,
    signer: &NamedSigner,
) -> Result<(), Error> {
    // DFNS signs an unsigned transaction: zero-filled placeholders for every signer (including the
    // payer).
    let body =
        SignatureRequestBody::from_versioned_transaction(&unsigned_tx(transaction.message.clone()))
            .map_err(|e| e.to_string())?;
    let request = runtime
        .block_on(client.generate_signature(key_id, &body))
        .map_err(|e| format!("request {}'s DFNS signature: {e}", signer.name))?;
    display::print_dfns_signature_requested(&signer.name, &request.id);
    let request = wait_for_dfns_approval(runtime, client, key_id, request)?;
    let (signature_index, signature) = validate_signed_request(&request, transaction, signer)?;
    transaction.signatures[signature_index] = signature;
    Ok(())
}

fn wait_for_dfns_approval(
    runtime: &Runtime,
    client: &DfnsClient,
    key_id: &str,
    mut request: SignatureRequest,
) -> Result<SignatureRequest, Error> {
    while request.status.is_in_progress() {
        sleep(POLL_INTERVAL);
        match runtime.block_on(client.get_signature(key_id, &request.id)) {
            Ok(latest) => {
                if latest.status != request.status {
                    display::print_dfns_status(&latest.id, latest.status);
                }
                request = latest;
            }
            Err(e) if e.is_transient() => display::print_dfns_check_failed(&request.id, e),
            Err(e) => return Err(format!("check DFNS request {}: {e}", request.id).into()),
        }
    }
    Ok(request)
}

fn validate_signed_request(
    request: &SignatureRequest,
    expected_tx: &VersionedTransaction,
    signer: &NamedSigner,
) -> Result<(usize, Signature), Error> {
    validate_request_status(request)?;

    let signed_tx = request
        .signed_versioned_transaction()
        .map_err(|e| e.to_string())?;
    validate_signed_message(&signed_tx.message, &expected_tx.message)?;

    let signature_index = signer_index(expected_tx, signer.key)
        .ok_or_else(|| format!("{} is not among the transaction's signers", signer.name))?;
    let signature = *signed_tx
        .signatures
        .get(signature_index)
        .ok_or_else(|| "DFNS returned a transaction without the requested signature".to_string())?;
    validate_signature(&expected_tx.message.serialize(), &signature, signer)?;

    Ok((signature_index, signature))
}

fn validate_request_status(request: &SignatureRequest) -> Result<(), Error> {
    if !matches!(
        request.status,
        SignatureStatus::Signed | SignatureStatus::Confirmed,
    ) {
        return Err(format!(
            "DFNS request {} was {:?}: {}",
            request.id,
            request.status,
            request.reason.as_deref().unwrap_or("no reason given")
        )
        .into());
    }
    Ok(())
}

fn validate_signed_message(
    signed_tx_message: &VersionedMessage,
    expected_tx_message: &VersionedMessage,
) -> Result<(), Error> {
    if signed_tx_message != expected_tx_message {
        return Err("DFNS signed a different message than the one requested"
            .to_string()
            .into());
    }
    Ok(())
}

fn validate_signature(
    expected_message_data: &[u8],
    signature: &Signature,
    signer: &NamedSigner,
) -> Result<(), Error> {
    if !signature.verify(signer.key.as_ref(), expected_message_data) {
        return Err(format!(
            "DFNS's signature does not verify against {}'s key {}",
            signer.name, signer.key
        )
        .into());
    }
    Ok(())
}
