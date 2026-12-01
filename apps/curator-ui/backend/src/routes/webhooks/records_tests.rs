//! The webhooks against a real investor records database (Testcontainers) and
//! mock Privy, gateway and Solana RPC, run as `records_curator` so the role's
//! grants are under test too. Selected by the `database` nextest profile.

use std::{
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc,
    },
    time::Duration,
};

use anchor_lang::prelude::Pubkey;
use axum::{
    body::{to_bytes, Body},
    http::{header::CONTENT_TYPE, Method, Request, StatusCode},
    Router,
};
use investor_records::{testing::TestDatabase, AuditActor, Did, InvestorRecords, SolanaPubkey};
use serde_json::{json, Value};
use sqlx::PgPool;
use time::OffsetDateTime;
use tokio::sync::Semaphore;
use tower::ServiceExt;

use super::{mocks::*, revoke_whitelist};
use crate::{
    config::{CuratorBackendSettings, CuratorContractSettings, PrivyApiConfig},
    contract::vault_authority_pda,
    privy::PrivyApiClient,
    routes::router_with_state,
    state::AppState,
};

const DID: &str = "did:privy:test";
const SUMSUB_SECRET: &str = "test-sumsub-webhook-secret";
const PRIVY_SECRET: &str = "whsec_dGVzdC1wcml2eS13ZWJob29rLXNlY3JldA==";
const ROLE: &str = "records_curator";

type AuditRow = (
    String,
    String,
    Option<String>,
    Option<String>,
    sqlx::types::Json<Value>,
);

fn did() -> Did {
    Did::parse(DID).unwrap()
}

fn key(pubkey: &Pubkey) -> SolanaPubkey {
    SolanaPubkey::parse(&pubkey.to_string()).unwrap()
}

/// `N` fresh wallets in base58 order, which is the order the probes return them in.
fn wallets<const N: usize>() -> [Pubkey; N] {
    let mut wallets: Vec<Pubkey> = (0..N).map(|_| Pubkey::new_unique()).collect();
    wallets.sort_by_key(ToString::to_string);
    wallets.try_into().unwrap()
}

/// The vault the test settings name, with a vToken mint the mock chain serves.
struct Vault {
    contract: CuratorContractSettings,
    vtoken_mint: Pubkey,
}

impl Vault {
    fn new() -> Self {
        Self {
            contract: CuratorContractSettings::for_tests(),
            vtoken_mint: Pubkey::new_unique(),
        }
    }

    fn address(&self) -> Pubkey {
        self.contract.vault_address
    }

    fn account(&self) -> (Pubkey, MockAccount) {
        (
            self.address(),
            vault_account(self.contract.vault_program_id, self.vtoken_mint),
        )
    }

    fn entry(&self, wallet: Pubkey) -> (Pubkey, MockAccount) {
        (
            entry_pda(self.contract.vault_program_id, self.vtoken_mint, wallet),
            whitelist_entry(self.contract.vault_program_id),
        )
    }

    fn authority(&self) -> (Pubkey, MockAccount) {
        (
            vault_authority_pda(&self.contract, self.address()),
            vault_authority_account(self.contract.rbac_program_id, Pubkey::new_unique()),
        )
    }
}

struct Stack {
    _database: TestDatabase,
    sql: PgPool,
    chain: MockChain,
    privy_hits: Arc<AtomicUsize>,
    gate: Option<Arc<Semaphore>>,
    screening_hits: Arc<AtomicUsize>,
    state: AppState,
}

async fn stack(linked: &[Pubkey], accounts: Vec<(Pubkey, MockAccount)>, gated: bool) -> Stack {
    let database = TestDatabase::start().await;
    let (rpc_url, chain) = spawn_mock_rpc(accounts).await;
    let (privy_url, privy_hits) = spawn_mock_privy(linked).await;
    let (gateway_url, gate, screening_hits) = if gated {
        let (url, gate, hits) = spawn_gated_mock_gateway().await;
        (url, Some(gate), hits)
    } else {
        let (url, hits) = spawn_mock_gateway(Some(true)).await;
        (url, None, hits)
    };
    let mut settings = CuratorBackendSettings::for_tests();
    settings.contract.internal_rpc_url = rpc_url.into();
    settings.webhooks.privy_api = Some(PrivyApiConfig {
        app_id: "test-privy-app-id".to_string(),
        app_secret: "test-privy-app-secret".to_string().into(),
        base_url: privy_url,
    });
    settings.webhooks.screening_gateway_url = gateway_url;
    let state = AppState::new(settings, database.records(ROLE));
    Stack {
        sql: database.sql(TestDatabase::ADMIN),
        _database: database,
        chain,
        privy_hits,
        gate,
        screening_hits,
        state,
    }
}

