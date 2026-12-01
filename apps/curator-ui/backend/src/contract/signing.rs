use std::sync::Arc;

use bff_core::redact_urls;
use solana_keypair::{Keypair, Signer};
use solana_rpc_client::rpc_client::RpcClient;
use solana_transaction::Transaction;

use anchor_lang::prelude::Pubkey;

use crate::config::{BackendSigningSettings, CuratorContractSettings};

use super::error::ContractError;
use super::rpc::rpc_client;
use super::{PreparedCuratorTransaction, SignedCuratorTransaction};

/// Sign with the payer plus whoever authorizes the operation, then submit.
pub(super) fn sign_prepared_transaction(
    rpc: &RpcClient,
    payer: &Keypair,
    signer: &Keypair,
    prepared: PreparedCuratorTransaction,
) -> Result<SignedCuratorTransaction, ContractError> {
    let mut transaction = prepared.transaction;
    transaction
        .try_partial_sign(&[payer, signer], transaction.message.recent_blockhash)
        .map_err(|error| format!("sign prepared transaction: {error}"))?;
    let signature = rpc
        .send_and_confirm_transaction(&transaction)
        .map(|signature| signature.to_string())
        .map_err(|error| format!("send signed curator transaction: {}", redact_urls(&error)))?;

    Ok(SignedCuratorTransaction {
        action: prepared.action,
        label: prepared.label,
        description: prepared.description,
        signature,
        signer: signer.pubkey().into(),
    })
}

/// Build, sign and submit an instruction that is [`Custodiable::LocalOnly`], with the vToken
/// whitelist key.
pub(super) fn submit_local(
    settings: &CuratorContractSettings,
    signing: &BackendSigningSettings,
    build: impl FnOnce(
        &CuratorContractSettings,
        &RpcClient,
        Pubkey,
    ) -> Result<PreparedCuratorTransaction, ContractError>,
) -> Result<SignedCuratorTransaction, ContractError> {
    let keypair = signing.vtoken_whitelist();
    let rpc = rpc_client(settings);
    let prepared = build(settings, &rpc, keypair.pubkey())?;
    sign_prepared_transaction(&rpc, signing.payer(), keypair, prepared)
}

/// Add every signature the backend can supply to a transaction it hands back for
/// someone else to complete, leaving only the one it has no key for.
///
/// **Every** `/prepare` route has to go through this: neither a custody wallet nor a
/// curator's browser can sign as the fee payer, so a transaction handed out without
/// that signature is unlandable.
///
/// Partial rather than full signing — the message is already final, `expires_at` and
/// the nonce included, so signing it now and the recipient signing it later cover
/// identical bytes.
pub(crate) fn backend_signed(
    mut prepared: PreparedCuratorTransaction,
    payer: &Keypair,
    nonce_authority: Option<&Arc<Keypair>>,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let mut signers = vec![payer];
    if let Some(authority) = nonce_authority {
        signers.push(authority);
    }
    let sign = |transaction: &mut Transaction| {
        let blockhash = transaction.message.recent_blockhash;
        transaction
            .try_partial_sign(&signers, blockhash)
            .map_err(|error| ContractError::from(format!("sign prepared transaction: {error}")))
    };
    sign(&mut prepared.transaction)?;
    if let Some(prerequisite) = prepared.prerequisite.as_mut() {
        // Only the payer signs an ATA prerequisite, including when the main
        // transaction also needs the backend's nonce-authority signature.
        prerequisite
            .try_partial_sign(&[payer], prerequisite.message.recent_blockhash)
            .map_err(|error| format!("sign prerequisite transaction: {error}"))?;
    }
    for step in &mut prepared.steps {
        sign(&mut step.transaction)?;
    }
    Ok(prepared)
}

#[cfg(test)]
mod tests {
    use super::super::transaction::blockhash_transaction;
    use super::*;
    use anchor_lang::solana_program::{
        instruction::{AccountMeta, Instruction},
        system_instruction::advance_nonce_account,
    };
    use solana_hash::Hash;
    use solana_transaction::Transaction;
    use spl_associated_token_account::instruction::create_associated_token_account_idempotent;

