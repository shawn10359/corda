//! `GET /v1/auth/wallets` — the Solana wallets and email linked to the caller's Privy account.
//!
//! corda-rr uses this to check an investor owns the address whose history they ask for. It needs
//! the Privy app secret to read linked accounts, and that secret lives only here.

use std::collections::BTreeSet;
use std::sync::Arc;

use axum::{extract::State, http::HeaderMap, routing::get, Router};
use investor_records::Did;
use serde::Serialize;

use super::agreements::{authenticate, fetch_user, LinkedAccount};
use crate::error::InvestorBackendError;
use crate::extract::Json;
use crate::state::AppState;

pub fn router() -> Router<Arc<AppState>> {
    Router::new().route("/auth/wallets", get(handler))
}

#[derive(Debug, Serialize)]
pub struct WalletsResponse {
    pub did: Did,
    pub wallets: Vec<String>,
    pub email: Option<String>,
}

async fn handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Result<Json<WalletsResponse>, InvestorBackendError> {
    let privy = state
        .privy
        .as_ref()
        .ok_or(InvestorBackendError::PrivyUnconfigured)?;
    let did = authenticate(privy, &headers).await?;
    let user = fetch_user(privy, did.as_str()).await?;
    Ok(Json(WalletsResponse {
        did,
        wallets: solana_wallets(&user.linked_accounts),
        email: privy_email(&user.linked_accounts),
    }))
}

/// Privy holds the address in `address`, not a field of its own.
pub(super) fn privy_email(accounts: &[LinkedAccount]) -> Option<String> {
    accounts
        .iter()
        .filter(|a| a.account_type == "email")
        .filter_map(|a| a.address.as_deref().map(str::trim))
        .find(|address| !address.is_empty())
        .map(str::to_owned)
}

fn solana_wallets(accounts: &[LinkedAccount]) -> Vec<String> {
    accounts
        .iter()
        .filter(|a| a.account_type == "wallet" && a.chain_type.as_deref() == Some("solana"))
        .filter_map(|a| a.address.as_deref().map(str::trim))
        .filter(|address| !address.is_empty())
        .map(str::to_owned)
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::routes::agreements::PrivyUser;

    fn account(account_type: &str, chain: Option<&str>, address: Option<&str>) -> LinkedAccount {
        LinkedAccount {
            account_type: account_type.into(),
            chain_type: chain.map(Into::into),
            address: address.map(Into::into),
        }
    }

    #[test]
    fn keeps_only_distinct_solana_wallets() {
        let accounts = [
            account("email", None, Some("someone@example.com")),
            account("wallet", Some("ethereum"), Some("0xdeadbeef")),
            account("wallet", Some("solana"), Some("Mine111")),
            account("wallet", Some("solana"), Some(" Mine111 ")),
            account("wallet", Some("solana"), None),
        ];
        assert_eq!(solana_wallets(&accounts), vec!["Mine111".to_string()]);
    }

    #[test]
    fn takes_the_email_account_and_ignores_the_rest() {
        let accounts = [
            account("wallet", Some("solana"), Some("Mine111")),
            account("email", None, Some(" someone@example.com ")),
        ];
        assert_eq!(privy_email(&accounts), Some("someone@example.com".into()));
        assert_eq!(privy_email(&accounts[..1]), None);
        assert_eq!(privy_email(&[account("email", None, Some("  "))]), None);
    }

    #[test]
    fn decodes_privy_rest_linked_accounts() {
        let user: PrivyUser = serde_json::from_str(
            r#"{"linked_accounts":[{"type":"wallet","chain_type":"solana","address":"Mine111"}]}"#,
        )
        .unwrap();
        assert_eq!(
            solana_wallets(&user.linked_accounts),
            vec!["Mine111".to_string()]
        );
    }
}
