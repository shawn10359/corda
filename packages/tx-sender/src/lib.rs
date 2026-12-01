//! Sends transactions, retrying against a fresh blockhash and a constant backoff, with an
//! optional priority fee bid on every attempt.

mod redact;
pub use redact::redact_urls;

use std::borrow::Cow;
use std::time::Duration;

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::Instruction;
use solana_compute_budget_interface::ComputeBudgetInstruction;
use solana_keypair::{Keypair, Signer};
use solana_rpc_client::api::client_error::Error as ClientError;
use solana_rpc_client::rpc_client::{RpcClient, SerializableTransaction};
use solana_signature::Signature;
use solana_transaction::Transaction;
use thiserror::Error;

/// The deploy tooling's priority fee, in micro-lamports per compute unit. Keep it in step with
/// `COMPUTE_UNIT_PRICE_MICRO_LAMPORTS` in `scripts/lib/common.sh`.
pub const DEFAULT_COMPUTE_UNIT_PRICE: u64 = 100_000;

#[derive(Clone, Copy, Debug)]
pub struct SendTxParams {
    pub max_attempts: u32,
    pub retry_backoff: Duration,
    pub compute_unit_price: Option<u64>,
}

#[derive(Debug, Error)]
pub enum SendTxError {
    #[error("payer {payer} must be included in signers")]
    InvalidSigners { payer: Pubkey },

    #[error("max_attempts must be at least 1, got 0")]
    NoAttempts,

    #[error("gave up after {attempts} attempts: {}", redact_urls(source))]
    Exhausted {
        attempts: u32,
        #[source]
        source: ClientError,
    },
}

pub fn send_tx_with_retries(
    client: &RpcClient,
    payer: &Keypair,
    ixs: &[Instruction],
    signers: &[&Keypair],
    params: SendTxParams,
    label: Option<&str>,
) -> Result<Signature, SendTxError> {
    let prefix = match label {
        Some(label) => format!("tx-sender[{label}]"),
        None => "tx-sender".to_string(),
    };

    check_payer_in_signers(signers, payer)?;
    if params.max_attempts == 0 {
        return Err(SendTxError::NoAttempts);
    }

    let priced_ixs = add_priority_fee_to_ixs(ixs, params.compute_unit_price);

    let mut last_error = None;
    for attempt in 1..=params.max_attempts {
        let blockhash = match client.get_latest_blockhash() {
            Ok(blockhash) => blockhash,
            Err(e) => {
                eprintln!(
                    "{prefix}: attempt {attempt}/{} failed to get latest blockhash: {}",
                    params.max_attempts,
                    redact_urls(&e)
                );
                last_error = Some(e);
                std::thread::sleep(params.retry_backoff);
                continue;
            }
        };
        let transaction = Transaction::new_signed_with_payer(
            priced_ixs.as_ref(),
            Some(&payer.pubkey()),
            signers,
            blockhash,
        );

        match client.send_and_confirm_transaction(&transaction) {
            Ok(signature) => {
                eprintln!("{prefix}: landed: {signature}");
                return Ok(signature);
            }
            Err(e) => {
                eprintln!(
                    "{prefix}: attempt {attempt}/{} failed: {}",
                    params.max_attempts,
                    redact_urls(&e)
                );
                last_error = Some(e);
                if attempt < params.max_attempts {
                    std::thread::sleep(params.retry_backoff);
                }
            }
        }
    }
    Err(SendTxError::Exhausted {
        attempts: params.max_attempts,
        source: last_error
            .expect("max_attempts == 0 was already rejected above, so the loop ran at least once"),
    })
}

fn check_payer_in_signers(signers: &[&Keypair], payer: &Keypair) -> Result<(), SendTxError> {
    if !signers
        .iter()
        .any(|signer| signer.pubkey() == payer.pubkey())
    {
        return Err(SendTxError::InvalidSigners {
            payer: payer.pubkey(),
        });
    }
    Ok(())
}

/// Prepends a `set_compute_unit_price` instruction to `ixs` when `compute_unit_price` is set.
pub fn add_priority_fee_to_ixs(
    ixs: &[Instruction],
    compute_unit_price: Option<u64>,
) -> Cow<'_, [Instruction]> {
    match compute_unit_price {
        Some(price) => {
            let mut all = vec![ComputeBudgetInstruction::set_compute_unit_price(price)];
            all.extend_from_slice(ixs);
            Cow::Owned(all)
        }
        None => Cow::Borrowed(ixs),
    }
}

/// Prepends a `set_compute_unit_limit` instruction to `ixs` when `compute_unit_limit` is set.
pub fn add_compute_unit_limit_to_ixs(
    ixs: &[Instruction],
    compute_unit_limit: Option<u32>,
) -> Cow<'_, [Instruction]> {
    match compute_unit_limit {
        Some(limit) => {
            let mut all = vec![ComputeBudgetInstruction::set_compute_unit_limit(limit)];
            all.extend_from_slice(ixs);
            Cow::Owned(all)
        }
        None => Cow::Borrowed(ixs),
    }
}

pub fn send_signed_tx(
    client: &RpcClient,
    transaction: &impl SerializableTransaction,
    label: &str,
) -> Result<Signature, String> {
    let send_error = match client.send_and_confirm_transaction(transaction) {
        Ok(signature) => return Ok(signature),
        Err(e) => e,
    };
    let signature = *transaction.get_signature();
    match has_tx_landed(client, &signature) {
        Ok(true) => Ok(signature),
        Ok(false) => Err(format!("{label} {signature} did not land: {send_error}")),
        Err(status_error) => Err(format!(
            "{label} {signature} may not have landed: {send_error}; {status_error}"
        )),
    }
}

pub fn has_tx_landed(client: &RpcClient, signature: &Signature) -> Result<bool, String> {
    client
        .get_signature_status_with_commitment_and_history(signature, client.commitment(), true)
        .map(|status| matches!(status, Some(Ok(()))))
        .map_err(|e| format!("read transaction {signature}'s status: {e}"))
}
