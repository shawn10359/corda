//! Runs against a throwaway Postgres built from the same bootstrap and migration files the Flyway
//! Job applies, logging in as the role each service will use, so the grants are under test too.
//! Needs a Docker daemon.

use std::sync::LazyLock;
use std::time::{Duration, Instant};

use investor_records::testing::TestDatabase;
use investor_records::{
    AuditActor, ConsentVersion, Did, EntitySignatory, GrantOutcome, InvestorProfile,
    InvestorRecords, KycSubjectType, NewRedemptionAcceptance, NewSubscriptionSignature,
    RecordSource, RecordsError, RequestGuard, SolanaPubkey, TypedName, UpcomingVault,
};
use serde_json::{json, Value};
use sqlx::postgres::PgPool;
use sqlx::types::Json;
use time::OffsetDateTime;

const CURATOR: AuditActor = AuditActor::CuratorBackend;

fn did() -> Did {
    Did::parse("did:privy:cm3testinvestor").unwrap()
}

fn vault(n: u8) -> SolanaPubkey {
    SolanaPubkey::parse(&bs58::encode([n; 32]).into_string()).unwrap()
}

fn at(unix: i64) -> OffsetDateTime {
    OffsetDateTime::from_unix_timestamp(unix).unwrap()
}

async fn count(pool: &PgPool, table: &str) -> i64 {
    sqlx::query_scalar(sqlx::AssertSqlSafe(format!("SELECT count(*) FROM {table}")))
        .fetch_one(pool)
        .await
        .unwrap()
}

async fn audit_count(pool: &PgPool, action: &str) -> i64 {
    sqlx::query_scalar("SELECT count(*) FROM audit_event WHERE action = $1")
        .bind(action)
        .fetch_one(pool)
        .await
        .unwrap()
}

fn is_sql_permission_denied(error: &sqlx::Error) -> bool {
    matches!(error, sqlx::Error::Database(db) if db.code().as_deref() == Some("42501"))
}

fn is_permission_denied(error: &RecordsError) -> bool {
    matches!(
        error,
        RecordsError::Database(error) if is_sql_permission_denied(error)
    )
}

fn guard(n: u8) -> RequestGuard {
    RequestGuard::parse(&format!("{n:064x}")).unwrap()
}

fn sorted(mut keys: Vec<SolanaPubkey>) -> Vec<SolanaPubkey> {
    keys.sort_by(|a, b| a.as_str().cmp(b.as_str()));
    keys
}

type AuditRow = (String, Option<String>, Option<String>, Json<Value>);

async fn audit_rows(pool: &PgPool, action: &str) -> Vec<AuditRow> {
    sqlx::query_as(
        "SELECT actor, vault, wallet, details FROM audit_event WHERE action = $1 \
         ORDER BY occurred_at, vault, wallet",
    )
    .bind(action)
    .fetch_all(pool)
    .await
    .unwrap()
}

async fn vault_row(pool: &PgPool, vault: &SolanaPubkey) -> (bool, OffsetDateTime, String) {
    sqlx::query_as(
        "SELECT revoked_at IS NULL, granted_at, source::text FROM vault_access \
         WHERE did = $1 AND vault = $2",
    )
    .bind(did().as_str())
    .bind(vault.as_str())
    .fetch_one(pool)
    .await
    .unwrap()
}

fn sql_error_code(error: &sqlx::Error) -> Option<String> {
    error
        .as_database_error()
        .and_then(|d| d.code())
        .map(|c| c.into_owned())
}

fn sql_code(error: &RecordsError) -> Option<String> {
    match error {
        RecordsError::Database(error) => sql_error_code(error),
        _ => None,
    }
}

#[tokio::test]
async fn health_reports_a_reachable_database() {
    let database = TestDatabase::start().await;
    database.records("records_investor").health().await.unwrap();
}

#[tokio::test]
async fn connect_fails_fast_on_bad_password() {
    let database = TestDatabase::start().await;
    let started = Instant::now();
    let result = InvestorRecords::connect(&database.config("records_investor", "wrong")).await;
    assert!(result.is_err());
    assert!(started.elapsed() < Duration::from_secs(10));
}

#[tokio::test]
async fn subject_type_round_trips_and_can_change() {
    let database = TestDatabase::start().await;
    let investor = database.records("records_investor");

    assert_eq!(investor.kyc_subject_type(&did()).await.unwrap(), None);
    investor
        .set_kyc_subject_type(&did(), KycSubjectType::Individual)
        .await
        .unwrap();
    investor
        .set_kyc_subject_type(&did(), KycSubjectType::Company)
        .await
        .unwrap();
    assert_eq!(
        investor.kyc_subject_type(&did()).await.unwrap(),
        Some(KycSubjectType::Company)
    );

    let curator = database.records("records_curator");
    assert_eq!(
        curator.kyc_subject_type(&did()).await.unwrap(),
        Some(KycSubjectType::Company)
    );
}

#[tokio::test]
async fn curator_cannot_set_the_subject_type() {
    let database = TestDatabase::start().await;
    let error = database
        .records("records_curator")
        .set_kyc_subject_type(&did(), KycSubjectType::Individual)
        .await
        .unwrap_err();
    assert!(is_permission_denied(&error), "{error:?}");
}

