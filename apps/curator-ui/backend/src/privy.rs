//! Minimal Privy REST client for the KYC webhooks.
//!
//! Mirrors the server-side auth pattern already used by investor-backend —
//! HTTP basic auth (`app_id:app_secret`) plus a `privy-app-id` header — so both
//! services talk to Privy the same way. Provides: DID -> linked Solana wallets,
//! and whether the account is R3 staff or a test account (for analytics).

use anchor_lang::prelude::Pubkey;
use serde::Deserialize;

use bff_core::Secret;

use crate::{config::PrivyApiConfig, constants::INTERNAL_EMAIL_DOMAINS};

#[derive(Clone)]
pub(crate) struct PrivyApiClient {
    http: reqwest::Client,
    app_id: String,
    app_secret: Secret,
    base_url: String,
}

#[derive(Debug, Deserialize)]
struct PrivyUser {
    #[serde(default)]
    linked_accounts: Vec<LinkedAccount>,
}

#[derive(Debug, Deserialize)]
struct LinkedAccount {
    #[serde(rename = "type")]
    account_type: String,
    #[serde(default)]
    address: Option<String>,
    #[serde(default)]
    chain_type: Option<String>,
    /// Set on OAuth accounts (e.g. `google_oauth`); an `email` account uses `address`.
    #[serde(default)]
    email: Option<String>,
}

impl PrivyApiClient {
    pub(crate) fn new(config: &PrivyApiConfig, http: reqwest::Client) -> Self {
        Self {
            http,
            app_id: config.app_id.clone(),
            app_secret: config.app_secret.clone(),
            base_url: config.base_url.clone(),
        }
    }

    /// GET the Privy user (linked accounts).
    async fn fetch_user(&self, did: &str) -> Result<PrivyUser, String> {
        let url = format!("{}/api/v1/users/{}", self.base_url, did);
        let response = self
            .http
            .get(&url)
            .basic_auth(&self.app_id, Some(self.app_secret.reveal()))
            .header("privy-app-id", &self.app_id)
            .send()
            .await
            .map_err(|err| format!("Privy request failed: {err}"))?;

        let status = response.status();
        if !status.is_success() {
            let body = response.text().await.unwrap_or_default();
            return Err(format!("Privy user lookup returned {status}: {body}"));
        }
        response
            .json::<PrivyUser>()
            .await
            .map_err(|err| format!("decode Privy user: {err}"))
    }

    /// The Solana wallet addresses linked to `did`. Non-Solana / unparseable
    /// wallets are skipped; the result is deduplicated.
    pub(crate) async fn linked_solana_wallets(&self, did: &str) -> Result<Vec<Pubkey>, String> {
        Ok(solana_wallets(&self.fetch_user(did).await?, did))
    }

    /// Whether `did` signs in with an R3 or Corda email, i.e. is staff or a QA
    /// test account rather than an investor.
    pub(crate) async fn is_internal_user(&self, did: &str) -> Result<bool, String> {
        Ok(has_internal_email(&self.fetch_user(did).await?))
    }
}

fn has_internal_email(user: &PrivyUser) -> bool {
    user.linked_accounts.iter().any(|account| {
        let email = if account.account_type == "email" {
            account.address.as_deref()
        } else {
            account.email.as_deref()
        };
        email.is_some_and(is_internal_email)
    })
}

/// An address at one of `INTERNAL_EMAIL_DOMAINS` or any subdomain of one.
fn is_internal_email(email: &str) -> bool {
    email.trim().rsplit_once('@').is_some_and(|(_, domain)| {
        let domain = domain.to_ascii_lowercase();
        !domain.split('.').any(str::is_empty)
            && INTERNAL_EMAIL_DOMAINS.iter().any(|internal| {
                domain == *internal
                    || domain
                        .strip_suffix(internal)
                        .is_some_and(|rest| rest.ends_with('.'))
            })
    })
}

/// Solana wallet pubkeys from a Privy user's `linked_accounts` (dedup; EVM and
/// unparseable addresses skipped — the vault whitelist is keyed by a Solana pubkey).
fn solana_wallets(user: &PrivyUser, did: &str) -> Vec<Pubkey> {
    let mut wallets = Vec::new();
    for account in &user.linked_accounts {
        if account.account_type != "wallet" || account.chain_type.as_deref() != Some("solana") {
            continue;
        }
        let Some(address) = account.address.as_deref() else {
            continue;
        };
        match address.parse::<Pubkey>() {
            Ok(pubkey) if !wallets.contains(&pubkey) => wallets.push(pubkey),
            Ok(_) => {}
            Err(_) => {
                tracing::warn!(%did, address, "skipping unparseable Solana wallet from Privy")
            }
        }
    }
    wallets
}

#[cfg(test)]
mod tests {
    use super::*;

    fn user(json: &str) -> PrivyUser {
        serde_json::from_str(json).unwrap()
    }

    #[test]
    fn staff_and_qa_emails_are_internal() {
        assert!(has_internal_email(&user(
            r#"{"linked_accounts":[{"type":"email","address":"someone@r3.com"}]}"#
        )));
        assert!(has_internal_email(&user(
            r#"{"linked_accounts":[{"type":"email","address":"qa+prod16nov@Corda.xyz"}]}"#
        )));
        assert!(has_internal_email(&user(
            r#"{"linked_accounts":[{"type":"google_oauth","email":"someone@r3.com"}]}"#
        )));
        assert!(has_internal_email(&user(
            r#"{"linked_accounts":[{"type":"email","address":"someone@devnet.r3.com"}]}"#
        )));
        assert!(has_internal_email(&user(
            r#"{"linked_accounts":[{"type":"email","address":"qa@Devnet.Corda.xyz"}]}"#
        )));
    }

    #[test]
    fn investors_and_lookalike_domains_are_not() {
        assert!(!has_internal_email(&user(
            r#"{"linked_accounts":[{"type":"email","address":"investor@gmail.com"}]}"#
        )));
        assert!(!has_internal_email(&user(
            r#"{"linked_accounts":[{"type":"email","address":"someone@notr3.com"}]}"#
        )));
        assert!(!has_internal_email(&user(
            r#"{"linked_accounts":[{"type":"email","address":"someone@r3.com.evil.io"}]}"#
        )));
        assert!(!has_internal_email(&user(
            r#"{"linked_accounts":[{"type":"email","address":"someone@evilr3.com"}]}"#
        )));
        assert!(!has_internal_email(&user(
            r#"{"linked_accounts":[{"type":"email","address":"someone@.r3.com"}]}"#
        )));
        assert!(!has_internal_email(&user(
            r#"{"linked_accounts":[{"type":"wallet","chain_type":"solana","address":"r3.com"}]}"#
        )));
        assert!(!has_internal_email(&user(r#"{}"#)));
    }
}
