//! Helius priority fees for backend-built, partially signed transactions.
//!
//! Estimate before any signer sees the message. The caller supplies the final
//! blockhash (or durable nonce) after estimation, immediately before signing.

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::Instruction;
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use bff_core::redact_urls;
use serde_json::{json, Value};
use solana_compute_budget_interface::ComputeBudgetInstruction;
use solana_hash::Hash;
use solana_message::{v1, CompileError};
use solana_rpc_client::{
    api::{client_error::Error as RpcError, request::RpcRequest},
    nonblocking::rpc_client::RpcClient as AsyncRpcClient,
    rpc_client::RpcClient,
};
use solana_transaction::Transaction;

pub const ESTIMATE_METHOD: RpcRequest = RpcRequest::Custom {
    method: "getPriorityFeeEstimate",
};

/// Prices are micro-lamports per CU, not lamports per transaction. At Solana's
/// maximum 1.4M CU budget the cap is 0.0014 SOL and the fallback is 0.000014 SOL.
pub const MAX_MICRO_LAMPORTS_PER_CU: u64 = 1_000_000;
pub const FALLBACK_MICRO_LAMPORTS_PER_CU: u64 = 10_000;

const DEFAULT_INSTRUCTION_COMPUTE_UNITS: u32 = 200_000;
const MAX_COMPUTE_UNIT_LIMIT: u32 = 1_400_000;
/// 64 MiB, what a legacy transaction may load without asking.
const MAX_LOADED_ACCOUNTS_DATA_SIZE: u32 = 64 * 1024 * 1024;

/// Build an unsigned transaction using the configured RPC's Helius fee estimate.
/// An unavailable estimate (including a non-Helius/local RPC) uses a bounded
/// fallback instead of making transaction construction depend on this extension.
pub fn build_transaction(
    rpc: &RpcClient,
    payer: Pubkey,
    instructions: Vec<Instruction>,
) -> Result<Transaction, bincode::Error> {
    let params = estimate_params(payer, &instructions)?;
    let price = fee_or_fallback(rpc.send(ESTIMATE_METHOD, params));
    Ok(priced_transaction(payer, instructions, price))
}

/// [`build_transaction`] as an async v1 message, for a transaction past the legacy packet
/// limit. v1 carries its budget in the header rather than as instructions, and the runtime
/// gives it no defaults, so the limits stated are the ones a legacy transaction gets.
pub async fn build_v1_message_async(
    rpc: &AsyncRpcClient,
    payer: Pubkey,
    instructions: Vec<Instruction>,
) -> Result<v1::Message, CompileError> {
    let mut message = v1::Message::try_compile(&payer, &instructions, Hash::default())?;
    // The estimator may not decode v1, and only looks at the accounts anyway.
    let params = account_key_params(&message.account_keys);
    let price = fee_or_fallback(rpc.send(ESTIMATE_METHOD, params).await);
    message.config = v1_config(price, instructions.len());
    Ok(message)
}

/// Legacy's default: 200k CU per instruction, capped at 1.4M.
fn v1_config(micro_lamports_per_cu: u64, instructions: usize) -> v1::TransactionConfig {
    let limit = u32::try_from(instructions)
        .unwrap_or(u32::MAX)
        .saturating_mul(DEFAULT_INSTRUCTION_COMPUTE_UNITS)
        .min(MAX_COMPUTE_UNIT_LIMIT);
    // Legacy charges price × limit, rounded up to the lamport.
    let fee = (u128::from(micro_lamports_per_cu) * u128::from(limit)).div_ceil(1_000_000);
    v1::TransactionConfig::empty()
        .with_priority_fee(u64::try_from(fee).unwrap_or(u64::MAX))
        .with_compute_unit_limit(limit)
        .with_loaded_accounts_data_size_limit(MAX_LOADED_ACCOUNTS_DATA_SIZE)
}

fn account_key_params(keys: &[Pubkey]) -> Value {
    json!([{
        "accountKeys": keys.iter().map(ToString::to_string).collect::<Vec<_>>(),
        "options": { "recommended": true },
    }])
}

// The estimator inspects the transaction's accounts and instructions; the
// unsigned draft's placeholder blockhash is never submitted to the chain.
fn estimate_params(payer: Pubkey, instructions: &[Instruction]) -> Result<Value, bincode::Error> {
    let draft = Transaction::new_with_payer(instructions, Some(&payer));
    Ok(json!([{
        "transaction": BASE64.encode(bincode::serialize(&draft)?),
        "options": { "recommended": true, "transactionEncoding": "Base64" },
    }]))
}

