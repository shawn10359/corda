use std::str::FromStr;

use bff_core::{env_value, Secret};
use sqlx::postgres::{PgConnectOptions, PgSslMode};

const DEFAULT_PORT: u16 = 5432;
const DEFAULT_NAME: &str = "investor_records";

#[derive(Debug, Clone)]
pub struct DatabaseConfig {
    pub host: String,
    pub port: u16,
    pub name: String,
    pub user: String,
    pub password: Secret,
    pub ssl_mode: PgSslMode,
}

#[derive(Debug, thiserror::Error)]
pub enum DatabaseConfigError {
    #[error("{0} is required when INVESTOR_RECORDS_DATABASE_HOST is set")]
    Missing(&'static str),
    #[error("{0} is not valid")]
    Invalid(&'static str),
}

impl DatabaseConfig {
    /// `None` when `INVESTOR_RECORDS_DATABASE_HOST` is unset, for environments with no database.
    pub fn from_env() -> Result<Option<Self>, DatabaseConfigError> {
        Self::from_lookup(env_value)
    }

    fn from_lookup(
        lookup: impl Fn(&str) -> Option<String>,
    ) -> Result<Option<Self>, DatabaseConfigError> {
        let Some(host) = lookup("INVESTOR_RECORDS_DATABASE_HOST") else {
            return Ok(None);
        };
        let required = |name: &'static str| lookup(name).ok_or(DatabaseConfigError::Missing(name));
        let port = match lookup("INVESTOR_RECORDS_DATABASE_PORT") {
            Some(port) => port
                .parse()
                .map_err(|_| DatabaseConfigError::Invalid("INVESTOR_RECORDS_DATABASE_PORT"))?,
            None => DEFAULT_PORT,
        };
        let ssl_mode = PgSslMode::from_str(&required("INVESTOR_RECORDS_DATABASE_SSLMODE")?)
            .map_err(|_| DatabaseConfigError::Invalid("INVESTOR_RECORDS_DATABASE_SSLMODE"))?;
        Ok(Some(Self {
            host,
            port,
            name: lookup("INVESTOR_RECORDS_DATABASE_NAME").unwrap_or_else(|| DEFAULT_NAME.into()),
            user: required("INVESTOR_RECORDS_DATABASE_USER")?,
            password: Secret::new(required("INVESTOR_RECORDS_DATABASE_PASSWORD")?),
            ssl_mode,
        }))
    }

    pub(crate) fn connect_options(&self) -> PgConnectOptions {
        PgConnectOptions::new()
            .host(&self.host)
            .port(self.port)
            .database(&self.name)
            .username(&self.user)
            .password(self.password.reveal())
            .ssl_mode(self.ssl_mode)
    }
}

#[cfg(test)]
mod tests {
    use std::collections::HashMap;

    use super::*;

    fn config(vars: &[(&str, &str)]) -> Result<Option<DatabaseConfig>, DatabaseConfigError> {
        let vars: HashMap<String, String> = vars
            .iter()
            .map(|(k, v)| ((*k).into(), (*v).into()))
            .collect();
        DatabaseConfig::from_lookup(|name| vars.get(name).cloned())
    }

    #[test]
    fn unset_host_means_no_database() {
        assert!(config(&[]).unwrap().is_none());
    }

    #[test]
    fn defaults_port_and_name() {
        let config = config(&[
            ("INVESTOR_RECORDS_DATABASE_HOST", "db"),
            ("INVESTOR_RECORDS_DATABASE_USER", "records_investor"),
            ("INVESTOR_RECORDS_DATABASE_PASSWORD", "pw"),
            ("INVESTOR_RECORDS_DATABASE_SSLMODE", "require"),
        ])
        .unwrap()
        .unwrap();
        assert_eq!(config.port, DEFAULT_PORT);
        assert_eq!(config.name, DEFAULT_NAME);
        assert!(matches!(config.ssl_mode, PgSslMode::Require));
        assert!(!format!("{config:?}").contains("pw\""));
    }

    #[test]
    fn host_without_credentials_is_an_error() {
        assert!(matches!(
            config(&[
                ("INVESTOR_RECORDS_DATABASE_HOST", "db"),
                ("INVESTOR_RECORDS_DATABASE_SSLMODE", "require"),
            ]),
            Err(DatabaseConfigError::Missing(
                "INVESTOR_RECORDS_DATABASE_USER"
            ))
        ));
    }

    #[test]
    fn bad_sslmode_is_an_error() {
        assert!(matches!(
            config(&[
                ("INVESTOR_RECORDS_DATABASE_HOST", "db"),
                ("INVESTOR_RECORDS_DATABASE_SSLMODE", "sometimes"),
            ]),
            Err(DatabaseConfigError::Invalid(
                "INVESTOR_RECORDS_DATABASE_SSLMODE"
            ))
        ));
    }
}