impl Stack {
    fn app(&self) -> Router {
        router_with_state(self.state.clone())
    }

    fn privy(&self) -> &PrivyApiClient {
        self.state.privy.as_ref().expect("privy configured")
    }

    fn records(&self) -> &InvestorRecords {
        &self.state.records
    }

    fn whitelist(&self, vault: &Vault, wallet: Pubkey) {
        let (address, account) = vault.entry(wallet);
        self.chain
            .accounts
            .lock()
            .unwrap()
            .insert(address.to_string(), account);
    }

    fn script(&self, sends: impl IntoIterator<Item = Result<(), &'static str>>) {
        self.chain.sends.lock().unwrap().extend(sends);
    }

    fn send_calls(&self) -> usize {
        self.chain.send_calls.load(Ordering::SeqCst)
    }

    fn screening_hits(&self) -> usize {
        self.screening_hits.load(Ordering::SeqCst)
    }

    async fn access(&self, vault: &Pubkey) -> Option<(OffsetDateTime, Option<OffsetDateTime>)> {
        sqlx::query_as(
            "SELECT granted_at, revoked_at FROM vault_access WHERE did = $1 AND vault = $2",
        )
        .bind(DID)
        .bind(vault.to_string())
        .fetch_optional(&self.sql)
        .await
        .unwrap()
    }

    async fn access_rows(&self) -> i64 {
        sqlx::query_scalar("SELECT count(*) FROM vault_access WHERE did = $1")
            .bind(DID)
            .fetch_one(&self.sql)
            .await
            .unwrap()
    }

    async fn grants(&self, vault: &Pubkey) -> Vec<(String, bool)> {
        sqlx::query_as(
            "SELECT wallet, revoked_at IS NULL FROM vault_wallet_grant \
             WHERE did = $1 AND vault = $2 ORDER BY wallet",
        )
        .bind(DID)
        .bind(vault.to_string())
        .fetch_all(&self.sql)
        .await
        .unwrap()
    }

    async fn audit(&self, did: &str) -> Vec<AuditRow> {
        sqlx::query_as(
            "SELECT actor, action, vault, wallet, details FROM audit_event \
             WHERE subject_did = $1 ORDER BY occurred_at, action, wallet",
        )
        .bind(did)
        .fetch_all(&self.sql)
        .await
        .unwrap()
    }

    async fn investors(&self) -> i64 {
        sqlx::query_scalar("SELECT count(*) FROM investor WHERE did = $1")
            .bind(DID)
            .fetch_one(&self.sql)
            .await
            .unwrap()
    }
}

fn sumsub_request(body: String) -> Request<Body> {
    Request::builder()
        .method(Method::POST)
        .uri("/api/webhooks/sumsub")
        .header(CONTENT_TYPE, "application/json")
        .header("X-Payload-Digest-Alg", "HMAC_SHA256_HEX")
        .header(
            "X-Payload-Digest",
            sumsub_digest(SUMSUB_SECRET, body.as_bytes()),
        )
        .body(Body::from(body))
        .unwrap()
}

fn privy_request(body: String) -> Request<Body> {
    let mut request = Request::builder()
        .method(Method::POST)
        .uri("/api/webhooks/privy")
        .header(CONTENT_TYPE, "application/json");
    for (name, value) in svix_headers(PRIVY_SECRET, &body) {
        request = request.header(name, value);
    }
    request.body(Body::from(body)).unwrap()
}

async fn post(app: Router, request: Request<Body>) -> (StatusCode, Value) {
    let response = app.oneshot(request).await.unwrap();
    let status = response.status();
    let body = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    (status, serde_json::from_slice(&body).unwrap())
}

fn counts(
    whitelisted: usize,
    already_whitelisted: usize,
    revoked: usize,
    already_revoked: usize,
) -> Value {
    json!({
        "received": true,
        "whitelisted": whitelisted,
        "alreadyWhitelisted": already_whitelisted,
        "revoked": revoked,
        "alreadyRevoked": already_revoked,
    })
}

