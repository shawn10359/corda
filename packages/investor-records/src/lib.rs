//! The investor records database. Flyway applies the schema in `helm/investor-records-migrations`;
//! each service connects as its own role, so the grants decide what a query may touch.

mod access;
mod audit;
mod config;
mod notify;
#[cfg(feature = "testing")]
pub mod testing;
mod types;
mod waitlist;

use std::time::Duration;

use serde_json::Value;
use sqlx::postgres::{PgPool, PgPoolOptions, PgRow};
use sqlx::types::Json;
use sqlx::{PgTransaction, Row};
use time::OffsetDateTime;
use tokio::time::timeout;

pub use access::GrantOutcome;
pub use audit::{AuditAction, AuditActor};
pub use config::{DatabaseConfig, DatabaseConfigError};
pub use notify::{ConsentVersion, InvalidUpcomingVault, UpcomingVault};
pub use sqlx::postgres::PgSslMode;
pub use types::{
    DepositAcknowledgement, Did, EntitySignatory, InvalidDid, InvalidPubkey, InvalidRequestGuard,
    InvalidTypedName, InvestorProfile, KycSubjectType, NewRedemptionAcceptance,
    NewSubscriptionSignature, RecordSource, RedemptionAcceptance, RequestGuard, SolanaPubkey,
    SubscriptionSignature, TermsAcceptance, TypedName,
};
pub use waitlist::{InvalidWaitlistSource, WaitlistSource};

const MAX_CONNECTIONS: u32 = 5;
const ACQUIRE_TIMEOUT: Duration = Duration::from_secs(5);
const HEALTH_TIMEOUT: Duration = Duration::from_secs(2);

#[derive(Debug, thiserror::Error)]
pub enum RecordsError {
    #[error("investor records database error")]
    Database(#[from] sqlx::Error),
    #[error("investor records database did not answer within {0:?}")]
    Timeout(Duration),
    #[error("not a valid notify signup")]
    InvalidNotifySignup,
    #[error("not a valid waitlist signup")]
    InvalidWaitlistSignup,
}

#[derive(Clone)]
pub struct InvestorRecords {
    pool: PgPool,
}

impl InvestorRecords {
    /// Connects on first use, so a service starts while the database is down and reports it
    /// through [`health`](Self::health) instead.
    pub fn connect_lazy(config: &DatabaseConfig) -> Self {
        let pool = PgPoolOptions::new()
            .max_connections(MAX_CONNECTIONS)
            .acquire_timeout(ACQUIRE_TIMEOUT)
            .connect_lazy_with(config.connect_options());
        Self { pool }
    }

    /// Connects and checks the database answers, so a one-shot tool fails fast on a bad host or
    /// password.
    pub async fn connect(config: &DatabaseConfig) -> Result<Self, RecordsError> {
        let records = Self::connect_lazy(config);
        records.health().await?;
        Ok(records)
    }

    pub async fn health(&self) -> Result<(), RecordsError> {
        timeout(HEALTH_TIMEOUT, sqlx::query("SELECT 1").execute(&self.pool))
            .await
            .map_err(|_| RecordsError::Timeout(HEALTH_TIMEOUT))??;
        Ok(())
    }

    pub async fn kyc_subject_type(
        &self,
        did: &Did,
    ) -> Result<Option<KycSubjectType>, RecordsError> {
        let subject_type = sqlx::query_scalar::<_, Option<KycSubjectType>>(
            "SELECT kyc_subject_type FROM investor WHERE did = $1",
        )
        .bind(did.as_str())
        .fetch_optional(&self.pool)
        .await?;
        Ok(subject_type.flatten())
    }

    pub async fn set_kyc_subject_type(
        &self,
        did: &Did,
        subject_type: KycSubjectType,
    ) -> Result<(), RecordsError> {
        sqlx::query(
            "INSERT INTO investor (did, kyc_subject_type) VALUES ($1, $2) \
             ON CONFLICT (did) DO UPDATE SET kyc_subject_type = EXCLUDED.kyc_subject_type",
        )
        .bind(did.as_str())
        .bind(subject_type)
        .execute(&self.pool)
        .await?;
        Ok(())
    }

    pub async fn record_terms_acceptance(
        &self,
        did: &Did,
        terms_version: &str,
    ) -> Result<TermsAcceptance, RecordsError> {
        let mut transaction = self.pool.begin().await?;
        ensure_investor_in(&mut transaction, did.as_str()).await?;
        let acceptance = sqlx::query_as::<_, TermsAcceptance>(
            "INSERT INTO terms_acceptance (did, terms_version) VALUES ($1, $2) \
             RETURNING terms_version, accepted_at, source",
        )
        .bind(did.as_str())
        .bind(terms_version)
        .fetch_one(&mut *transaction)
        .await?;
        transaction.commit().await?;
        Ok(acceptance)
    }

