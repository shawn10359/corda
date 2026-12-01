//! Request and response bodies. Each has only the fields the workspace uses, so DFNS changing
//! other fields doesn't break decoding.

use serde::{de::Error as _, Deserialize, Deserializer, Serialize};
use solana_message::Message;
use solana_transaction::{versioned::VersionedTransaction, Transaction};

use crate::Error;

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Wallet {
    pub id: String,
    /// The on-chain address. Absent while DFNS is still creating the wallet.
    pub address: Option<String>,
    pub name: Option<String>,
    /// The key the wallet signs with. Signature requests go to this key.
    pub signing_key: SigningKey,
}

#[derive(Debug, Clone, Deserialize)]
pub struct SigningKey {
    pub id: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct WalletPage {
    pub items: Vec<Wallet>,
    pub next_page_token: Option<String>,
}

/// What a key is asked to sign.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "kind")]
pub enum SignatureRequestBody {
    /// An unsigned transaction, returned with the key's signature added. For Solana the
    /// signature slots must already be there but zeroed.
    #[serde(rename_all = "camelCase")]
    Transaction {
        blockchain_kind: BlockchainKind,
        #[serde(with = "const_hex::serde")]
        transaction: Vec<u8>,
    },
}

// Transactions are encoded with wincode rather than bincode: serde's encoding of a v1 message is
// not its wire format, and for legacy and v0 the two produce the same bytes.
impl SignatureRequestBody {
    pub fn from_message(message: Message) -> Result<Self, Error> {
        Self::from_transaction(&Transaction::new_unsigned(message))
    }

    pub fn from_transaction(transaction: &Transaction) -> Result<Self, Error> {
        Ok(SignatureRequestBody::Transaction {
            blockchain_kind: BlockchainKind::Solana,
            transaction: wincode::serialize(transaction).map_err(Error::EncodeTransaction)?,
        })
    }

    pub fn from_versioned_transaction(transaction: &VersionedTransaction) -> Result<Self, Error> {
        Ok(SignatureRequestBody::Transaction {
            blockchain_kind: BlockchainKind::Solana,
            transaction: wincode::serialize(transaction).map_err(Error::EncodeTransaction)?,
        })
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum BlockchainKind {
    Solana,
}

/// A request for a key's signature, and its status. If the key's policies need approval, the
/// request stays `Pending` until approvers decide.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SignatureRequest {
    pub id: String,
    pub status: SignatureStatus,
    /// Why a request was rejected or failed.
    pub reason: Option<String>,
    pub request_body: SignatureRequestBody,
    /// The signed transaction, once the status is `Signed` or later.
    #[serde(default, deserialize_with = "optional_hex")]
    pub signed_data: Option<Vec<u8>>,
}

impl SignatureRequest {
    pub fn signed_transaction(&self) -> Result<Transaction, Error> {
        let signed_data = self
            .signed_data
            .as_deref()
            .ok_or(Error::NoSignedTransaction)?;
        wincode::deserialize(signed_data).map_err(Error::DecodeTransaction)
    }

