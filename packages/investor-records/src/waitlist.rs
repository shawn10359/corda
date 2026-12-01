use crate::notify::ConsentVersion;
use crate::{ensure_investor_in, Did, InvestorRecords, RecordsError};

const CHECK_VIOLATION_DB_CODE: &str = "23514";
const STRING_TOO_LONG_DB_CODE: &str = "22001";
const NUL_IN_TEXT_DB_CODE: &str = "22021";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum WaitlistSource {
    InvestorUIWelcomeModal,
}

#[derive(Debug, thiserror::Error)]
#[error("not a waitlist source")]
pub struct InvalidWaitlistSource;

impl WaitlistSource {
    pub fn parse(source: &str) -> Result<Self, InvalidWaitlistSource> {
        match source {
            "investor-ui-welcome-modal" => Ok(Self::InvestorUIWelcomeModal),
            _ => Err(InvalidWaitlistSource),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::InvestorUIWelcomeModal => "investor-ui-welcome-modal",
        }
    }
}

impl InvestorRecords {
    pub async fn record_waitlist_signup(
        &self,
        did: &Did,
        email: &str,
        source: WaitlistSource,
        consent_version: ConsentVersion,
    ) -> Result<(), RecordsError> {
        let mut tx = self.pool.begin().await?;
        ensure_investor_in(&mut tx, did.as_str()).await?;
        sqlx::query(
            "INSERT INTO waitlist_signup (did, email, source, consent_version) \
             VALUES ($1, lower($2), $3, $4) \
             ON CONFLICT (did) DO UPDATE \
             SET email = EXCLUDED.email, consent_version = EXCLUDED.consent_version, \
                 consented_at = now()",
        )
        .bind(did.as_str())
        .bind(email.trim())
        .bind(source.as_str())
        .bind(consent_version.as_str())
        .execute(&mut *tx)
        .await
        .map_err(|error| {
            let code = error.as_database_error().and_then(|d| d.code());
            match code.as_deref() {
                Some(CHECK_VIOLATION_DB_CODE | STRING_TOO_LONG_DB_CODE | NUL_IN_TEXT_DB_CODE) => {
                    RecordsError::InvalidWaitlistSignup
                }
                _ => RecordsError::Database(error),
            }
        })?;
        tx.commit().await?;
        Ok(())
    }
}