fn rows<'a>(audit: &'a [AuditRow], action: &str) -> Vec<&'a AuditRow> {
    audit.iter().filter(|row| row.1 == action).collect()
}

fn wallet_of(row: &AuditRow) -> &str {
    row.3.as_deref().expect("a wallet row")
}

#[tokio::test(flavor = "multi_thread")]
async fn green_grants_access_and_records_wallets() {
    let vault = Vault::new();
    let [w1, w2] = wallets::<2>();
    let stack = stack(&[w1, w2], vec![vault.account()], false).await;
    let a = vault.address();
    stack.script([Ok(()), Ok(())]);

    let (status, body) = post(stack.app(), sumsub_request(green(DID, a))).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body, counts(2, 0, 0, 0));
    assert_eq!(stack.investors().await, 1);
    let (first_granted_at, revoked_at) = stack.access(&a).await.expect("access recorded");
    assert_eq!(revoked_at, None);
    assert_eq!(
        stack.grants(&a).await,
        vec![(w1.to_string(), true), (w2.to_string(), true)]
    );
    let audit = stack.audit(DID).await;
    assert!(audit.iter().all(|row| row.0 == "curator-backend"));
    let granted = rows(&audit, "vault_access_granted");
    assert_eq!(granted.len(), 1);
    assert_eq!(granted[0].2.as_deref(), Some(a.to_string().as_str()));
    assert_eq!(granted[0].3, None);
    assert_eq!(
        granted[0].4 .0,
        json!({ "trigger": "sumsub_review", "review_answer": "GREEN", "regrant": false })
    );
    let wallet_grants = rows(&audit, "vault_wallet_granted");
    assert_eq!(wallet_grants.len(), 2);
    for row in &wallet_grants {
        assert_eq!(
            row.4 .0,
            json!({ "trigger": "sumsub_review", "on_chain": "whitelisted", "regrant": false })
        );
    }
    assert_eq!(audit.len(), 3);
    assert_eq!(stack.send_calls(), 2);
    assert_eq!(stack.screening_hits(), 2);

    // Revoked in the records and whitelisted on-chain already: the redelivery
    // regrants without a submit.
    let records = stack.records();
    records
        .revoke_vault_access(
            AuditActor::CuratorBackend,
            &did(),
            &key(&a),
            json!({ "reason": "test" }),
        )
        .await
        .unwrap();
    for wallet in [w1, w2] {
        records
            .revoke_wallet_grant(
                AuditActor::CuratorBackend,
                &did(),
                &key(&a),
                &key(&wallet),
                json!({}),
            )
            .await
            .unwrap();
        stack.whitelist(&vault, wallet);
    }

    let (status, body) = post(stack.app(), sumsub_request(green(DID, a))).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body, counts(0, 2, 0, 0));
    assert_eq!(stack.access_rows().await, 1);
    let (granted_at, revoked_at) = stack.access(&a).await.expect("access recorded");
    assert_eq!(revoked_at, None);
    assert!(granted_at > first_granted_at);
    assert_eq!(
        stack.grants(&a).await,
        vec![(w1.to_string(), true), (w2.to_string(), true)]
    );
    let audit = stack.audit(DID).await;
    let granted = rows(&audit, "vault_access_granted");
    assert_eq!(granted.len(), 2);
    assert_eq!(granted[1].4 .0["regrant"], json!(true));
    assert_eq!(rows(&audit, "vault_access_revoked").len(), 1);
    let wallet_grants = rows(&audit, "vault_wallet_granted");
    assert_eq!(wallet_grants.len(), 4);
    let regranted: Vec<_> = wallet_grants
        .iter()
        .filter(|row| row.4 .0["on_chain"] == "already_whitelisted")
        .collect();
    assert_eq!(regranted.len(), 2);
    assert!(regranted
        .iter()
        .all(|row| row.4 .0["regrant"] == json!(true)));
    assert_eq!(rows(&audit, "vault_wallet_revoked").len(), 2);
    assert_eq!(stack.send_calls(), 2);
}

