//! A throwaway Postgres built from the same bootstrap and migration files the Flyway Job applies,
//! logging in as the role each service uses, so the grants are under test too. Needs a Docker
//! daemon.

use std::path::{Path, PathBuf};

use bff_core::Secret;
use sqlx::postgres::{PgConnectOptions, PgPool, PgPoolOptions, PgSslMode};
use testcontainers::core::{CmdWaitFor, ExecCommand};
use testcontainers::runners::AsyncRunner;
use testcontainers::{ContainerAsync, ImageExt};
use testcontainers_modules::postgres::Postgres;

use crate::{DatabaseConfig, InvestorRecords};

const CHART: &str = concat!(
    env!("CARGO_MANIFEST_DIR"),
    "/../../helm/investor-records-migrations"
);
const VERSIONS: &str = include_str!("../../../services/gradle/libs.versions.toml");

pub struct TestDatabase {
    container: ContainerAsync<Postgres>,
    host: String,
    port: u16,
}

impl TestDatabase {
    pub const ADMIN: &'static str = "postgres";
    pub const PASSWORD: &'static str = "test";
    pub const DATABASE: &'static str = "investor_records";

    pub async fn start() -> Self {
        // CI pulls Docker Hub images through a cache, named by the same variable the Kotlin
        // Testcontainers suite reads.
        let prefix = std::env::var("TESTCONTAINERS_HUB_IMAGE_NAME_PREFIX").unwrap_or_default();
        let tag = VERSIONS
            .lines()
            .find_map(|line| line.strip_prefix("postgres-image = \""))
            .and_then(|rest| rest.strip_suffix('"'))
            .expect("libs.versions.toml has a postgres-image");
        let migrations = migrations();
        let mut image = Postgres::default()
            .with_name(format!("{prefix}postgres"))
            .with_tag(tag)
            .with_copy_to(
                "/bootstrap.sql",
                Path::new(CHART).join("bootstrap/create-database.sql"),
            );
        for (version, path) in &migrations {
            image = image.with_copy_to(format!("/V{version}.sql"), path.clone());
        }
        let container = image.start().await.expect("postgres container starts");

        let database = Self {
            host: container.get_host().await.unwrap().to_string(),
            port: container.get_host_port_ipv4(5432).await.unwrap(),
            container,
        };
        database
            .psql(
                "postgres",
                &[
                    "-v",
                    &format!("db={}", Self::DATABASE),
                    "-f",
                    "/bootstrap.sql",
                ],
            )
            .await;
        // Flyway runs each migration in one transaction, as -1 does.
        for (version, _) in &migrations {
            database
                .psql(Self::DATABASE, &["-1", "-f", &format!("/V{version}.sql")])
                .await;
        }
        for role in [Self::ADMIN, "records_investor", "records_curator"] {
            database
                .psql(
                    Self::DATABASE,
                    &[
                        "-c",
                        &format!("ALTER ROLE {role} LOGIN PASSWORD '{}'", Self::PASSWORD),
                    ],
                )
                .await;
        }
        database
    }

    async fn psql(&self, database: &str, args: &[&str]) {
        let mut command = vec![
            "psql",
            "-v",
            "ON_ERROR_STOP=1",
            "-U",
            "postgres",
            "-d",
            database,
        ];
        command.extend_from_slice(args);
        let mut result = self
            .container
            .exec(ExecCommand::new(command).with_cmd_ready_condition(CmdWaitFor::exit()))
            .await
            .expect("psql runs");
        let code = result.exit_code().await.unwrap();
        let stderr = String::from_utf8_lossy(&result.stderr_to_vec().await.unwrap()).into_owned();
        assert_eq!(code, Some(0), "psql {args:?} failed: {stderr}");
    }

    pub fn config(&self, role: &str, password: &str) -> DatabaseConfig {
        DatabaseConfig {
            host: self.host.clone(),
            port: self.port,
            name: Self::DATABASE.into(),
            user: role.into(),
            password: Secret::new(password),
            ssl_mode: PgSslMode::Disable,
        }
    }

    pub fn records(&self, role: &str) -> InvestorRecords {
        InvestorRecords::connect_lazy(&self.config(role, Self::PASSWORD))
    }

    /// Raw access for assertions and for statements the crate has no method for.
    pub fn sql(&self, role: &str) -> PgPool {
        PgPoolOptions::new().max_connections(2).connect_lazy_with(
            PgConnectOptions::new()
                .host(&self.host)
                .port(self.port)
                .database(Self::DATABASE)
                .username(role)
                .password(Self::PASSWORD)
                .ssl_mode(PgSslMode::Disable),
        )
    }
}

/// Every `migrations/V<n>__*.sql`, in version order.
fn migrations() -> Vec<(u32, PathBuf)> {
    let mut files: Vec<(u32, PathBuf)> = std::fs::read_dir(Path::new(CHART).join("migrations"))
        .expect("migrations directory")
        .map(|entry| entry.unwrap().path())
        .filter_map(|path| {
            let name = path.file_name()?.to_str()?;
            let version = name
                .strip_suffix(".sql")?
                .strip_prefix('V')?
                .split_once("__")?
                .0
                .parse()
                .ok()?;
            Some((version, path))
        })
        .collect();
    files.sort_by_key(|(version, _)| *version);
    assert!(!files.is_empty());
    files
}