    pub async fn latest_terms_acceptance(
        &self,
        did: &Did,
    ) -> Result<Option<TermsAcceptance>, RecordsError> {
        let acceptance = sqlx::query_as::<_, TermsAcceptance>(
            "SELECT terms_version, accepted_at, source FROM terms_acceptance \
             WHERE did = $1 ORDER BY accepted_at DESC, id LIMIT 1",
        )
        .bind(did.as_str())
        .fetch_optional(&self.pool)
        .await?;
        Ok(acceptance)
    }

    pub async fn record_deposit_acknowledgement(
        &self,
        did: &Did,
        document_set_id: &str,
        documents: &Value,
        request_guard: &RequestGuard,
    ) -> Result<Option<DepositAcknowledgement>, RecordsError> {
        let mut transaction = self.pool.begin().await?;
        ensure_investor_in(&mut transaction, did.as_str()).await?;
        let acknowledgement = sqlx::query_as::<_, DepositAcknowledgement>(
            "INSERT INTO deposit_acknowledgement \
             (did, document_set_id, documents, first_acknowledged_at, last_acknowledged_at, count, request_guard) \
             VALUES ($1, $2, $3, now(), now(), 1, $4) \
             ON CONFLICT (did, request_guard) WHERE request_guard IS NOT NULL DO NOTHING \
             RETURNING document_set_id, first_acknowledged_at AS acknowledged_at, source",
        )
        .bind(did.as_str())
        .bind(document_set_id)
        .bind(Json(documents))
        .bind(request_guard.as_str())
        .fetch_optional(&mut *transaction)
        .await?;
        transaction.commit().await?;
        Ok(acknowledgement)
    }

    /// A build retry for the same proposal replaces the earlier attempt: the latest name and deadline stand.
    pub async fn record_subscription_signature(
        &self,
        did: &Did,
        signature: &NewSubscriptionSignature<'_>,
    ) -> Result<SubscriptionSignature, RecordsError> {
        let mut transaction = self.pool.begin().await?;
        ensure_investor_in(&mut transaction, did.as_str()).await?;
        let row = sqlx::query(
            "INSERT INTO subscription_signature \
             (did, vault, wallet, proposal_id, proposal_pda, amount_atomic, typed_name, subject_type, \
              wording_version, document_set_id, documents, submit_by, investor_name, signatory_title, \
              authority_confirmed) \
             VALUES ($1, $2, $3, $4::numeric, $5, $6::numeric, $7, $8, $9, $10, $11, \
                     to_timestamp($12::double precision), $13, $14, $15) \
             ON CONFLICT (proposal_pda) DO UPDATE SET typed_name = EXCLUDED.typed_name, \
                 subject_type = EXCLUDED.subject_type, wording_version = EXCLUDED.wording_version, \
                 document_set_id = EXCLUDED.document_set_id, documents = EXCLUDED.documents, \
                 submit_by = EXCLUDED.submit_by, investor_name = EXCLUDED.investor_name, \
                 signatory_title = EXCLUDED.signatory_title, \
                 authority_confirmed = EXCLUDED.authority_confirmed, signed_at = now() \
             RETURNING vault, wallet, proposal_id::text, proposal_pda, amount_atomic::text, typed_name, \
                       subject_type, investor_name, signatory_title, authority_confirmed, \
                       wording_version, document_set_id, signed_at, submit_by, source",
        )
        .bind(did.as_str())
        .bind(signature.vault.as_str())
        .bind(signature.wallet.as_str())
        .bind(signature.proposal_id.to_string())
        .bind(signature.proposal_pda.as_str())
        .bind(signature.amount_atomic.to_string())
        .bind(signature.typed_name.as_str())
        .bind(signature.subject_type)
        .bind(signature.wording_version)
        .bind(signature.document_set_id)
        .bind(Json(signature.documents))
        .bind(signature.submit_by_unix)
        .bind(signature.entity.as_ref().map(|entity| entity.investor_name.as_str()))
        .bind(signature.entity.as_ref().map(|entity| entity.signatory_title.as_str()))
        .bind(signature.entity.is_some())
        .fetch_one(&mut *transaction)
        .await?;
        transaction.commit().await?;
        subscription_signature_from_row(row)
    }

    pub async fn record_redemption_acceptance(
        &self,
        did: &Did,
        acceptance: &NewRedemptionAcceptance<'_>,
    ) -> Result<RedemptionAcceptance, RecordsError> {
        let mut transaction = self.pool.begin().await?;
        ensure_investor_in(&mut transaction, did.as_str()).await?;
        let row = sqlx::query(
            "WITH inserted AS ( \
                 INSERT INTO redemption_acceptance \
                 (did, vault, wallet, proposal_id, proposal_pda, amount_atomic, wording_version) \
                 VALUES ($1, $2, $3, $4::numeric, $5, $6::numeric, $7) \
                 ON CONFLICT (proposal_pda) DO NOTHING \
                 RETURNING * \
             ), acceptance AS ( \
                 SELECT * FROM inserted \
                 UNION ALL \
                 SELECT * FROM redemption_acceptance WHERE proposal_pda = $5 AND did = $1 \
             ) \
             SELECT vault, wallet, proposal_id::text, proposal_pda, amount_atomic::text, \
                    wording_version, accepted_at \
             FROM acceptance",
        )
        .bind(did.as_str())
        .bind(acceptance.vault.as_str())
        .bind(acceptance.wallet.as_str())
        .bind(acceptance.proposal_id.to_string())
        .bind(acceptance.proposal_pda.as_str())
        .bind(acceptance.vtoken_amount_atomic.to_string())
        .bind(acceptance.wording_version)
        .fetch_one(&mut *transaction)
        .await?;
        transaction.commit().await?;
        redemption_acceptance_from_row(row)
    }

