//! User-action signing, which DFNS requires on every call that changes state.
//!
//! The client sends DFNS the request it's about to make and gets a challenge back. It signs the
//! challenge with the token's credential key, and DFNS returns a one-time token for the
//! `X-DFNS-USERACTION` header. DFNS checks the request against what was signed, so the body
//! sent must match the signed payload exactly.

use fmt::Debug;
use std::path::Path;
use std::{fmt, fs};

use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use ed25519_dalek::pkcs8::DecodePrivateKey;
use ed25519_dalek::{Signer, SigningKey};
use serde::{Deserialize, Serialize};

use crate::{Error, Result};

/// A DFNS credential's Ed25519 private key, from the PKCS#8 PEM file DFNS issues.
pub struct CredentialKey(SigningKey);

impl CredentialKey {
    pub fn from_pkcs8_pem(pem: &str) -> Result<Self> {
        SigningKey::from_pkcs8_pem(pem)
            .map(CredentialKey)
            .map_err(|e| Error::CredentialKey(format!("not an Ed25519 PKCS#8 PEM key: {e}")))
    }

    pub fn from_file(path: &Path) -> Result<Self> {
        let pem = fs::read_to_string(path)
            .map_err(|e| Error::CredentialKey(format!("read {}: {e}", path.display())))?;
        Self::from_pkcs8_pem(&pem)
    }

    pub(crate) fn sign(&self, challenge: &Challenge) -> Result<Assertion> {
        let credential = challenge
            .allow_credentials
            .key
            .first()
            .ok_or(Error::NoKeyCredential)?;
        let client_data = client_data(&challenge.challenge);
        Ok(Assertion {
            kind: "Key",
            credential_assertion: KeyAssertion {
                cred_id: credential.id.clone(),
                client_data: URL_SAFE_NO_PAD.encode(&client_data),
                signature: URL_SAFE_NO_PAD.encode(self.0.sign(client_data.as_bytes()).to_bytes()),
            },
        })
    }
}

impl Debug for CredentialKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_tuple("CredentialKey").field(&"<redacted>").finish()
    }
}

/// The JSON a Key credential signs. DFNS checks the signature against these exact bytes, so keep
/// this field order, no whitespace and no `origin`.
fn client_data(challenge: &str) -> String {
    #[derive(Serialize)]
    struct ClientData<'a> {
        challenge: &'a str,
        r#type: &'static str,
    }
    serde_json::to_string(&ClientData {
        challenge,
        r#type: "key.get",
    })
    .expect("a struct of two strings always serializes")
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ChallengeRequest<'a> {
    pub user_action_payload: &'a str,
    pub user_action_http_method: &'a str,
    pub user_action_http_path: &'a str,
    pub user_action_server_kind: &'static str,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Challenge {
    pub challenge: String,
    pub challenge_identifier: String,
    pub allow_credentials: AllowedCredentials,
}

#[derive(Deserialize)]
pub(crate) struct AllowedCredentials {
    #[serde(default)]
    pub key: Vec<AllowedCredential>,
}

#[derive(Deserialize)]
pub(crate) struct AllowedCredential {
    pub id: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SignedChallenge<'a> {
    pub challenge_identifier: &'a str,
    pub first_factor: Assertion,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct Assertion {
    kind: &'static str,
    credential_assertion: KeyAssertion,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct KeyAssertion {
    cred_id: String,
    client_data: String,
    signature: String,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct UserActionToken {
    pub user_action: String,
}

#[cfg(test)]
mod tests {
    use ed25519_dalek::pkcs8::{spki::der::pem::LineEnding, EncodePrivateKey};
    use ed25519_dalek::{Signature, Verifier};

    use super::*;

    fn test_key() -> (CredentialKey, ed25519_dalek::VerifyingKey) {
        let signing = SigningKey::from_bytes(&[7; 32]);
        let pem = signing.to_pkcs8_pem(LineEnding::LF).unwrap();
        (
            CredentialKey::from_pkcs8_pem(&pem).unwrap(),
            signing.verifying_key(),
        )
    }

    #[test]
    fn client_data_is_the_exact_json_dfns_verifies() {
        assert_eq!(
            client_data("abc-123"),
            r#"{"challenge":"abc-123","type":"key.get"}"#
        );
    }

    #[test]
    fn assertion_signs_the_encoded_client_data_with_the_offered_credential() {
        let (key, verifying) = test_key();
        let challenge = Challenge {
            challenge: "the-challenge".to_owned(),
            challenge_identifier: "jwt".to_owned(),
            allow_credentials: AllowedCredentials {
                key: vec![AllowedCredential {
                    id: "cr-1".to_owned(),
                }],
            },
        };

        let assertion = key.sign(&challenge).unwrap().credential_assertion;

        assert_eq!(assertion.cred_id, "cr-1");
        let client_data = URL_SAFE_NO_PAD.decode(&assertion.client_data).unwrap();
        assert_eq!(
            client_data,
            br#"{"challenge":"the-challenge","type":"key.get"}"#
        );
        let signature: [u8; 64] = URL_SAFE_NO_PAD
            .decode(&assertion.signature)
            .unwrap()
            .try_into()
            .unwrap();
        verifying
            .verify(&client_data, &Signature::from_bytes(&signature))
            .unwrap();
    }

    #[test]
    fn a_challenge_without_a_key_credential_is_refused() {
        let (key, _) = test_key();
        let challenge = Challenge {
            challenge: "c".to_owned(),
            challenge_identifier: "jwt".to_owned(),
            allow_credentials: AllowedCredentials { key: vec![] },
        };
        assert!(matches!(key.sign(&challenge), Err(Error::NoKeyCredential)));
    }

    #[test]
    fn debug_output_hides_the_key() {
        let (key, _) = test_key();
        assert_eq!(format!("{key:?}"), r#"CredentialKey("<redacted>")"#);
    }
}