#[tokio::test]
async fn terms_keep_history_and_return_the_latest() {
    let database = TestDatabase::start().await;
    let investor = database.records("records_investor");

    assert_eq!(
        investor.latest_terms_acceptance(&did()).await.unwrap(),
        None
    );
    let first = investor
        .record_terms_acceptance(&did(), "v1")
        .await
        .unwrap();
    let second = investor
        .record_terms_acceptance(&did(), "v2")
        .await
        .unwrap();
    assert_eq!(first.source, RecordSource::App);
    assert!(second.accepted_at >= first.accepted_at);

    let latest = database
        .records("records_curator")
        .latest_terms_acceptance(&did())
        .await
        .unwrap()
        .unwrap();
    assert_eq!(latest.terms_version, "v2");
}

#[tokio::test]
async fn curator_cannot_record_terms() {
    let database = TestDatabase::start().await;
    let error = database
        .records("records_curator")
        .record_terms_acceptance(&did(), "v1")
        .await
        .unwrap_err();
    assert!(is_permission_denied(&error), "{error:?}");
}

#[tokio::test]
async fn service_roles_cannot_read_archive() {
    let database = TestDatabase::start().await;
    for role in ["records_investor", "records_curator"] {
        let error = sqlx::query("SELECT count(*) FROM privy_metadata_archive")
            .execute(&database.sql(role))
            .await
            .unwrap_err();
        assert!(is_sql_permission_denied(&error), "{role}: {error:?}");
    }
}

#[tokio::test]
async fn v2_grants_hold() {
    let database = TestDatabase::start().await;
    let investor = database.sql("records_investor");
    let curator = database.sql("records_curator");
    let insert_ack = "INSERT INTO deposit_acknowledgement \
        (did, document_set_id, documents, first_acknowledged_at, last_acknowledged_at, count) \
        VALUES ($1, '2026-10-26', '{}', now(), now(), 1)";

    sqlx::query("INSERT INTO investor (did) VALUES ($1)")
        .bind(did().as_str())
        .execute(&investor)
        .await
        .unwrap();
    sqlx::query(insert_ack)
        .bind(did().as_str())
        .execute(&investor)
        .await
        .unwrap();
    assert_eq!(count(&investor, "deposit_acknowledgement").await, 1);
    assert_eq!(count(&curator, "deposit_acknowledgement").await, 1);

    let error = sqlx::query(insert_ack)
        .bind(did().as_str())
        .execute(&curator)
        .await
        .unwrap_err();
    assert!(is_sql_permission_denied(&error), "{error:?}");
}

const INSERT_REDEMPTION_ACCEPTANCE: &str = "INSERT INTO redemption_acceptance \
    (did, vault, wallet, proposal_id, proposal_pda, amount_atomic, wording_version) \
    VALUES ($1, $2, $3, $4::bigint, $5, 1, '2026-11-12')";

async fn insert_redemption_acceptance(
    pool: &PgPool,
    proposal_id: i64,
    proposal_pda: &SolanaPubkey,
) -> Result<(), sqlx::Error> {
    sqlx::query(INSERT_REDEMPTION_ACCEPTANCE)
        .bind(did().as_str())
        .bind(vault(1).as_str())
        .bind(vault(2).as_str())
        .bind(proposal_id)
        .bind(proposal_pda.as_str())
        .execute(pool)
        .await
        .map(|_| ())
}

#[tokio::test]
async fn v5_replaces_redemption_signature_with_acceptance() {
    let database = TestDatabase::start().await;
    let investor = database.sql("records_investor");
    let curator = database.sql("records_curator");

    let error = sqlx::query("SELECT count(*) FROM redemption_signature")
        .execute(&investor)
        .await
        .unwrap_err();
    assert_eq!(
        sql_error_code(&error).as_deref(),
        Some("42P01"),
        "{error:?}"
    );

    sqlx::query("INSERT INTO investor (did) VALUES ($1)")
        .bind(did().as_str())
        .execute(&investor)
        .await
        .unwrap();
    insert_redemption_acceptance(&investor, 1, &vault(3))
        .await
        .unwrap();
    assert_eq!(count(&investor, "redemption_acceptance").await, 1);
    assert_eq!(count(&curator, "redemption_acceptance").await, 1);

    // Append-only for the investor service; read-only for the curator.
    for statement in [
        "UPDATE redemption_acceptance SET wording_version = 'other'",
        "DELETE FROM redemption_acceptance",
    ] {
        let error = sqlx::query(statement).execute(&investor).await.unwrap_err();
        assert!(is_sql_permission_denied(&error), "{statement}: {error:?}");
    }
    let error = insert_redemption_acceptance(&curator, 2, &vault(4))
        .await
        .unwrap_err();
    assert!(is_sql_permission_denied(&error), "{error:?}");

    // One acceptance per proposal, by PDA and by (vault, wallet, proposal_id).
    for (proposal_id, proposal_pda) in [(2, vault(3)), (1, vault(4))] {
        let error = insert_redemption_acceptance(&investor, proposal_id, &proposal_pda)
            .await
            .unwrap_err();
        assert_eq!(
            sql_error_code(&error).as_deref(),
            Some("23505"),
            "{error:?}"
        );
    }
}