    pub async fn investor_profile(&self, did: &Did) -> Result<InvestorProfile, RecordsError> {
        let row = sqlx::query(
            "SELECT i.kyc_subject_type, t.terms_version, t.accepted_at, t.source, \
                    COALESCE((SELECT array_agg(a.vault::text ORDER BY a.vault) FROM vault_access a \
                              WHERE a.did = i.did AND a.revoked_at IS NULL), '{}'::text[]) AS active_vaults \
             FROM investor i \
             LEFT JOIN LATERAL (SELECT terms_version, accepted_at, source FROM terms_acceptance \
                                WHERE did = i.did ORDER BY accepted_at DESC, id LIMIT 1) t ON true \
             WHERE i.did = $1",
        )
        .bind(did.as_str())
        .fetch_optional(&self.pool)
        .await?;
        let Some(row) = row else {
            return Ok(InvestorProfile::default());
        };
        let kyc_subject_type: Option<KycSubjectType> = row.try_get("kyc_subject_type")?;
        let terms_version: Option<String> = row.try_get("terms_version")?;
        let accepted_at: Option<OffsetDateTime> = row.try_get("accepted_at")?;
        let source: Option<RecordSource> = row.try_get("source")?;
        let terms = match (terms_version, accepted_at, source) {
            (Some(terms_version), Some(accepted_at), Some(source)) => Some(TermsAcceptance {
                terms_version,
                accepted_at,
                source,
            }),
            _ => None,
        };
        let active_vaults: Vec<String> = row.try_get("active_vaults")?;
        let active_vaults = active_vaults
            .iter()
            .map(|vault| access::parse_pubkey(vault))
            .collect::<Result<_, _>>()?;
        Ok(InvestorProfile {
            terms,
            kyc_subject_type,
            active_vaults,
        })
    }
}

pub(crate) async fn ensure_investor_in(
    tx: &mut PgTransaction<'_>,
    did: &str,
) -> Result<(), RecordsError> {
    sqlx::query("INSERT INTO investor (did) VALUES ($1) ON CONFLICT DO NOTHING")
        .bind(did)
        .execute(&mut **tx)
        .await?;
    Ok(())
}

fn redemption_acceptance_from_row(row: PgRow) -> Result<RedemptionAcceptance, RecordsError> {
    let vault: String = row.try_get("vault")?;
    let wallet: String = row.try_get("wallet")?;
    let proposal_pda: String = row.try_get("proposal_pda")?;
    Ok(RedemptionAcceptance {
        vault: access::parse_pubkey(&vault)?,
        wallet: access::parse_pubkey(&wallet)?,
        proposal_id: read_u64_column(&row, "proposal_id")?,
        proposal_pda: access::parse_pubkey(&proposal_pda)?,
        vtoken_amount_atomic: read_u64_column(&row, "amount_atomic")?,
        wording_version: row.try_get("wording_version")?,
        accepted_at: row.try_get("accepted_at")?,
    })
}

fn subscription_signature_from_row(row: PgRow) -> Result<SubscriptionSignature, RecordsError> {
    let vault: String = row.try_get("vault")?;
    let wallet: String = row.try_get("wallet")?;
    let proposal_pda: String = row.try_get("proposal_pda")?;
    Ok(SubscriptionSignature {
        vault: access::parse_pubkey(&vault)?,
        wallet: access::parse_pubkey(&wallet)?,
        proposal_id: read_u64_column(&row, "proposal_id")?,
        proposal_pda: access::parse_pubkey(&proposal_pda)?,
        amount_atomic: read_u64_column(&row, "amount_atomic")?,
        typed_name: row.try_get("typed_name")?,
        subject_type: row.try_get("subject_type")?,
        investor_name: row.try_get("investor_name")?,
        signatory_title: row.try_get("signatory_title")?,
        authority_confirmed: row.try_get("authority_confirmed")?,
        wording_version: row.try_get("wording_version")?,
        document_set_id: row.try_get("document_set_id")?,
        signed_at: row.try_get("signed_at")?,
        submit_by: row.try_get("submit_by")?,
        source: row.try_get("source")?,
    })
}

fn read_u64_column(row: &PgRow, column: &str) -> Result<u64, RecordsError> {
    let text: String = row.try_get(column)?;
    text.parse::<u64>()
        .map_err(|error| RecordsError::Database(sqlx::Error::Decode(Box::new(error))))
}