    pub fn signed_versioned_transaction(&self) -> Result<VersionedTransaction, Error> {
        let signed_data = self
            .signed_data
            .as_deref()
            .ok_or(Error::NoSignedTransaction)?;
        wincode::deserialize(signed_data).map_err(Error::DecodeTransaction)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
pub enum SignatureStatus {
    Pending,
    Executing,
    Signed,
    /// Only for requests DFNS broadcast itself.
    Confirmed,
    Failed,
    Rejected,
}

impl SignatureStatus {
    /// Whether the request may still change, so it's worth checking again later.
    pub fn is_in_progress(self) -> bool {
        matches!(self, SignatureStatus::Pending | SignatureStatus::Executing)
    }
}

/// Optional `0x`-prefixed hex, which `const_hex::serde` has no adapter for.
fn optional_hex<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<Vec<u8>>, D::Error> {
    Option::<String>::deserialize(deserializer)?
        .map(|text| const_hex::decode(text).map_err(D::Error::custom))
        .transpose()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signature_request_decodes_from_a_pending_response() {
        let request: SignatureRequest = serde_json::from_str(
            r#"{
                "id": "sig-4sfvl-f4iha-umighfi3hk4t54dr",
                "keyId": "key-01k2g-ds3kg-estrolrdvlghqg61",
                "status": "Pending",
                "requestBody": {"kind": "Transaction", "blockchainKind": "Solana", "transaction": "0x0102ff"},
                "dateRequested": "2026-09-30T10:00:00.000Z"
            }"#,
        )
        .unwrap();
        assert_eq!(request.status, SignatureStatus::Pending);
        assert_eq!(request.signed_data, None);
        assert_eq!(
            request.request_body,
            SignatureRequestBody::Transaction {
                blockchain_kind: BlockchainKind::Solana,
                transaction: vec![1, 2, 255],
            }
        );
    }

    #[test]
    fn signed_data_decodes_with_or_without_the_prefix() {
        for signed_data in ["0xabcd", "abcd"] {
            let request: SignatureRequest = serde_json::from_value(serde_json::json!({
                "id": "sig-1",
                "status": "Signed",
                "requestBody": {"kind": "Transaction", "blockchainKind": "Solana", "transaction": "0x00"},
                "signedData": signed_data,
            }))
            .unwrap();
            assert_eq!(request.signed_data, Some(vec![0xab, 0xcd]));
        }
    }

    #[test]
    fn transaction_body_encodes_as_dfns_expects() {
        let body = SignatureRequestBody::Transaction {
            blockchain_kind: BlockchainKind::Solana,
            transaction: vec![0, 1, 0xfe],
        };
        assert_eq!(
            serde_json::to_value(&body).unwrap(),
            serde_json::json!({"kind": "Transaction", "blockchainKind": "Solana", "transaction": "0x0001fe"})
        );
    }

    #[test]
    fn signed_transaction_round_trips_the_requested_transaction() {
        let message = Message::new(&[], None);
        let SignatureRequestBody::Transaction { transaction, .. } =
            SignatureRequestBody::from_message(message.clone()).unwrap();
        let request = SignatureRequest {
            id: "sig-1".to_owned(),
            status: SignatureStatus::Signed,
            reason: None,
            request_body: SignatureRequestBody::Transaction {
                blockchain_kind: BlockchainKind::Solana,
                transaction: transaction.clone(),
            },
            signed_data: Some(transaction),
        };
        assert_eq!(
            request.signed_transaction().unwrap(),
            Transaction::new_unsigned(message)
        );
    }

    #[test]
    fn signed_transaction_fails_without_signed_data() {
        let request = SignatureRequest {
            id: "sig-1".to_owned(),
            status: SignatureStatus::Signed,
            reason: None,
            request_body: SignatureRequestBody::Transaction {
                blockchain_kind: BlockchainKind::Solana,
                transaction: vec![],
            },
            signed_data: None,
        };
        assert!(matches!(
            request.signed_transaction(),
            Err(Error::NoSignedTransaction)
        ));
    }

    #[test]
    fn signed_versioned_transaction_round_trips_a_v1_transaction_in_its_wire_format() {
        let payer = solana_message::Address::from([1; 32]);
        let message = solana_message::v1::Message::try_compile(
            &payer,
            &[],
            solana_transaction::Hash::new_from_array([2; 32]),
        )
        .unwrap();
        let unsigned = VersionedTransaction {
            signatures: vec![Default::default()],
            message: solana_message::VersionedMessage::V1(message),
        };
        let SignatureRequestBody::Transaction { transaction, .. } =
            SignatureRequestBody::from_versioned_transaction(&unsigned).unwrap();
        assert_eq!(
            transaction[0],
            solana_message::v1::V1_PREFIX,
            "a v1 transaction starts with its message; its signatures follow, unprefixed"
        );
        let request = SignatureRequest {
            id: "sig-1".to_owned(),
            status: SignatureStatus::Signed,
            reason: None,
            request_body: SignatureRequestBody::Transaction {
                blockchain_kind: BlockchainKind::Solana,
                transaction: transaction.clone(),
            },
            signed_data: Some(transaction),
        };
        assert_eq!(request.signed_versioned_transaction().unwrap(), unsigned);
    }
}