#[tokio::test]
async fn v3_request_guard_is_constrained() {
    let database = TestDatabase::start().await;
    let investor = database.sql("records_investor");
    let other = Did::parse("did:privy:cm3other").unwrap();
    let insert_ack = "INSERT INTO deposit_acknowledgement \
        (did, document_set_id, documents, first_acknowledged_at, last_acknowledged_at, count, request_guard) \
        VALUES ($1, '2026-10-26', '{}', now(), now(), 1, $2)";
    for did in [&did(), &other] {
        sqlx::query("INSERT INTO investor (did) VALUES ($1)")
            .bind(did.as_str())
            .execute(&investor)
            .await
            .unwrap();
    }

    let upper = "DEADBEEF".repeat(8);
    let short = format!("{}1", "0".repeat(62));
    for (guard, code) in [
        (upper.as_str(), "23514"),
        (short.as_str(), "23514"),
        (guard(1).as_str(), ""),
        (guard(1).as_str(), "23505"),
    ] {
        let result = sqlx::query(insert_ack)
            .bind(did().as_str())
            .bind(Some(guard))
            .execute(&investor)
            .await;
        if code.is_empty() {
            result.unwrap();
        } else {
            let error = result.unwrap_err();
            assert_eq!(sql_error_code(&error).as_deref(), Some(code), "{error:?}");
        }
    }
    sqlx::query(insert_ack)
        .bind(other.as_str())
        .bind(Some(guard(1).as_str()))
        .execute(&investor)
        .await
        .unwrap();
    for _ in 0..2 {
        sqlx::query(insert_ack)
            .bind(did().as_str())
            .bind(None::<&str>)
            .execute(&investor)
            .await
            .unwrap();
    }
    assert_eq!(count(&investor, "deposit_acknowledgement").await, 4);
}

#[tokio::test]
async fn deposit_acknowledgement_is_recorded_once_per_request() {
    let database = TestDatabase::start().await;
    let investor = database.records("records_investor");
    let sql = database.sql("records_investor");
    let documents = json!({"offering-memorandum": "2026-09-10"});

    let ack = investor
        .record_deposit_acknowledgement(&did(), "2026-10-26", &documents, &guard(1))
        .await
        .unwrap()
        .unwrap();
    assert_eq!(ack.document_set_id, "2026-10-26");
    assert_eq!(ack.source, RecordSource::App);
    let retry = investor
        .record_deposit_acknowledgement(&did(), "2026-10-26", &documents, &guard(1))
        .await
        .unwrap();
    assert_eq!(retry, None);
    let next = investor
        .record_deposit_acknowledgement(&did(), "2026-10-26", &documents, &guard(2))
        .await
        .unwrap();
    assert!(next.is_some());

    assert_eq!(count(&sql, "deposit_acknowledgement").await, 2);
    assert_eq!(count(&sql, "investor").await, 1);
    let row: (i32, bool, String, Json<Value>) = sqlx::query_as(
        "SELECT count, first_acknowledged_at = last_acknowledged_at, request_guard, documents \
         FROM deposit_acknowledgement WHERE request_guard = $1",
    )
    .bind(guard(1).as_str())
    .fetch_one(&sql)
    .await
    .unwrap();
    assert_eq!(row.0, 1);
    assert!(row.1);
    assert_eq!(row.2, guard(1).as_str());
    assert_eq!(row.3 .0, documents);
}

#[tokio::test]
async fn curator_cannot_record_deposit_acknowledgements() {
    let database = TestDatabase::start().await;
    let error = database
        .records("records_curator")
        .record_deposit_acknowledgement(&did(), "2026-10-26", &json!({}), &guard(1))
        .await
        .unwrap_err();
    assert!(is_permission_denied(&error), "{error:?}");
}

static SIGNATURE_VAULT: LazyLock<SolanaPubkey> = LazyLock::new(|| vault(1));
static SIGNATURE_WALLET: LazyLock<SolanaPubkey> = LazyLock::new(|| vault(2));
static SIGNATURE_PROPOSAL_PDA: LazyLock<SolanaPubkey> = LazyLock::new(|| vault(3));

fn new_signature<'a>(
    typed_name: &'a TypedName,
    documents: &'a Value,
    submit_by_unix: i64,
) -> NewSubscriptionSignature<'a> {
    NewSubscriptionSignature {
        vault: &SIGNATURE_VAULT,
        wallet: &SIGNATURE_WALLET,
        proposal_id: u64::MAX,
        proposal_pda: &SIGNATURE_PROPOSAL_PDA,
        amount_atomic: 1_000_000,
        typed_name,
        subject_type: KycSubjectType::Individual,
        wording_version: "2026-11-10",
        document_set_id: "2026-10-26",
        documents,
        submit_by_unix,
        entity: None,
    }
}

#[tokio::test]
async fn subscription_signature_is_recorded_once_per_proposal() {
    let database = TestDatabase::start().await;
    let investor = database.records("records_investor");
    let sql = database.sql("records_investor");
    let documents =
        json!({"offering-memorandum": "2026-09-10", "subscription-agreement": "2026-10-26"});
    let submit_by_unix = OffsetDateTime::now_utc().unix_timestamp() + 3_600;
    let name = TypedName::parse("Jane Q Public").unwrap();

    let signature = investor
        .record_subscription_signature(&did(), &new_signature(&name, &documents, submit_by_unix))
        .await
        .unwrap();
    assert_eq!(signature.vault, vault(1));
    assert_eq!(signature.wallet, vault(2));
    assert_eq!(signature.proposal_id, u64::MAX);
    assert_eq!(signature.proposal_pda, vault(3));
    assert_eq!(signature.amount_atomic, 1_000_000);
    assert_eq!(signature.typed_name, "Jane Q Public");
    assert_eq!(signature.subject_type, KycSubjectType::Individual);
    assert_eq!(signature.wording_version, "2026-11-10");
    assert_eq!(signature.document_set_id, "2026-10-26");
    assert_eq!(signature.source, RecordSource::App);
    assert_eq!(signature.submit_by, at(submit_by_unix));
    assert!(signature.signed_at < signature.submit_by);

    let other = TypedName::parse("Someone Else").unwrap();
    let retry = investor
        .record_subscription_signature(
            &did(),
            &new_signature(&other, &documents, submit_by_unix + 60),
        )
        .await
        .unwrap();
    assert_eq!(retry.typed_name, "Someone Else");
    assert_eq!(retry.submit_by, at(submit_by_unix + 60));
    assert!(retry.signed_at >= signature.signed_at);

    assert_eq!(count(&sql, "subscription_signature").await, 1);
    assert_eq!(count(&sql, "investor").await, 1);
    let row: (String, Json<Value>) = sqlx::query_as(
        "SELECT typed_name, documents FROM subscription_signature WHERE proposal_pda = $1",
    )
    .bind(vault(3).as_str())
    .fetch_one(&sql)
    .await
    .unwrap();
    assert_eq!(row.0, "Someone Else");
    assert_eq!(row.1 .0, documents);
}

