use serde_json::{json, Value};
use sqlx::postgres::PgArguments;
use sqlx::query::Query;
use sqlx::{PgTransaction, Postgres};

use crate::audit::{audit_in, with_keys, AuditAction, AuditActor};
use crate::{ensure_investor_in, Did, InvestorRecords, RecordsError, SolanaPubkey};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum GrantOutcome {
    Granted,
    Regranted,
    AlreadyActive,
}

impl InvestorRecords {
    pub async fn grant_vault_access(
        &self,
        actor: AuditActor,
        did: &Did,
        vault: &SolanaPubkey,
        details: Value,
    ) -> Result<GrantOutcome, RecordsError> {
        let mut tx = self.pool.begin().await?;
        lock_did(&mut tx, did).await?;
        ensure_investor_in(&mut tx, did.as_str()).await?;
        let outcome = regrant_or_insert(
            &mut tx,
            sqlx::query(
                "UPDATE vault_access SET revoked_at = NULL, granted_at = now() \
                 WHERE did = $1 AND vault = $2 AND revoked_at IS NOT NULL",
            )
            .bind(did.as_str())
            .bind(vault.as_str()),
            sqlx::query(
                "INSERT INTO vault_access (did, vault) VALUES ($1, $2) \
                 ON CONFLICT (did, vault) DO NOTHING",
            )
            .bind(did.as_str())
            .bind(vault.as_str()),
        )
        .await?;
        let details = match outcome {
            GrantOutcome::Granted => with_keys(details, &[("regrant", json!(false))]),
            GrantOutcome::Regranted => with_keys(details, &[("regrant", json!(true))]),
            GrantOutcome::AlreadyActive => with_keys(
                details,
                &[("regrant", json!(false)), ("already_active", json!(true))],
            ),
        };
        audit_in(
            &mut tx,
            actor,
            AuditAction::VaultAccessGranted,
            did.as_str(),
            Some(vault.as_str()),
            None,
            details,
        )
        .await?;
        tx.commit().await?;
        Ok(outcome)
    }

    pub async fn revoke_vault_access(
        &self,
        actor: AuditActor,
        did: &Did,
        vault: &SolanaPubkey,
        details: Value,
    ) -> Result<bool, RecordsError> {
        let mut tx = self.pool.begin().await?;
        lock_did(&mut tx, did).await?;
        let revoked = sqlx::query(
            "UPDATE vault_access SET revoked_at = now() \
             WHERE did = $1 AND vault = $2 AND revoked_at IS NULL",
        )
        .bind(did.as_str())
        .bind(vault.as_str())
        .execute(&mut *tx)
        .await?
        .rows_affected()
            == 1;
        let details = if revoked {
            details
        } else {
            with_keys(details, &[("was_active", json!(false))])
        };
        audit_in(
            &mut tx,
            actor,
            AuditAction::VaultAccessRevoked,
            did.as_str(),
            Some(vault.as_str()),
            None,
            details,
        )
        .await?;
        tx.commit().await?;
        Ok(revoked)
    }

    pub async fn active_vaults(&self, did: &Did) -> Result<Vec<SolanaPubkey>, RecordsError> {
        let vaults: Vec<String> = sqlx::query_scalar(
            "SELECT vault FROM vault_access WHERE did = $1 AND revoked_at IS NULL ORDER BY vault",
        )
        .bind(did.as_str())
        .fetch_all(&self.pool)
        .await?;
        vaults.iter().map(|vault| parse_pubkey(vault)).collect()
    }

    pub async fn record_wallet_grant(
        &self,
        actor: AuditActor,
        did: &Did,
        vault: &SolanaPubkey,
        wallet: &SolanaPubkey,
        details: Value,
    ) -> Result<GrantOutcome, RecordsError> {
        let mut tx = self.pool.begin().await?;
        let outcome = regrant_or_insert(
            &mut tx,
            sqlx::query(
                "UPDATE vault_wallet_grant SET revoked_at = NULL, granted_at = now() \
                 WHERE did = $1 AND vault = $2 AND wallet = $3 AND revoked_at IS NOT NULL",
            )
            .bind(did.as_str())
            .bind(vault.as_str())
            .bind(wallet.as_str()),
            sqlx::query(
                "INSERT INTO vault_wallet_grant (did, vault, wallet) VALUES ($1, $2, $3) \
                 ON CONFLICT (did, vault, wallet) DO NOTHING",
            )
            .bind(did.as_str())
            .bind(vault.as_str())
            .bind(wallet.as_str()),
        )
        .await?;
        if outcome != GrantOutcome::AlreadyActive {
            audit_in(
                &mut tx,
                actor,
                AuditAction::VaultWalletGranted,
                did.as_str(),
                Some(vault.as_str()),
                Some(wallet.as_str()),
                with_keys(
                    details,
                    &[("regrant", json!(outcome == GrantOutcome::Regranted))],
                ),
            )
            .await?;
        }
        tx.commit().await?;
        Ok(outcome)
    }