fn fee_or_fallback(response: Result<Value, RpcError>) -> u64 {
    match response {
        Ok(value) => {
            if let Some(estimate) = value["priorityFeeEstimate"].as_f64() {
                if estimate.is_finite() && estimate >= 0.0 {
                    let price = estimate.ceil().min(MAX_MICRO_LAMPORTS_PER_CU as f64) as u64;
                    if estimate > MAX_MICRO_LAMPORTS_PER_CU as f64 {
                        tracing::warn!(estimate, price, "Helius priority fee capped");
                    }
                    return price;
                }
            }
            // Don't log the provider's response; it can echo its credentialed URL.
            tracing::warn!("invalid Helius priority fee estimate; using fallback");
        }
        Err(error) => {
            tracing::warn!(error = %redact_urls(&error), "Helius priority fee unavailable; using fallback");
        }
    }
    FALLBACK_MICRO_LAMPORTS_PER_CU
}

fn priced_transaction(payer: Pubkey, instructions: Vec<Instruction>, price: u64) -> Transaction {
    Transaction::new_with_payer(&priced_instructions(instructions, price), Some(&payer))
}

fn priced_instructions(mut instructions: Vec<Instruction>, price: u64) -> Vec<Instruction> {
    let fee_instruction = ComputeBudgetInstruction::set_compute_unit_price(price);
    // Replace a previously supplied price instead of producing a duplicate
    // compute-budget instruction. Keep other budget settings intact.
    if let Some(existing) = instructions.iter_mut().find(|ix| {
        ix.program_id == fee_instruction.program_id
            && ix.data.first() == fee_instruction.data.first()
    }) {
        *existing = fee_instruction;
    } else {
        // Compute-budget instructions apply to the whole transaction, including
        // instructions before them. Appending preserves AdvanceNonceAccount at
        // index zero and the indices in Ed25519 attestation instructions.
        instructions.push(fee_instruction);
    }
    instructions
}

#[cfg(test)]
mod tests {
    use super::*;
    use anchor_lang::solana_program::{instruction::AccountMeta, system_instruction};

    fn transfer(payer: Pubkey) -> Instruction {
        system_instruction::transfer(&payer, &Pubkey::new_unique(), 100)
    }

    fn price(transaction: &Transaction) -> u64 {
        let ix = transaction.message.instructions.last().unwrap();
        assert_eq!(
            ix.program_id(&transaction.message.account_keys),
            &solana_compute_budget_interface::ID,
        );
        assert_eq!(ix.data[0], 3);
        u64::from_le_bytes(ix.data[1..].try_into().unwrap())
    }

    #[test]
    fn request_contains_the_unsigned_transaction_and_recommended_base64_options() {
        let payer = Pubkey::new_unique();
        let instructions = vec![transfer(payer)];
        let params = estimate_params(payer, &instructions).unwrap();
        assert_eq!(params[0]["options"]["recommended"], true);
        assert_eq!(params[0]["options"]["transactionEncoding"], "Base64");
        let bytes = BASE64
            .decode(params[0]["transaction"].as_str().unwrap())
            .unwrap();
        let decoded: Transaction = bincode::deserialize(&bytes).unwrap();
        assert_eq!(
            decoded,
            Transaction::new_with_payer(&instructions, Some(&payer))
        );
    }

    #[test]
    fn blocking_builder_applies_the_rounded_estimate_before_signing() {
        let rpc = RpcClient::new_mock_with_mocks(
            "succeeds",
            [(ESTIMATE_METHOD, json!({"priorityFeeEstimate": 12345.1}))].into(),
        );
        let payer = Pubkey::new_unique();
        let transaction = build_transaction(&rpc, payer, vec![transfer(payer)]).unwrap();
        assert_eq!(price(&transaction), 12346);
        assert_eq!(transaction.message.account_keys[0], payer);
        assert!(transaction
            .signatures
            .iter()
            .all(|s| *s == Default::default()));
    }

