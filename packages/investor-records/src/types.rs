use serde::{Deserialize, Serialize};
use serde_json::Value;
use time::OffsetDateTime;

const DID_PREFIX: &str = "did:privy:";
const DID_MAX_LEN: usize = 128;
const PUBKEY_BYTES: usize = 32;
const PUBKEY_MIN_CHARS: usize = 32;
const PUBKEY_MAX_CHARS: usize = 44;
const REQUEST_GUARD_LEN: usize = 64;

/// A Privy DID, checked against the `privy_did` domain before it reaches the database.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(try_from = "String", into = "String")]
pub struct Did(String);

#[derive(Debug, thiserror::Error)]
#[error("not a Privy DID")]
pub struct InvalidDid;

impl Did {
    pub fn parse(value: &str) -> Result<Self, InvalidDid> {
        if value.len() > DID_PREFIX.len()
            && value.len() <= DID_MAX_LEN
            && value.starts_with(DID_PREFIX)
        {
            Ok(Self(value.to_owned()))
        } else {
            Err(InvalidDid)
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl TryFrom<String> for Did {
    type Error = InvalidDid;

    fn try_from(value: String) -> Result<Self, Self::Error> {
        Self::parse(&value)
    }
}

impl From<Did> for String {
    fn from(did: Did) -> Self {
        did.0
    }
}

/// A base58 Solana public key, checked against the `solana_pubkey` domain before it reaches the
/// database.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize)]
#[serde(into = "String")]
pub struct SolanaPubkey(String);

#[derive(Debug, thiserror::Error)]
#[error("not a Solana public key")]
pub struct InvalidPubkey;

impl SolanaPubkey {
    pub fn parse(value: &str) -> Result<Self, InvalidPubkey> {
        if !(PUBKEY_MIN_CHARS..=PUBKEY_MAX_CHARS).contains(&value.len()) {
            return Err(InvalidPubkey);
        }
        match bs58::decode(value).into_vec() {
            Ok(bytes) if bytes.len() == PUBKEY_BYTES => Ok(Self(value.to_owned())),
            _ => Err(InvalidPubkey),
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl From<SolanaPubkey> for String {
    fn from(pubkey: SolanaPubkey) -> Self {
        pubkey.0
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, sqlx::Type)]
#[serde(rename_all = "lowercase")]
#[sqlx(type_name = "kyc_subject_type", rename_all = "lowercase")]
pub enum KycSubjectType {
    Individual,
    Company,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, sqlx::Type)]
#[sqlx(type_name = "record_source", rename_all = "snake_case")]
pub enum RecordSource {
    App,
    PrivyMigration,
}

#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct TermsAcceptance {
    pub terms_version: String,
    pub accepted_at: OffsetDateTime,
    pub source: RecordSource,
}

#[derive(Debug, Clone, PartialEq, Eq, Hash)]
pub struct RequestGuard(String);

#[derive(Debug, thiserror::Error)]
#[error("not a request guard")]
pub struct InvalidRequestGuard;

impl RequestGuard {
    /// Exactly 64 lowercase hex characters, the V3 CHECK.
    pub fn parse(value: &str) -> Result<Self, InvalidRequestGuard> {
        if value.len() == REQUEST_GUARD_LEN
            && value
                .bytes()
                .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        {
            Ok(Self(value.to_owned()))
        } else {
            Err(InvalidRequestGuard)
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

#[derive(Debug, Clone, PartialEq, Eq, sqlx::FromRow)]
pub struct DepositAcknowledgement {
    pub document_set_id: String,
    pub acknowledged_at: OffsetDateTime,
    pub source: RecordSource,
}

const TYPED_NAME_MAX_CHARS: usize = 256;

/// Text typed into the signature block (a name or a title), kept as typed: non-blank and at most
/// 256 characters, which the V1 and V6 CHECKs (`length(btrim(..)) BETWEEN 1 AND 256`, spaces only)
/// then always accept.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TypedName(String);

#[derive(Debug, thiserror::Error)]
#[error("not a typed name")]
pub struct InvalidTypedName;

impl TypedName {
    pub fn parse(value: &str) -> Result<Self, InvalidTypedName> {
        if !value.trim().is_empty() && value.chars().count() <= TYPED_NAME_MAX_CHARS {
            Ok(Self(value.to_owned()))
        } else {
            Err(InvalidTypedName)
        }
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// What a business adds to its signature: the investor it names and the signer's title. The
/// signer's confirmation of authority is implied, as a deposit without it is refused.
pub struct EntitySignatory<'a> {
    pub investor_name: &'a TypedName,
    pub signatory_title: &'a TypedName,
}

pub struct NewSubscriptionSignature<'a> {
    pub vault: &'a SolanaPubkey,
    pub wallet: &'a SolanaPubkey,
    pub proposal_id: u64,
    pub proposal_pda: &'a SolanaPubkey,
    pub amount_atomic: u64,
    pub typed_name: &'a TypedName,
    pub subject_type: KycSubjectType,
    pub wording_version: &'a str,
    pub document_set_id: &'a str,
    pub documents: &'a Value,
    /// Unix seconds: the attestation's `expires_at`.
    pub submit_by_unix: i64,
    /// `None` for an individual.
    pub entity: Option<EntitySignatory<'a>>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SubscriptionSignature {
    pub vault: SolanaPubkey,
    pub wallet: SolanaPubkey,
    pub proposal_id: u64,
    pub proposal_pda: SolanaPubkey,
    pub amount_atomic: u64,
    pub typed_name: String,
    pub subject_type: KycSubjectType,
    pub investor_name: Option<String>,
    pub signatory_title: Option<String>,
    pub authority_confirmed: bool,
    pub wording_version: String,
    pub document_set_id: String,
    pub signed_at: OffsetDateTime,
    pub submit_by: OffsetDateTime,
    pub source: RecordSource,
}

pub struct NewRedemptionAcceptance<'a> {
    pub vault: &'a SolanaPubkey,
    pub wallet: &'a SolanaPubkey,
    pub proposal_id: u64,
    pub proposal_pda: &'a SolanaPubkey,
    pub vtoken_amount_atomic: u64,
    pub wording_version: &'a str,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RedemptionAcceptance {
    pub vault: SolanaPubkey,
    pub wallet: SolanaPubkey,
    pub proposal_id: u64,
    pub proposal_pda: SolanaPubkey,
    pub vtoken_amount_atomic: u64,
    pub wording_version: String,
    pub accepted_at: OffsetDateTime,
}

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct InvestorProfile {
    pub terms: Option<TermsAcceptance>,
    pub kyc_subject_type: Option<KycSubjectType>,
    pub active_vaults: Vec<SolanaPubkey>,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_guard_parse() {
        let lower = "a".repeat(REQUEST_GUARD_LEN);
        assert_eq!(RequestGuard::parse(&lower).unwrap().as_str(), lower);
        assert!(RequestGuard::parse(&"A".repeat(REQUEST_GUARD_LEN)).is_err());
        assert!(RequestGuard::parse(&"a".repeat(REQUEST_GUARD_LEN - 1)).is_err());
        assert!(RequestGuard::parse(&"a".repeat(REQUEST_GUARD_LEN + 1)).is_err());
        assert!(RequestGuard::parse(&format!("{}g", "a".repeat(REQUEST_GUARD_LEN - 1))).is_err());
    }

    #[test]
    fn did_parse() {
        assert!(Did::parse("did:privy:cm3x9abc").is_ok());
        assert!(Did::parse("did:privy:").is_err());
        assert!(Did::parse("0xabc").is_err());
        assert!(Did::parse(&format!("did:privy:{}", "a".repeat(DID_MAX_LEN))).is_err());
    }

    #[test]
    fn typed_name_parse() {
        assert!(TypedName::parse("Jane").is_ok());
        assert_eq!(TypedName::parse("  Jane ").unwrap().as_str(), "  Jane ");
        assert!(TypedName::parse("\tJane").is_ok());
        for blank in ["", "   ", "\t"] {
            assert!(TypedName::parse(blank).is_err(), "{blank:?}");
        }
        assert!(TypedName::parse(&"a".repeat(TYPED_NAME_MAX_CHARS)).is_ok());
        assert!(TypedName::parse(&"a".repeat(TYPED_NAME_MAX_CHARS + 1)).is_err());
        assert!(TypedName::parse(&format!(" {}", "a".repeat(TYPED_NAME_MAX_CHARS))).is_err());
        assert!(TypedName::parse(&"é".repeat(TYPED_NAME_MAX_CHARS)).is_ok());
    }

    #[test]
    fn pubkey_parse() {
        let wrapped_sol = "So11111111111111111111111111111111111111112";
        assert_eq!(
            SolanaPubkey::parse(wrapped_sol).unwrap().as_str(),
            wrapped_sol
        );
        assert!(SolanaPubkey::parse(&"1".repeat(PUBKEY_MIN_CHARS)).is_ok());

        assert!(SolanaPubkey::parse("So111111111111111112").is_err());
        assert!(SolanaPubkey::parse(&"1".repeat(45)).is_err());
        for forbidden in ['0', 'O', 'I', 'l'] {
            let mut altered = wrapped_sol.to_owned();
            altered.pop();
            altered.push(forbidden);
            assert!(SolanaPubkey::parse(&altered).is_err(), "{forbidden}");
        }

        let thirty_three_bytes = bs58::encode([1u8; PUBKEY_BYTES + 1]).into_string();
        assert_eq!(thirty_three_bytes.len(), PUBKEY_MAX_CHARS);
        assert!(SolanaPubkey::parse(&thirty_three_bytes).is_err());
    }
}