    /// Build the custody-shaped transaction the backend hands back: the payer
    /// pays, the nonce authority advances the nonce, and the custody wallet
    /// authorizes the vault operation.
    fn custody_prepared(
        payer: Pubkey,
        nonce_authority: Pubkey,
        custody: Pubkey,
    ) -> PreparedCuratorTransaction {
        let nonce_account = Pubkey::new_unique();
        let mut transaction = Transaction::new_with_payer(
            &[
                advance_nonce_account(&nonce_account, &nonce_authority),
                Instruction {
                    program_id: Pubkey::new_unique(),
                    accounts: vec![AccountMeta::new_readonly(custody, true)],
                    data: vec![1],
                },
            ],
            Some(&payer),
        );
        transaction.message.recent_blockhash = Hash::new_from_array([5u8; 32]);
        PreparedCuratorTransaction {
            expires_at: None,
            prerequisite: None,
            action: "execute-proxy".to_string(),
            label: "Update vault config".to_string(),
            description: "test".to_string(),
            transaction,
            steps: Vec::new(),
        }
    }

    fn signed_by(transaction: &Transaction, key: Pubkey) -> bool {
        let slot = transaction
            .message
            .account_keys
            .iter()
            .position(|candidate| *candidate == key)
            .expect("key is a required signer");
        transaction.signatures[slot] != Default::default()
    }

    /// The backend holds both keys precisely so the custody wallet needs neither SOL
    /// nor power over the nonce account.
    #[test]
    fn custody_transaction_carries_the_backend_signatures_but_not_the_custodian_s() {
        let payer = Keypair::new();
        let authority = Arc::new(Keypair::new());
        let custody = Pubkey::new_unique();
        let prepared = custody_prepared(payer.pubkey(), authority.pubkey(), custody);

        let result = backend_signed(prepared, &payer, Some(&authority))
            .expect("partial sign")
            .transaction;

        assert!(
            signed_by(&result, payer.pubkey()),
            "the backend must sign as the fee payer"
        );
        assert!(
            signed_by(&result, authority.pubkey()),
            "the backend must sign the nonce advance"
        );
        assert!(
            !signed_by(&result, custody),
            "the custody signature must still be outstanding"
        );
    }

    /// Paid for in that shape too, so the custody wallet holds no SOL either way.
    #[test]
    fn custody_transaction_without_a_nonce_still_carries_the_payer_signature() {
        let payer = Keypair::new();
        let custody = Pubkey::new_unique();
        let mut transaction = Transaction::new_with_payer(
            &[Instruction {
                program_id: Pubkey::new_unique(),
                accounts: vec![AccountMeta::new_readonly(custody, true)],
                data: vec![1],
            }],
            Some(&payer.pubkey()),
        );
        transaction.message.recent_blockhash = Hash::new_from_array([5u8; 32]);
        let prepared = PreparedCuratorTransaction {
            expires_at: None,
            prerequisite: None,
            action: "execute-proxy".to_string(),
            label: "Update vault config".to_string(),
            description: "test".to_string(),
            transaction,
            steps: Vec::new(),
        };

        let result = backend_signed(prepared, &payer, None)
            .expect("partial sign")
            .transaction;

        assert!(signed_by(&result, payer.pubkey()));
        assert!(!signed_by(&result, custody));
    }

    #[test]
    fn a_nonce_transaction_can_have_a_payer_only_prerequisite() {
        let payer = Keypair::new();
        let authority = Arc::new(Keypair::new());
        let custody = Pubkey::new_unique();
        let mut prepared = custody_prepared(payer.pubkey(), authority.pubkey(), custody);
        let rpc = RpcClient::new_mock("succeeds");
        prepared.prerequisite = Some(
            blockhash_transaction(
                &rpc,
                payer.pubkey(),
                vec![create_associated_token_account_idempotent(
                    &payer.pubkey(),
                    &custody,
                    &Pubkey::new_unique(),
                    &spl_token::ID,
                )],
            )
            .unwrap(),
        );

        let signed = backend_signed(prepared, &payer, Some(&authority)).unwrap();
        let prerequisite = signed.prerequisite.unwrap();
        assert_eq!(prerequisite.signatures.len(), 1);
        assert!(prerequisite.signatures[0]
            .verify(payer.pubkey().as_ref(), &prerequisite.message_data()));
        assert!(signed_by(&signed.transaction, payer.pubkey()));
        assert!(signed_by(&signed.transaction, authority.pubkey()));
        assert!(!signed_by(&signed.transaction, custody));
    }
}