    #[tokio::test]
    async fn v1_builder_states_the_budget_a_legacy_transaction_gets() {
        let rpc = AsyncRpcClient::new_mock_with_mocks(
            "succeeds".into(),
            [(ESTIMATE_METHOD, json!({"priorityFeeEstimate": 4321}))].into(),
        );
        let payer = Pubkey::new_unique();
        let instructions = vec![transfer(payer), transfer(payer)];
        let message = build_v1_message_async(&rpc, payer, instructions)
            .await
            .unwrap();
        assert_eq!(message.account_keys[0], payer);
        assert_eq!(
            message.instructions.len(),
            2,
            "no compute-budget instructions"
        );
        assert_eq!(message.config.compute_unit_limit, Some(400_000));
        // 4321 µL × 400k CU = 1728.4 lamports.
        assert_eq!(message.config.priority_fee, Some(1729));
        assert_eq!(
            message.config.loaded_accounts_data_size_limit,
            Some(MAX_LOADED_ACCOUNTS_DATA_SIZE)
        );
    }

    #[test]
    fn v1_compute_limit_is_capped() {
        let config = v1_config(MAX_MICRO_LAMPORTS_PER_CU, 64);
        assert_eq!(config.compute_unit_limit, Some(MAX_COMPUTE_UNIT_LIMIT));
        assert_eq!(config.priority_fee, Some(1_400_000));
    }

    #[test]
    fn account_key_request_lists_the_keys() {
        let key = Pubkey::new_unique();
        let params = account_key_params(&[key]);
        assert_eq!(params[0]["accountKeys"][0], key.to_string());
        assert_eq!(params[0]["options"]["recommended"], true);
    }

    #[test]
    fn invalid_estimates_and_rpc_errors_use_the_fallback() {
        for response in [
            Value::Null,
            json!({}),
            json!({"priorityFeeEstimate": null}),
            json!({"priorityFeeEstimate": "12000"}),
            json!({"priorityFeeEstimate": -1}),
        ] {
            assert_eq!(
                fee_or_fallback(Ok(response)),
                FALLBACK_MICRO_LAMPORTS_PER_CU
            );
        }
        assert_eq!(
            fee_or_fallback(Err(RpcError::from(
                solana_rpc_client::api::client_error::ErrorKind::Custom("method not found".into()),
            ))),
            FALLBACK_MICRO_LAMPORTS_PER_CU,
        );
    }

    #[test]
    fn zero_is_valid_and_large_estimates_are_capped_in_micro_lamports() {
        assert_eq!(fee_or_fallback(Ok(json!({"priorityFeeEstimate": 0}))), 0);
        for estimate in [1_000_001.0, 1e20] {
            assert_eq!(
                fee_or_fallback(Ok(json!({"priorityFeeEstimate": estimate}))),
                MAX_MICRO_LAMPORTS_PER_CU,
            );
        }
    }

    #[test]
    fn nonce_advance_and_original_instruction_indices_are_preserved() {
        let payer = Pubkey::new_unique();
        let nonce = Pubkey::new_unique();
        let instructions = vec![
            system_instruction::advance_nonce_account(&nonce, &payer),
            Instruction {
                program_id: Pubkey::new_unique(),
                accounts: vec![AccountMeta::new_readonly(payer, true)],
                data: vec![7],
            },
        ];
        let transaction = priced_transaction(payer, instructions.clone(), 25000);
        for (index, original) in instructions.iter().enumerate() {
            let ix = &transaction.message.instructions[index];
            assert_eq!(
                transaction.message.program_id(index),
                Some(&original.program_id)
            );
            assert_eq!(ix.data, original.data);
            for (account, original_account) in ix.accounts.iter().zip(&original.accounts) {
                assert_eq!(
                    transaction.message.account_keys[*account as usize],
                    original_account.pubkey
                );
            }
        }
        assert_eq!(price(&transaction), 25000);
    }

    #[test]
    fn an_existing_price_is_replaced_without_changing_the_compute_limit() {
        let payer = Pubkey::new_unique();
        let limit = ComputeBudgetInstruction::set_compute_unit_limit(300_000);
        let transaction = priced_transaction(
            payer,
            vec![
                limit.clone(),
                transfer(payer),
                ComputeBudgetInstruction::set_compute_unit_price(99),
            ],
            12000,
        );
        assert_eq!(transaction.message.instructions.len(), 3);
        assert_eq!(transaction.message.instructions[0].data, limit.data);
        assert_eq!(price(&transaction), 12000);
    }
}
