//! v1 transactions, which allow 4096 bytes where legacy ones allow 1232.

use anchor_lang::solana_program::{instruction::Instruction, pubkey::Pubkey};
use solana_keypair::{Keypair, Signer};
use solana_message::{
    v1::{self, TransactionConfig},
    VersionedMessage,
};
use solana_signature::Signature;
use solana_transaction::{versioned::VersionedTransaction, Hash};

pub fn build_v1_tx_signed_by_payer(
    instructions: &[Instruction],
    payer: &Keypair,
    nonce_value: Hash,
    config: TransactionConfig,
) -> Result<VersionedTransaction, String> {
    let message =
        v1::Message::try_compile_with_config(&payer.pubkey(), instructions, nonce_value, config)
            .map_err(|e| format!("compile the transaction: {e}"))?;
    let mut transaction = unsigned_tx(VersionedMessage::V1(message));
    let size = wincode::serialize(&transaction)
        .map_err(|e| format!("serialize the transaction: {e}"))?
        .len();
    if size > v1::MAX_TRANSACTION_SIZE {
        return Err(format!(
            "the transaction is {size} bytes, over the {} byte limit",
            v1::MAX_TRANSACTION_SIZE
        ));
    }
    let index = signer_index(&transaction, payer.pubkey())
        .ok_or_else(|| "the payer is not among the transaction's signers".to_string())?;
    transaction.signatures[index] = payer.sign_message(&transaction.message.serialize());
    Ok(transaction)
}

pub fn unsigned_tx(message: VersionedMessage) -> VersionedTransaction {
    let signature_count = usize::from(message.header().num_required_signatures);
    VersionedTransaction {
        signatures: vec![Signature::default(); signature_count],
        message,
    }
}

pub fn signer_index(transaction: &VersionedTransaction, key: Pubkey) -> Option<usize> {
    let signer_count = usize::from(transaction.message.header().num_required_signatures);
    transaction.message.static_account_keys()[..signer_count]
        .iter()
        .position(|signer| *signer == key)
}