#[tokio::test]
async fn subscription_signature_checks_name_and_submit_by() {
    let database = TestDatabase::start().await;
    let investor = database.records("records_investor");
    let sql = database.sql("records_investor");
    sqlx::query("INSERT INTO investor (did) VALUES ($1) ON CONFLICT DO NOTHING")
        .bind(did().as_str())
        .execute(&sql)
        .await
        .unwrap();

    let insert = "INSERT INTO subscription_signature \
        (did, vault, wallet, proposal_id, proposal_pda, amount_atomic, typed_name, subject_type, \
         wording_version, document_set_id, documents, submit_by) \
        VALUES ($1, $2, $3, 1, $4, $5::numeric, $6, 'individual', '2026-11-10', '2026-10-26', '{}', \
                now() + interval '1 hour')";
    for (pda, amount, typed_name) in [(vault(4), "1000000", "   "), (vault(5), "0", "Jane")] {
        let error = sqlx::query(insert)
            .bind(did().as_str())
            .bind(vault(1).as_str())
            .bind(vault(2).as_str())
            .bind(pda.as_str())
            .bind(amount)
            .bind(typed_name)
            .execute(&sql)
            .await
            .unwrap_err();
        assert_eq!(
            sql_error_code(&error).as_deref(),
            Some("23514"),
            "{error:?}"
        );
    }

    let name = TypedName::parse("Jane").unwrap();
    let documents = json!({});
    let submit_by_unix = OffsetDateTime::now_utc().unix_timestamp() - 10;
    let error = investor
        .record_subscription_signature(&did(), &new_signature(&name, &documents, submit_by_unix))
        .await
        .unwrap_err();
    assert_eq!(sql_code(&error).as_deref(), Some("23514"), "{error:?}");
    assert_eq!(count(&sql, "subscription_signature").await, 0);
}

#[tokio::test]
async fn subscription_signature_keeps_the_entity_block() {
    let database = TestDatabase::start().await;
    let investor = database.records("records_investor");
    let sql = database.sql("records_investor");
    let documents = json!({});
    let submit_by_unix = OffsetDateTime::now_utc().unix_timestamp() + 3_600;
    let signer = TypedName::parse("Jane Q Public").unwrap();
    let company = TypedName::parse("Acme Ltd").unwrap();
    let title = TypedName::parse("Director").unwrap();
    let mut signature = new_signature(&signer, &documents, submit_by_unix);
    signature.subject_type = KycSubjectType::Company;
    signature.entity = Some(EntitySignatory {
        investor_name: &company,
        signatory_title: &title,
    });

    let recorded = investor
        .record_subscription_signature(&did(), &signature)
        .await
        .unwrap();
    assert_eq!(recorded.subject_type, KycSubjectType::Company);
    assert_eq!(recorded.investor_name.as_deref(), Some("Acme Ltd"));
    assert_eq!(recorded.signatory_title.as_deref(), Some("Director"));
    assert!(recorded.authority_confirmed);

    let other_title = TypedName::parse("CEO").unwrap();
    signature.entity = Some(EntitySignatory {
        investor_name: &company,
        signatory_title: &other_title,
    });
    let retry = investor
        .record_subscription_signature(&did(), &signature)
        .await
        .unwrap();
    assert_eq!(retry.signatory_title.as_deref(), Some("CEO"));
    assert_eq!(count(&sql, "subscription_signature").await, 1);

    // An individual's row carries no block, and a business's carries all of it or, signed
    // before V6, none.
    let insert = "INSERT INTO subscription_signature \
        (did, vault, wallet, proposal_id, proposal_pda, amount_atomic, typed_name, subject_type, \
         wording_version, document_set_id, documents, submit_by, investor_name, signatory_title, \
         authority_confirmed) \
        VALUES ($1, $2, $3, 1, $4, 1000000, 'Jane', $5, '2026-11-13', '2026-10-26', '{}', \
                now() + interval '1 hour', $6, $7, $8)";
    let insert_row = |pda: SolanaPubkey,
                      subject_type: KycSubjectType,
                      investor_name: Option<&'static str>,
                      signatory_title: Option<&'static str>,
                      confirmed: bool| {
        sqlx::query(insert)
            .bind(did().as_str())
            .bind(vault(1).as_str())
            .bind(vault(2).as_str())
            .bind(pda.as_str())
            .bind(subject_type)
            .bind(investor_name)
            .bind(signatory_title)
            .bind(confirmed)
            .execute(&sql)
    };
    for (pda, subject_type, investor_name, signatory_title, confirmed) in [
        (
            vault(4),
            KycSubjectType::Individual,
            Some("Acme Ltd"),
            Some("Director"),
            true,
        ),
        (
            vault(5),
            KycSubjectType::Company,
            Some("Acme Ltd"),
            None,
            true,
        ),
        (
            vault(6),
            KycSubjectType::Company,
            Some("Acme Ltd"),
            Some("Director"),
            false,
        ),
        (
            vault(7),
            KycSubjectType::Company,
            Some("  "),
            Some("Director"),
            true,
        ),
    ] {
        let error = insert_row(pda, subject_type, investor_name, signatory_title, confirmed)
            .await
            .unwrap_err();
        assert_eq!(
            sql_error_code(&error).as_deref(),
            Some("23514"),
            "{subject_type:?} {investor_name:?} {signatory_title:?} {confirmed}: {error:?}"
        );
    }
    insert_row(vault(8), KycSubjectType::Company, None, None, false)
        .await
        .unwrap();
    assert_eq!(count(&sql, "subscription_signature").await, 2);
}

