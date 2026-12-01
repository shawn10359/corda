use crate::{InvestorRecords, RecordsError};

const CHECK_VIOLATION_DB_CODE: &str = "23514";
const STRING_TOO_LONG_DB_CODE: &str = "22001";
const NUL_IN_TEXT_DB_CODE: &str = "22021";

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum UpcomingVault {
    TBills,
    PrivateCredit,
}

#[derive(Debug, thiserror::Error)]
#[error("not an upcoming vault")]
pub struct InvalidUpcomingVault;

impl UpcomingVault {
    pub fn parse(id: &str) -> Result<Self, InvalidUpcomingVault> {
        match id {
            "tbills" => Ok(Self::TBills),
            "private-credit" => Ok(Self::PrivateCredit),
            _ => Err(InvalidUpcomingVault),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::TBills => "tbills",
            Self::PrivateCredit => "private-credit",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ConsentVersion(&'static str);

impl ConsentVersion {
    pub const fn new(version: &'static str) -> Self {
        Self(version)
    }

    pub fn as_str(self) -> &'static str {
        self.0
    }
}

impl InvestorRecords {
    pub async fn record_notify_signup(
        &self,
        email: &str,
        upcoming_vault: UpcomingVault,
        consent_version: ConsentVersion,
    ) -> Result<(), RecordsError> {
        // A repeat signup refreshes the consent and returns nothing, so
        // callers cannot tell which emails are already on the list
        sqlx::query(
            "INSERT INTO notify_signup (email, upcoming_vault, consent_version) \
             VALUES (lower($1), $2, $3) \
             ON CONFLICT (email, upcoming_vault) DO UPDATE \
             SET consent_version = EXCLUDED.consent_version, consented_at = now()",
        )
        .bind(email.trim())
        .bind(upcoming_vault.as_str())
        .bind(consent_version.as_str())
        .execute(&self.pool)
        .await
        .map_err(|error| {
            let code = error.as_database_error().and_then(|d| d.code());
            match code.as_deref() {
                Some(CHECK_VIOLATION_DB_CODE | STRING_TOO_LONG_DB_CODE | NUL_IN_TEXT_DB_CODE) => {
                    RecordsError::InvalidNotifySignup
                }
                _ => RecordsError::Database(error),
            }
        })?;
        Ok(())
    }
}
