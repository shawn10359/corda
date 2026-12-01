use serde_json::Value;
use sqlx::types::Json;
use sqlx::PgTransaction;

use crate::RecordsError;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuditActor {
    CuratorBackend,
}

impl AuditActor {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::CuratorBackend => "curator-backend",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AuditAction {
    VaultAccessGranted,
    VaultAccessRevoked,
    VaultWalletGranted,
    VaultWalletRevoked,
}

impl AuditAction {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::VaultAccessGranted => "vault_access_granted",
            Self::VaultAccessRevoked => "vault_access_revoked",
            Self::VaultWalletGranted => "vault_wallet_granted",
            Self::VaultWalletRevoked => "vault_wallet_revoked",
        }
    }
}

// clock_timestamp(), not now(): the writers lock the DID after BEGIN, and now() is the
// transaction start, so events would not order the way the locks did.
pub(crate) async fn audit_in(
    tx: &mut PgTransaction<'_>,
    actor: AuditActor,
    action: AuditAction,
    subject_did: &str,
    vault: Option<&str>,
    wallet: Option<&str>,
    details: Value,
) -> Result<(), RecordsError> {
    sqlx::query(
        "INSERT INTO audit_event (actor, action, subject_did, vault, wallet, details, occurred_at) \
         VALUES ($1, $2, $3, $4, $5, $6, clock_timestamp())",
    )
    .bind(actor.as_str())
    .bind(action.as_str())
    .bind(subject_did)
    .bind(vault)
    .bind(wallet)
    .bind(Json(details))
    .execute(&mut **tx)
    .await?;
    Ok(())
}

pub(crate) fn with_keys(details: Value, extra: &[(&str, Value)]) -> Value {
    match details {
        Value::Object(mut map) => {
            for (key, value) in extra {
                map.insert((*key).into(), value.clone());
            }
            Value::Object(map)
        }
        other => {
            let mut map = serde_json::Map::new();
            map.insert("details".into(), other);
            for (key, value) in extra {
                map.insert((*key).into(), value.clone());
            }
            Value::Object(map)
        }
    }
}