#[tokio::test]
async fn curator_cannot_record_subscription_signatures() {
    let database = TestDatabase::start().await;
    let name = TypedName::parse("Jane").unwrap();
    let documents = json!({});
    let submit_by_unix = OffsetDateTime::now_utc().unix_timestamp() + 3_600;
    let error = database
        .records("records_curator")
        .record_subscription_signature(&did(), &new_signature(&name, &documents, submit_by_unix))
        .await
        .unwrap_err();
    assert!(is_permission_denied(&error), "{error:?}");
}

fn new_acceptance(wording_version: &str) -> NewRedemptionAcceptance<'_> {
    NewRedemptionAcceptance {
        vault: &SIGNATURE_VAULT,
        wallet: &SIGNATURE_WALLET,
        proposal_id: u64::MAX,
        proposal_pda: &SIGNATURE_PROPOSAL_PDA,
        vtoken_amount_atomic: u64::MAX,
        wording_version,
    }
}

#[tokio::test]
async fn redemption_acceptance_is_recorded_once_per_proposal() {
    let database = TestDatabase::start().await;
    let investor = database.records("records_investor");
    let sql = database.sql("records_investor");

    let acceptance = investor
        .record_redemption_acceptance(&did(), &new_acceptance("2026-11-12"))
        .await
        .unwrap();
    assert_eq!(acceptance.vault, vault(1));
    assert_eq!(acceptance.wallet, vault(2));
    assert_eq!(acceptance.proposal_id, u64::MAX);
    assert_eq!(acceptance.proposal_pda, vault(3));
    assert_eq!(acceptance.vtoken_amount_atomic, u64::MAX);
    assert_eq!(acceptance.wording_version, "2026-11-12");

    // A retried build keeps what was first accepted.
    let retry = investor
        .record_redemption_acceptance(&did(), &new_acceptance("2026-12-01"))
        .await
        .unwrap();
    assert_eq!(retry, acceptance);

    assert_eq!(count(&sql, "redemption_acceptance").await, 1);
    assert_eq!(count(&sql, "investor").await, 1);
}

#[tokio::test]
async fn redemption_acceptance_is_not_returned_to_another_investor() {
    let database = TestDatabase::start().await;
    let investor = database.records("records_investor");
    investor
        .record_redemption_acceptance(&did(), &new_acceptance("2026-11-12"))
        .await
        .unwrap();

    let other = Did::parse("did:privy:cm3other").unwrap();
    let error = investor
        .record_redemption_acceptance(&other, &new_acceptance("2026-11-12"))
        .await
        .unwrap_err();
    assert!(
        matches!(error, RecordsError::Database(sqlx::Error::RowNotFound)),
        "{error:?}"
    );
    // The failed call rolls back, so the other investor is not created either.
    assert_eq!(
        count(&database.sql("records_investor"), "investor").await,
        1
    );
}

#[tokio::test]
async fn vault_access_grant_revoke_regrant() {
    let database = TestDatabase::start().await;
    let curator = database.records("records_curator");
    let sql = database.sql("records_curator");
    let d = json!({"trigger": "test"});
    let did = did();
    let vault = vault(1);

    let grant = || curator.grant_vault_access(CURATOR, &did, &vault, d.clone());
    let revoke = || curator.revoke_vault_access(CURATOR, &did, &vault, json!({"reason": "test"}));
    assert_eq!(grant().await.unwrap(), GrantOutcome::Granted);
    assert_eq!(grant().await.unwrap(), GrantOutcome::AlreadyActive);
    assert_eq!(
        curator.active_vaults(&did).await.unwrap(),
        vec![vault.clone()]
    );
    assert!(revoke().await.unwrap());
    assert!(!revoke().await.unwrap());
    assert_eq!(curator.active_vaults(&did).await.unwrap(), vec![]);
    assert_eq!(grant().await.unwrap(), GrantOutcome::Regranted);
    assert_eq!(
        curator.active_vaults(&did).await.unwrap(),
        vec![vault.clone()]
    );

    assert_eq!(count(&sql, "vault_access").await, 1);
    let (active, _, source) = vault_row(&sql, &vault).await;
    assert!(active);
    assert_eq!(source, "app");
    let granted = audit_rows(&sql, "vault_access_granted").await;
    assert_eq!(granted.len(), 3);
    for row in &granted {
        assert_eq!(row.0, "curator-backend");
        assert_eq!(row.1.as_deref(), Some(vault.as_str()));
        assert_eq!(row.2, None);
    }
    let details: Vec<&Value> = granted.iter().map(|row| &row.3 .0).collect();
    assert_eq!(
        details,
        vec![
            &json!({"trigger": "test", "regrant": false}),
            &json!({"trigger": "test", "regrant": false, "already_active": true}),
            &json!({"trigger": "test", "regrant": true}),
        ]
    );
    let revoked = audit_rows(&sql, "vault_access_revoked").await;
    let details: Vec<&Value> = revoked.iter().map(|row| &row.3 .0).collect();
    assert_eq!(
        details,
        vec![
            &json!({"reason": "test"}),
            &json!({"reason": "test", "was_active": false}),
        ]
    );
    assert_eq!(count(&sql, "investor").await, 1);
}