#[tokio::test(flavor = "multi_thread")]
async fn revoke_marks_access_and_grants_revoked() {
    let vault = Vault::new();
    let [w1, w2, w3] = wallets::<3>();
    let stack = stack(
        &[w1, w3],
        vec![
            vault.account(),
            vault.entry(w1),
            vault.entry(w2),
            vault.entry(w3),
            vault.authority(),
        ],
        false,
    )
    .await;
    let a = vault.address();
    let records = stack.records();
    records
        .grant_vault_access(AuditActor::CuratorBackend, &did(), &key(&a), json!({}))
        .await
        .unwrap();
    for wallet in [w1, w2] {
        records
            .record_wallet_grant(
                AuditActor::CuratorBackend,
                &did(),
                &key(&a),
                &key(&wallet),
                json!({}),
            )
            .await
            .unwrap();
    }
    stack.script([Ok(()), Ok(()), Ok(())]);

    let (status, body) = post(stack.app(), sumsub_request(red(DID, a))).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body, counts(0, 0, 3, 0));
    let (_, revoked_at) = stack.access(&a).await.expect("access recorded");
    assert!(revoked_at.is_some());
    assert_eq!(
        stack.grants(&a).await,
        vec![(w1.to_string(), false), (w2.to_string(), false)]
    );
    let audit = stack.audit(DID).await;
    let revoked = rows(&audit, "vault_access_revoked");
    assert_eq!(revoked.len(), 1);
    assert_eq!(
        revoked[0].4 .0,
        json!({ "reason": "sumsub_review", "review_answer": "RED" })
    );
    let wallet_revoked = rows(&audit, "vault_wallet_revoked");
    assert_eq!(
        wallet_revoked
            .iter()
            .map(|row| wallet_of(row))
            .collect::<Vec<_>>(),
        vec![w1.to_string(), w2.to_string()]
    );
    for row in &wallet_revoked {
        assert_eq!(
            row.4 .0,
            json!({ "reason": "sumsub_review", "on_chain": "removed" })
        );
    }
    assert_eq!(stack.send_calls(), 3);
}

#[tokio::test(flavor = "multi_thread")]
async fn privy_linked_account_whitelists_into_active_vaults_only() {
    let vault = Vault::new();
    let [w1] = wallets::<1>();
    let stack = stack(&[w1], vec![vault.account()], false).await;
    let a = vault.address();
    let b = Pubkey::new_unique();
    let records = stack.records();
    for v in [a, b] {
        records
            .grant_vault_access(AuditActor::CuratorBackend, &did(), &key(&v), json!({}))
            .await
            .unwrap();
    }
    records
        .revoke_vault_access(AuditActor::CuratorBackend, &did(), &key(&b), json!({}))
        .await
        .unwrap();
    let seeded = stack.audit(DID).await.len();
    stack.script([Ok(())]);

    let (status, body) = post(stack.app(), privy_request(linked_account_event(DID))).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body, counts(1, 0, 0, 0));
    assert_eq!(stack.grants(&a).await, vec![(w1.to_string(), true)]);
    assert!(stack.grants(&b).await.is_empty());
    let audit = stack.audit(DID).await;
    let wallet_grants = rows(&audit, "vault_wallet_granted");
    assert_eq!(wallet_grants.len(), 1);
    assert_eq!(
        wallet_grants[0].4 .0,
        json!({
            "trigger": "privy_event",
            "event_type": "user.linked_account",
            "on_chain": "whitelisted",
            "regrant": false,
        })
    );
    assert_eq!(audit.len(), seeded + 1);
    assert_eq!(stack.screening_hits(), 1);
    assert_eq!(stack.privy_hits.load(Ordering::SeqCst), 1);

    let nobody = "did:privy:nobody";
    let (status, body) = post(stack.app(), privy_request(linked_account_event(nobody))).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body, counts(0, 0, 0, 0));
    assert_eq!(stack.privy_hits.load(Ordering::SeqCst), 1);
    assert!(stack.audit(nobody).await.is_empty());
    assert_eq!(stack.audit(DID).await.len(), seeded + 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn retry_after_partial_failure_converges() {
    let vault = Vault::new();
    let [w1, w2] = wallets::<2>();
    let stack = stack(&[w1, w2], vec![vault.account()], false).await;
    let a = vault.address();
    stack.script([Ok(()), Err("blockhash not found")]);

    let (status, body) = post(stack.app(), sumsub_request(green(DID, a))).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY, "{body}");
    assert_eq!(body["code"], "bad_gateway");
    assert_eq!(body["message"], "whitelist submit failed");
    let (_, revoked_at) = stack.access(&a).await.expect("access recorded");
    assert_eq!(revoked_at, None);
    assert_eq!(stack.grants(&a).await, vec![(w1.to_string(), true)]);
    let audit = stack.audit(DID).await;
    assert_eq!(rows(&audit, "vault_access_granted").len(), 1);
    assert_eq!(rows(&audit, "vault_wallet_granted").len(), 1);

    stack.whitelist(&vault, w1);
    stack.script([Ok(())]);

    let (status, body) = post(stack.app(), sumsub_request(green(DID, a))).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body, counts(1, 1, 0, 0));
    assert_eq!(
        stack.grants(&a).await,
        vec![(w1.to_string(), true), (w2.to_string(), true)]
    );
    let audit = stack.audit(DID).await;
    let granted = rows(&audit, "vault_access_granted");
    assert_eq!(granted.len(), 2);
    assert_eq!(granted[1].4 .0["already_active"], json!(true));
    let wallet_grants = rows(&audit, "vault_wallet_granted");
    assert_eq!(
        wallet_grants
            .iter()
            .map(|row| wallet_of(row))
            .collect::<Vec<_>>(),
        vec![w1.to_string(), w2.to_string()]
    );
    assert_eq!(stack.send_calls(), 3);
}