    /// Every wallet ever recorded for the pair, active or revoked.
    pub async fn wallet_grants(
        &self,
        did: &Did,
        vault: &SolanaPubkey,
    ) -> Result<Vec<SolanaPubkey>, RecordsError> {
        let wallets: Vec<String> = sqlx::query_scalar(
            "SELECT wallet FROM vault_wallet_grant WHERE did = $1 AND vault = $2 ORDER BY wallet",
        )
        .bind(did.as_str())
        .bind(vault.as_str())
        .fetch_all(&self.pool)
        .await?;
        wallets.iter().map(|wallet| parse_pubkey(wallet)).collect()
    }

    /// Every DID holding an active grant for the wallet in the vault.
    pub async fn active_wallet_holders(
        &self,
        vault: &SolanaPubkey,
        wallet: &SolanaPubkey,
    ) -> Result<Vec<Did>, RecordsError> {
        let dids: Vec<String> = sqlx::query_scalar(
            "SELECT did FROM vault_wallet_grant \
             WHERE vault = $1 AND wallet = $2 AND revoked_at IS NULL ORDER BY did",
        )
        .bind(vault.as_str())
        .bind(wallet.as_str())
        .fetch_all(&self.pool)
        .await?;
        dids.iter()
            .map(|did| {
                Did::parse(did)
                    .map_err(|error| RecordsError::Database(sqlx::Error::Decode(Box::new(error))))
            })
            .collect()
    }

    pub async fn revoke_wallet_grant(
        &self,
        actor: AuditActor,
        did: &Did,
        vault: &SolanaPubkey,
        wallet: &SolanaPubkey,
        details: Value,
    ) -> Result<bool, RecordsError> {
        let mut tx = self.pool.begin().await?;
        let revoked = sqlx::query(
            "UPDATE vault_wallet_grant SET revoked_at = now() \
             WHERE did = $1 AND vault = $2 AND wallet = $3 AND revoked_at IS NULL",
        )
        .bind(did.as_str())
        .bind(vault.as_str())
        .bind(wallet.as_str())
        .execute(&mut *tx)
        .await?
        .rows_affected()
            == 1;
        if revoked {
            audit_in(
                &mut tx,
                actor,
                AuditAction::VaultWalletRevoked,
                did.as_str(),
                Some(vault.as_str()),
                Some(wallet.as_str()),
                details,
            )
            .await?;
        }
        tx.commit().await?;
        Ok(revoked)
    }
}

async fn regrant_or_insert(
    tx: &mut PgTransaction<'_>,
    regrant: Query<'_, Postgres, PgArguments>,
    insert: Query<'_, Postgres, PgArguments>,
) -> Result<GrantOutcome, RecordsError> {
    if regrant.execute(&mut **tx).await?.rows_affected() == 1 {
        return Ok(GrantOutcome::Regranted);
    }
    if insert.execute(&mut **tx).await?.rows_affected() == 1 {
        Ok(GrantOutcome::Granted)
    } else {
        Ok(GrantOutcome::AlreadyActive)
    }
}

async fn lock_did(tx: &mut PgTransaction<'_>, did: &Did) -> Result<(), RecordsError> {
    sqlx::query("SELECT pg_advisory_xact_lock(hashtext($1))")
        .bind(did.as_str())
        .execute(&mut **tx)
        .await?;
    Ok(())
}

pub(crate) fn parse_pubkey(value: &str) -> Result<SolanaPubkey, RecordsError> {
    SolanaPubkey::parse(value)
        .map_err(|error| RecordsError::Database(sqlx::Error::Decode(Box::new(error))))
}