#[tokio::test]
async fn revoke_without_a_row_still_audits() {
    let database = TestDatabase::start().await;
    let curator = database.records("records_curator");
    let sql = database.sql("records_curator");

    let revoked = curator
        .revoke_vault_access(CURATOR, &did(), &vault(9), json!({}))
        .await
        .unwrap();
    assert!(!revoked);
    assert_eq!(count(&sql, "vault_access").await, 0);
    let rows = audit_rows(&sql, "vault_access_revoked").await;
    assert_eq!(rows.len(), 1);
    assert_eq!(rows[0].3 .0, json!({"was_active": false}));
}

#[tokio::test]
async fn investor_cannot_grant_or_revoke_vault_access() {
    let database = TestDatabase::start().await;
    database
        .records("records_curator")
        .grant_vault_access(CURATOR, &did(), &vault(1), json!({}))
        .await
        .unwrap();

    let investor = database.records("records_investor");
    let error = investor
        .grant_vault_access(CURATOR, &did(), &vault(1), json!({}))
        .await
        .unwrap_err();
    assert!(is_permission_denied(&error), "{error:?}");
    let error = investor
        .revoke_vault_access(CURATOR, &did(), &vault(1), json!({}))
        .await
        .unwrap_err();
    assert!(is_permission_denied(&error), "{error:?}");
    let (active, _, _) = vault_row(&database.sql(TestDatabase::ADMIN), &vault(1)).await;
    assert!(active);
}

#[tokio::test]
async fn wallet_grants_round_trip() {
    let database = TestDatabase::start().await;
    let curator = database.records("records_curator");
    let sql = database.sql("records_curator");
    curator
        .grant_vault_access(CURATOR, &did(), &vault(1), json!({}))
        .await
        .unwrap();

    let grant = |wallet: SolanaPubkey| {
        let curator = curator.clone();
        async move {
            curator
                .record_wallet_grant(
                    CURATOR,
                    &did(),
                    &vault(1),
                    &wallet,
                    json!({"on_chain": "whitelisted"}),
                )
                .await
                .unwrap()
        }
    };
    let revoke = |wallet: SolanaPubkey| {
        let curator = curator.clone();
        async move {
            curator
                .revoke_wallet_grant(
                    CURATOR,
                    &did(),
                    &vault(1),
                    &wallet,
                    json!({"on_chain": "removed"}),
                )
                .await
                .unwrap()
        }
    };
    assert_eq!(grant(vault(2)).await, GrantOutcome::Granted);
    assert_eq!(grant(vault(2)).await, GrantOutcome::AlreadyActive);
    assert_eq!(grant(vault(3)).await, GrantOutcome::Granted);
    assert_eq!(
        sorted(curator.wallet_grants(&did(), &vault(1)).await.unwrap()),
        sorted(vec![vault(2), vault(3)])
    );
    assert!(revoke(vault(2)).await);
    assert!(!revoke(vault(2)).await);
    assert!(revoke(vault(3)).await);
    assert_eq!(
        sorted(curator.wallet_grants(&did(), &vault(1)).await.unwrap()),
        sorted(vec![vault(2), vault(3)])
    );
    assert_eq!(grant(vault(2)).await, GrantOutcome::Regranted);

    let granted = audit_rows(&sql, "vault_wallet_granted").await;
    assert_eq!(granted.len(), 3);
    assert!(granted.iter().all(|row| row.2.is_some()));
    let regrants: Vec<&Value> = granted.iter().map(|row| &row.3 .0["regrant"]).collect();
    assert_eq!(regrants, vec![&json!(false), &json!(false), &json!(true)]);
    assert_eq!(audit_count(&sql, "vault_wallet_revoked").await, 2);
    let active: Vec<(String, bool)> = sqlx::query_as(
        "SELECT wallet, revoked_at IS NULL FROM vault_wallet_grant WHERE did = $1 ORDER BY wallet",
    )
    .bind(did().as_str())
    .fetch_all(&sql)
    .await
    .unwrap();
    assert_eq!(
        active,
        vec![
            (vault(2).as_str().to_owned(), true),
            (vault(3).as_str().to_owned(), false)
        ]
    );
}

#[tokio::test]
async fn wallet_grant_requires_vault_access() {
    let database = TestDatabase::start().await;
    let sql = database.sql("records_curator");
    let error = database
        .records("records_curator")
        .record_wallet_grant(CURATOR, &did(), &vault(1), &vault(2), json!({}))
        .await
        .unwrap_err();
    assert_eq!(sql_code(&error).as_deref(), Some("23503"), "{error:?}");
    assert_eq!(count(&sql, "vault_wallet_grant").await, 0);
    assert_eq!(audit_count(&sql, "vault_wallet_granted").await, 0);
}

#[tokio::test]
async fn investor_profile_is_empty_for_an_unknown_did() {
    let database = TestDatabase::start().await;
    let profile = database
        .records("records_investor")
        .investor_profile(&did())
        .await
        .unwrap();
    assert_eq!(profile, InvestorProfile::default());
    assert_eq!(
        count(&database.sql("records_investor"), "investor").await,
        0
    );
}