#[tokio::test(flavor = "multi_thread")]
async fn lock_serialises_two_events_for_one_did() {
    let vault = Vault::new();
    let [w1] = wallets::<1>();
    let stack = stack(&[w1], vec![vault.account()], true).await;
    let a = vault.address();
    let gate = stack.gate.clone().expect("gated gateway");
    stack.script([Ok(())]);

    let held = stack.state.lock_did(DID).await;
    assert!(
        tokio::time::timeout(Duration::from_millis(50), stack.state.lock_did(DID))
            .await
            .is_err(),
        "a second lock on the same DID waits"
    );
    tokio::time::timeout(
        Duration::from_secs(1),
        stack.state.lock_did("did:privy:other"),
    )
    .await
    .expect("another DID is not held");
    drop(held);

    let first = tokio::spawn(post(stack.app(), sumsub_request(green(DID, a))));
    let deadline = tokio::time::Instant::now() + Duration::from_secs(5);
    while stack.screening_hits() < 1 {
        assert!(
            tokio::time::Instant::now() < deadline,
            "the approval never reached screening"
        );
        tokio::time::sleep(Duration::from_millis(10)).await;
    }
    let second = tokio::spawn(post(stack.app(), privy_request(linked_account_event(DID))));
    tokio::time::sleep(Duration::from_millis(300)).await;
    assert_eq!(
        stack.screening_hits(),
        1,
        "the wallet event waits for the DID lock"
    );
    let (_, revoked_at) = stack
        .access(&a)
        .await
        .expect("the grant precedes the chain work");
    assert_eq!(revoked_at, None);

    gate.add_permits(1);
    let (status, body) = first.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body, counts(1, 0, 0, 0));
    assert_eq!(stack.send_calls(), 1);

    stack.whitelist(&vault, w1);
    gate.add_permits(1);
    let (status, body) = second.await.unwrap();
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body, counts(0, 1, 0, 0));
    assert_eq!(stack.screening_hits(), 2);
    assert_eq!(stack.send_calls(), 1);
    assert_eq!(stack.grants(&a).await, vec![(w1.to_string(), true)]);
    assert_eq!(
        rows(&stack.audit(DID).await, "vault_wallet_granted").len(),
        1
    );
}

/// Seeds one active vault with one recorded wallet, as a revocation finds it.
async fn seed_one_wallet(stack: &Stack, a: Pubkey, w: Pubkey) {
    let records = stack.records();
    records
        .grant_vault_access(AuditActor::CuratorBackend, &did(), &key(&a), json!({}))
        .await
        .unwrap();
    records
        .record_wallet_grant(
            AuditActor::CuratorBackend,
            &did(),
            &key(&a),
            &key(&w),
            json!({}),
        )
        .await
        .unwrap();
}

#[tokio::test(flavor = "multi_thread")]
async fn a_removal_that_fails_still_revokes_access_and_reports_it() {
    let vault = Vault::new();
    let [w] = wallets::<1>();
    let stack = stack(
        &[w],
        vec![vault.account(), vault.entry(w), vault.authority()],
        false,
    )
    .await;
    let a = vault.address();
    seed_one_wallet(&stack, a, w).await;

    let result = revoke_whitelist(&stack.state, stack.privy(), &did(), a, "RED").await;
    assert!(
        result.is_err(),
        "an incomplete revocation has to make the provider retry"
    );
    let (_, revoked_at) = stack.access(&a).await.expect("access recorded");
    assert!(revoked_at.is_some());
    assert_eq!(stack.grants(&a).await, vec![(w.to_string(), true)]);
    let audit = stack.audit(DID).await;
    assert_eq!(rows(&audit, "vault_access_revoked").len(), 1);
    assert_eq!(rows(&audit, "vault_wallet_revoked").len(), 0);

    stack.script([Ok(())]);
    let response = revoke_whitelist(&stack.state, stack.privy(), &did(), a, "RED")
        .await
        .expect("the retry closes the entry");
    assert_eq!(response.0.revoked, 1);
    assert_eq!(stack.grants(&a).await, vec![(w.to_string(), false)]);
    let audit = stack.audit(DID).await;
    let revoked = rows(&audit, "vault_access_revoked");
    assert_eq!(revoked.len(), 2);
    assert_eq!(revoked[1].4 .0["was_active"], json!(false));
    let wallet_revoked = rows(&audit, "vault_wallet_revoked");
    assert_eq!(wallet_revoked.len(), 1);
    assert_eq!(wallet_revoked[0].4 .0["on_chain"], "removed");
}