#[tokio::test]
async fn investor_profile_reflects_terms_subject_type_and_active_vaults() {
    let database = TestDatabase::start().await;
    let investor = database.records("records_investor");
    let curator = database.records("records_curator");
    investor
        .record_terms_acceptance(&did(), "1.0")
        .await
        .unwrap();
    let expected = investor
        .record_terms_acceptance(&did(), "2.0")
        .await
        .unwrap();
    investor
        .set_kyc_subject_type(&did(), KycSubjectType::Company)
        .await
        .unwrap();
    for n in [2, 1, 3] {
        curator
            .grant_vault_access(CURATOR, &did(), &vault(n), json!({}))
            .await
            .unwrap();
    }
    curator
        .revoke_vault_access(CURATOR, &did(), &vault(3), json!({}))
        .await
        .unwrap();

    let profile = investor.investor_profile(&did()).await.unwrap();
    assert_eq!(profile.terms, Some(expected));
    assert_eq!(profile.kyc_subject_type, Some(KycSubjectType::Company));
    assert_eq!(profile.active_vaults, vec![vault(1), vault(2)]);
    assert_eq!(curator.investor_profile(&did()).await.unwrap(), profile);
}

#[tokio::test]
async fn active_wallet_holders_lists_only_live_grants() {
    let database = TestDatabase::start().await;
    let curator = database.records("records_curator");
    let other = Did::parse("did:privy:cm3otherinvestor").unwrap();
    let wallet = vault(9);
    for who in [&did(), &other] {
        curator
            .grant_vault_access(CURATOR, who, &vault(1), json!({}))
            .await
            .unwrap();
        curator
            .record_wallet_grant(CURATOR, who, &vault(1), &wallet, json!({}))
            .await
            .unwrap();
    }
    assert_eq!(
        curator
            .active_wallet_holders(&vault(1), &wallet)
            .await
            .unwrap(),
        vec![other.clone(), did()]
    );

    curator
        .revoke_wallet_grant(CURATOR, &did(), &vault(1), &wallet, json!({}))
        .await
        .unwrap();
    assert_eq!(
        curator
            .active_wallet_holders(&vault(1), &wallet)
            .await
            .unwrap(),
        vec![other]
    );
    assert!(curator
        .active_wallet_holders(&vault(2), &wallet)
        .await
        .unwrap()
        .is_empty());
}

#[tokio::test]
async fn notify_signup_is_recorded_once_per_address_and_vault() {
    let database = TestDatabase::start().await;
    let investor = database.records("records_investor");
    let admin = database.sql(TestDatabase::ADMIN);

    investor
        .record_notify_signup(
            "\tJane@Example.com \n",
            UpcomingVault::TBills,
            ConsentVersion::new("notify-v1"),
        )
        .await
        .unwrap();
    // A repeat, even spelled differently, succeeds like a first signup, so the caller learns
    // nothing about the list.
    investor
        .record_notify_signup(
            "jane@example.COM",
            UpcomingVault::TBills,
            ConsentVersion::new("notify-v2"),
        )
        .await
        .unwrap();
    investor
        .record_notify_signup(
            "jane@example.com",
            UpcomingVault::PrivateCredit,
            ConsentVersion::new("notify-v2"),
        )
        .await
        .unwrap();

    assert_eq!(count(&admin, "notify_signup").await, 2);
    let (stored, consent, refreshed): (String, String, bool) = sqlx::query_as(
        "SELECT email, consent_version, consented_at > signed_up_at \
         FROM notify_signup WHERE upcoming_vault = 'tbills'",
    )
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!(stored, "jane@example.com");
    assert_eq!(
        consent, "notify-v2",
        "the latest consent replaces the first"
    );
    assert!(
        refreshed,
        "the consent time moves on while the signup time stays"
    );
    assert_eq!(
        count(&admin, "investor").await,
        0,
        "a signup names no investor"
    );
}

#[tokio::test]
async fn curator_cannot_record_notify_signups() {
    let database = TestDatabase::start().await;
    let error = database
        .records("records_curator")
        .record_notify_signup(
            "jane@example.com",
            UpcomingVault::TBills,
            ConsentVersion::new("notify-v1"),
        )
        .await
        .unwrap_err();
    assert!(is_permission_denied(&error), "{error:?}");
}

#[tokio::test]
async fn malformed_notify_signups_are_rejected() {
    let database = TestDatabase::start().await;
    let investor = database.records("records_investor");
    let long_local = format!("{}@example.com", "a".repeat(65));
    let too_long = format!("a@{}.com", "b".repeat(250));
    let long_consent = ConsentVersion::new("c".repeat(65).leak());
    let cases = [
        ("", ConsentVersion::new("v1")),
        ("jane", ConsentVersion::new("v1")),
        ("jane@example", ConsentVersion::new("v1")),
        ("jane@@example.com", ConsentVersion::new("v1")),
        ("jane@example..com", ConsentVersion::new("v1")),
        ("ja ne@example.com", ConsentVersion::new("v1")),
        ("jane\0@example.com", ConsentVersion::new("v1")),
        (long_local.as_str(), ConsentVersion::new("v1")),
        (too_long.as_str(), ConsentVersion::new("v1")),
        ("jane@example.com", ConsentVersion::new(" ")),
        ("jane@example.com", long_consent),
    ];
    for (email, consent) in cases {
        let error = investor
            .record_notify_signup(email, UpcomingVault::TBills, consent)
            .await
            .unwrap_err();
        assert!(
            matches!(error, RecordsError::InvalidNotifySignup),
            "{email:?} {consent:?}: {error:?}"
        );
    }

    investor
        .record_notify_signup(
            &format!("{}@example.com", "a".repeat(64)),
            UpcomingVault::TBills,
            ConsentVersion::new("v1"),
        )
        .await
        .expect("a 64-character local part is the longest allowed and should pass");
    assert_eq!(
        count(&database.sql(TestDatabase::ADMIN), "notify_signup").await,
        1
    );
}

const WAITLIST_UPSERT: &str = "INSERT INTO waitlist_signup (did, email, source, consent_version) \
     VALUES ($1, $2, $3, $4) \
     ON CONFLICT (did) DO UPDATE \
     SET email = EXCLUDED.email, consent_version = EXCLUDED.consent_version, consented_at = now()";

async fn waitlist_upsert(
    pool: &PgPool,
    did: &str,
    email: &str,
    source: &str,
    consent: &str,
) -> Result<(), sqlx::Error> {
    sqlx::query(WAITLIST_UPSERT)
        .bind(did)
        .bind(email)
        .bind(source)
        .bind(consent)
        .execute(pool)
        .await
        .map(|_| ())
}

#[tokio::test]
async fn waitlist_signup_is_one_row_per_investor() {
    let database = TestDatabase::start().await;
    let investor = database.sql("records_investor");
    let admin = database.sql(TestDatabase::ADMIN);
    let did = did();
    sqlx::query("INSERT INTO investor (did) VALUES ($1)")
        .bind(did.as_str())
        .execute(&investor)
        .await
        .unwrap();

    waitlist_upsert(
        &investor,
        did.as_str(),
        "jane@example.com",
        "investor-ui-welcome-modal",
        "waitlist-v1",
    )
    .await
    .unwrap();
    // Signing up again, with a new Privy email or from another source, refreshes the row rather
    // than adding one.
    waitlist_upsert(
        &investor,
        did.as_str(),
        "jane@new.example.com",
        "investor-ui-welcome-modal",
        "waitlist-v2",
    )
    .await
    .unwrap();
    waitlist_upsert(
        &investor,
        did.as_str(),
        "jane@new.example.com",
        "app-other-waitlist",
        "waitlist-v3",
    )
    .await
    .unwrap();

    assert_eq!(count(&admin, "waitlist_signup").await, 1);
    let (email, source, consent, refreshed): (String, String, String, bool) = sqlx::query_as(
        "SELECT email, source, consent_version, consented_at > signed_up_at FROM waitlist_signup",
    )
    .fetch_one(&admin)
    .await
    .unwrap();
    assert_eq!(
        email, "jane@new.example.com",
        "the latest email replaces the first"
    );
    assert_eq!(
        source, "investor-ui-welcome-modal",
        "the first source is kept"
    );
    assert_eq!(
        consent, "waitlist-v3",
        "the latest consent replaces the first"
    );
    assert!(
        refreshed,
        "the consent time moves on while the signup time stays"
    );
}

#[tokio::test]
async fn curator_cannot_record_waitlist_signups() {
    let database = TestDatabase::start().await;
    let did = did();
    sqlx::query("INSERT INTO investor (did) VALUES ($1)")
        .bind(did.as_str())
        .execute(&database.sql(TestDatabase::ADMIN))
        .await
        .unwrap();

    let error = waitlist_upsert(
        &database.sql("records_curator"),
        did.as_str(),
        "jane@example.com",
        "investor-ui-welcome-modal",
        "waitlist-v1",
    )
    .await
    .unwrap_err();
    assert!(is_sql_permission_denied(&error), "{error:?}");
}

#[tokio::test]
async fn malformed_waitlist_signups_are_rejected() {
    let database = TestDatabase::start().await;
    let investor = database.sql("records_investor");
    let did = did();
    sqlx::query("INSERT INTO investor (did) VALUES ($1)")
        .bind(did.as_str())
        .execute(&investor)
        .await
        .unwrap();
    let long_source = "a".repeat(65);
    let long_consent = "c".repeat(65);
    let cases = [
        // (did, email, source, consent, why)
        (
            "did:privy:unknown",
            "jane@example.com",
            "investor-ui-welcome-modal",
            "v1",
            "no investor row",
        ),
        (
            did.as_str(),
            "jane",
            "investor-ui-welcome-modal",
            "v1",
            "not an email",
        ),
        (
            did.as_str(),
            "Jane@Example.com",
            "investor-ui-welcome-modal",
            "v1",
            "email not lowercased",
        ),
        (
            did.as_str(),
            "jane@example.com",
            "App-Welcome",
            "v1",
            "source not a lowercase slug",
        ),
        (
            did.as_str(),
            "jane@example.com",
            "app welcome",
            "v1",
            "source with a space",
        ),
        (
            did.as_str(),
            "jane@example.com",
            "-app",
            "v1",
            "source starting with a hyphen",
        ),
        (
            did.as_str(),
            "jane@example.com",
            long_source.as_str(),
            "v1",
            "source too long",
        ),
        (
            did.as_str(),
            "jane@example.com",
            "investor-ui-welcome-modal",
            " ",
            "blank consent",
        ),
        (
            did.as_str(),
            "jane@example.com",
            "investor-ui-welcome-modal",
            long_consent.as_str(),
            "consent too long",
        ),
    ];
    for (did, email, source, consent, why) in cases {
        let error = waitlist_upsert(&investor, did, email, source, consent)
            .await
            .unwrap_err();
        assert!(
            matches!(&error, sqlx::Error::Database(db)
                if matches!(db.code().as_deref(), Some("23514" | "23503"))),
            "{why}: {error:?}"
        );
    }
    assert_eq!(
        count(&database.sql(TestDatabase::ADMIN), "waitlist_signup").await,
        0
    );
}