#[tokio::test(flavor = "multi_thread")]
async fn a_revocation_with_nothing_left_to_close_acks() {
    let vault = Vault::new();
    let [w] = wallets::<1>();
    let stack = stack(&[w], vec![vault.account()], false).await;
    let a = vault.address();
    seed_one_wallet(&stack, a, w).await;

    let response = revoke_whitelist(&stack.state, stack.privy(), &did(), a, "RED")
        .await
        .expect("nothing to close is not a failure");
    assert_eq!(response.0.already_revoked, 1);
    assert_eq!(response.0.revoked, 0);
    let (_, revoked_at) = stack.access(&a).await.expect("access recorded");
    assert!(revoked_at.is_some());
    assert_eq!(stack.grants(&a).await, vec![(w.to_string(), false)]);
    let audit = stack.audit(DID).await;
    let wallet_revoked = rows(&audit, "vault_wallet_revoked");
    assert_eq!(wallet_revoked.len(), 1);
    assert_eq!(wallet_revoked[0].4 .0["on_chain"], "already_absent");
    assert_eq!(stack.send_calls(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn records_failure_is_a_503_that_the_provider_retries() {
    let [w] = wallets::<1>();
    let (privy_url, _) = spawn_mock_privy(&[w]).await;
    let mut settings = CuratorBackendSettings::for_tests();
    settings.webhooks.privy_api = Some(PrivyApiConfig {
        app_id: "test-privy-app-id".to_string(),
        app_secret: "test-privy-app-secret".to_string().into(),
        base_url: privy_url,
    });
    let a = settings.contract.vault_address;
    let records = InvestorRecords::connect_lazy(&settings.database);
    let app = router_with_state(AppState::new(settings, records));

    let (status, body) = post(app, sumsub_request(green(DID, a))).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{body}");
    assert_eq!(body["code"], "service_unavailable");
    assert_eq!(body["message"], "investor records unavailable");
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unlinked_wallet_loses_its_entry_before_any_review() {
    let vault = Vault::new();
    let [w1, w2] = wallets::<2>();
    let stack = stack(
        &[w2],
        vec![
            vault.account(),
            vault.entry(w1),
            vault.entry(w2),
            vault.authority(),
        ],
        false,
    )
    .await;
    let a = vault.address();
    seed_one_wallet(&stack, a, w1).await;
    stack
        .records()
        .record_wallet_grant(
            AuditActor::CuratorBackend,
            &did(),
            &key(&a),
            &key(&w2),
            json!({}),
        )
        .await
        .unwrap();
    stack.script([Ok(())]);

    let (status, body) = post(stack.app(), privy_request(unlinked_account_event(DID, w1))).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body, counts(0, 0, 1, 0));
    let (_, revoked_at) = stack.access(&a).await.expect("access recorded");
    assert!(revoked_at.is_none(), "the investor keeps their access");
    assert_eq!(
        stack.grants(&a).await,
        vec![(w1.to_string(), false), (w2.to_string(), true)]
    );
    let audit = stack.audit(DID).await;
    let wallet_revoked = rows(&audit, "vault_wallet_revoked");
    assert_eq!(wallet_revoked.len(), 1);
    assert_eq!(wallet_of(wallet_revoked[0]), w1.to_string());
    assert_eq!(
        wallet_revoked[0].4 .0,
        json!({
            "reason": "privy_event",
            "event_type": "user.unlinked_account",
            "on_chain": "removed",
        })
    );
    assert_eq!(stack.send_calls(), 1);
    assert_eq!(stack.screening_hits(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_late_unlink_event_leaves_a_wallet_linked_again_alone() {
    let vault = Vault::new();
    let [w] = wallets::<1>();
    let stack = stack(
        &[w],
        vec![vault.account(), vault.entry(w), vault.authority()],
        false,
    )
    .await;
    let a = vault.address();
    seed_one_wallet(&stack, a, w).await;

    let (status, body) = post(stack.app(), privy_request(unlinked_account_event(DID, w))).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body, counts(0, 0, 0, 0));
    assert_eq!(stack.grants(&a).await, vec![(w.to_string(), true)]);
    assert_eq!(stack.send_calls(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unlink_for_a_user_with_no_active_vault_is_acked_without_asking_privy() {
    let vault = Vault::new();
    let [w] = wallets::<1>();
    let stack = stack(&[], vec![vault.account(), vault.entry(w)], false).await;

    let (status, body) = post(stack.app(), privy_request(unlinked_account_event(DID, w))).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body, counts(0, 0, 0, 0));
    assert_eq!(stack.privy_hits.load(Ordering::SeqCst), 0);
    assert_eq!(stack.send_calls(), 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn an_unlinked_wallet_whose_removal_fails_makes_privy_retry() {
    let vault = Vault::new();
    let [w] = wallets::<1>();
    let stack = stack(
        &[],
        vec![vault.account(), vault.entry(w), vault.authority()],
        false,
    )
    .await;
    let a = vault.address();
    seed_one_wallet(&stack, a, w).await;

    let (status, body) = post(stack.app(), privy_request(unlinked_account_event(DID, w))).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY, "{body}");
    assert_eq!(stack.grants(&a).await, vec![(w.to_string(), true)]);
    assert_eq!(
        rows(&stack.audit(DID).await, "vault_wallet_revoked").len(),
        0
    );

    stack.script([Ok(())]);
    let (status, body) = post(stack.app(), privy_request(unlinked_account_event(DID, w))).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body, counts(0, 0, 1, 0));
    assert_eq!(stack.grants(&a).await, vec![(w.to_string(), false)]);
}

#[tokio::test(flavor = "multi_thread")]
async fn a_late_unlink_event_leaves_the_new_owners_entry_alone() {
    let vault = Vault::new();
    let [w] = wallets::<1>();
    let stack = stack(
        &[],
        vec![vault.account(), vault.entry(w), vault.authority()],
        false,
    )
    .await;
    let a = vault.address();
    seed_one_wallet(&stack, a, w).await;
    let new_owner = Did::parse("did:privy:newowner").unwrap();
    let records = stack.records();
    records
        .grant_vault_access(AuditActor::CuratorBackend, &new_owner, &key(&a), json!({}))
        .await
        .unwrap();
    records
        .record_wallet_grant(
            AuditActor::CuratorBackend,
            &new_owner,
            &key(&a),
            &key(&w),
            json!({}),
        )
        .await
        .unwrap();

    let event = unlinked_account_event(DID, w);
    let (status, body) = post(stack.app(), privy_request(event)).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body, counts(0, 0, 0, 0));
    assert_eq!(stack.send_calls(), 0, "the entry is the new owner's now");
    assert_eq!(stack.grants(&a).await, vec![(w.to_string(), false)]);
    let audit = stack.audit(DID).await;
    let wallet_revoked = rows(&audit, "vault_wallet_revoked");
    assert_eq!(wallet_revoked.len(), 1);
    assert_eq!(wallet_revoked[0].4 .0["on_chain"], "kept");
    assert_eq!(
        wallet_revoked[0].4 .0["held_by"],
        json!([new_owner.as_str()])
    );
    assert_eq!(
        records
            .active_wallet_holders(&key(&a), &key(&w))
            .await
            .unwrap(),
        vec![new_owner]
    );
}
