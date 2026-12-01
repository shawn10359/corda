//! The bearer routes against a throwaway investor records database and an in-process Privy
//! stand-in that serves the JWKS and the user's linked accounts. Needs a Docker daemon.

use std::io::Write;
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use anchor_lang::prelude::Pubkey;
use axum::body::{to_bytes, Body};
use axum::extract::{Path, State};
use axum::http::{Request, StatusCode};
use axum::routing::{get, post};
use axum::Router;
use base64::engine::general_purpose::URL_SAFE_NO_PAD;
use base64::Engine;
use bff_core::Secret;
use investor_backend::config::{Config, PrivyConfig, TurnstileConfig};
use investor_backend::error::InvestorBackendError;
use investor_backend::routes::transactions::{
    record_redemption_acceptance, record_subscription_signature, DepositSigning, EntitySigning,
    RedemptionFacts, SignatureFacts, REDEMPTION_WORDING_VERSION, SUBSCRIPTION_WORDING_VERSION,
};
use investor_backend::state::AppState;
use investor_records::testing::TestDatabase;
use investor_records::{DatabaseConfig, Did, KycSubjectType, PgSslMode, TypedName};
use jsonwebtoken::{Algorithm, EncodingKey, Header};
use ring::rand::SystemRandom;
use ring::signature::{EcdsaKeyPair, KeyPair, ECDSA_P256_SHA256_FIXED_SIGNING};
use serde_json::{json, Value};
use solana_commitment_config::CommitmentConfig;
use solana_keypair::Keypair;
use tower::ServiceExt;

const APP_ID: &str = "app-test";
const KID: &str = "test-kid";
const DID: &str = "did:privy:cm3fresh";
const PRIVY_EMAIL: &str = " Jane@Example.com ";
const WALLET: &str = "73fWzDAfUgjYGiBe6XWC3fLD8rGzgDooZhTnvUS1WMos";

fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap()
        .as_secs()
}

fn vault(n: u8) -> String {
    Pubkey::new_from_array([n; 32]).to_string()
}

/// Signs access tokens with a P-256 key the stand-in publishes under `KID`.
struct Issuer {
    pkcs8: Vec<u8>,
    jwk: Value,
}

impl Issuer {
    fn generate() -> Self {
        let rng = SystemRandom::new();
        let pkcs8 = EcdsaKeyPair::generate_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &rng)
            .unwrap()
            .as_ref()
            .to_vec();
        let pair =
            EcdsaKeyPair::from_pkcs8(&ECDSA_P256_SHA256_FIXED_SIGNING, &pkcs8, &rng).unwrap();
        let public = pair.public_key().as_ref();
        assert_eq!(public.len(), 65);
        let jwk = json!({
            "kty": "EC",
            "crv": "P-256",
            "kid": KID,
            "x": URL_SAFE_NO_PAD.encode(&public[1..33]),
            "y": URL_SAFE_NO_PAD.encode(&public[33..65]),
        });
        Self { pkcs8, jwk }
    }

    fn token_with(&self, kid: &str, claims: Value) -> String {
        let header = Header {
            alg: Algorithm::ES256,
            kid: Some(kid.into()),
            ..Header::default()
        };
        jsonwebtoken::encode(&header, &claims, &EncodingKey::from_ec_der(&self.pkcs8)).unwrap()
    }

    fn token(&self, did: &str) -> String {
        let now = now();
        self.token_with(
            KID,
            json!({"sub": did, "iss": "privy.io", "aud": APP_ID, "iat": now, "exp": now + 600}),
        )
    }
}

async fn jwks(State(issuer): State<Arc<Issuer>>) -> axum::Json<Value> {
    axum::Json(json!({"keys": [issuer.jwk]}))
}

async fn user(Path(_did): Path<String>) -> axum::Json<Value> {
    axum::Json(json!({
        "linked_accounts": [
            {"type": "wallet", "chain_type": "solana", "address": WALLET},
            {"type": "email", "address": PRIVY_EMAIL},
        ]
    }))
}

async fn serve_privy() -> (Arc<Issuer>, PrivyConfig) {
    let issuer = Arc::new(Issuer::generate());
    let router = Router::new()
        .route("/api/v1/apps/{app_id}/jwks.json", get(jwks))
        .route("/api/v1/users/{did}", get(user))
        .with_state(issuer.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    let privy = PrivyConfig {
        app_id: APP_ID.into(),
        app_secret: Secret::new("s3cret"),
        base_url: format!("http://{address}"),
    };
    (issuer, privy)
}

fn keypair_file() -> tempfile::NamedTempFile {
    let mut file = tempfile::NamedTempFile::new().unwrap();
    let bytes = Keypair::new().to_bytes();
    file.write_all(serde_json::to_string(&bytes[..]).unwrap().as_bytes())
        .unwrap();
    file
}

struct App {
    router: Router,
    _keypairs: [tempfile::NamedTempFile; 2],
}

fn config(
    records: DatabaseConfig,
    privy: Option<PrivyConfig>,
) -> (Config, [tempfile::NamedTempFile; 2]) {
    let keypairs = [keypair_file(), keypair_file()];
    let config = Config {
        http_port: 0,
        solana_rpc_url: Secret::new("http://127.0.0.1:1"),
        commitment: CommitmentConfig::confirmed(),
        vault_program_id: Pubkey::new_unique(),
        vault_id: 1,
        oracle_wrapper_program_id: Pubkey::new_unique(),
        gateway_url: "http://127.0.0.1:1".into(),
        payer_keypair_path: keypairs[0].path().to_string_lossy().into_owned(),
        nonce_authority_keypair_path: keypairs[1].path().to_string_lossy().into_owned(),
        cors_allowed_origins: vec![],
        fuul: None,
        privy,
        turnstile: None,
        records,
    };
    (config, keypairs)
}

async fn app(database: &TestDatabase, privy: Option<PrivyConfig>) -> App {
    let (config, keypairs) = config(
        database.config("records_investor", TestDatabase::PASSWORD),
        privy,
    );
    let state = AppState::from_config(config).await.unwrap();
    App {
        router: investor_backend::app_with_state(Arc::new(state)),
        _keypairs: keypairs,
    }
}

/// A started database, stand-in and app, with a valid token for `DID`.
struct Stack {
    database: TestDatabase,
    issuer: Arc<Issuer>,
    app: App,
}

impl Stack {
    async fn start() -> Self {
        let database = TestDatabase::start().await;
        let (issuer, privy) = serve_privy().await;
        let app = app(&database, Some(privy)).await;
        Self {
            database,
            issuer,
            app,
        }
    }

    fn token(&self) -> String {
        self.issuer.token(DID)
    }

    async fn get_me(&self, token: Option<&str>) -> (StatusCode, Value) {
        let mut request = Request::get("/v1/auth/me");
        if let Some(token) = token {
            request = request.header("authorization", format!("Bearer {token}"));
        }
        call(&self.app, request.body(Body::empty()).unwrap()).await
    }

    async fn post(&self, path: &str, body: Value) -> (StatusCode, Value) {
        let request = Request::post(path)
            .header("authorization", format!("Bearer {}", self.token()))
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap();
        call(&self.app, request).await
    }

    async fn build(&self, kind: &str, body: Value) -> (StatusCode, Value) {
        let request = Request::post(format!("/v1/transactions/{kind}/build"))
            .header("authorization", format!("Bearer {}", self.token()))
            .header("content-type", "application/json")
            .header("idempotency-key", "build-1")
            .body(Body::from(body.to_string()))
            .unwrap();
        call(&self.app, request).await
    }

    async fn count(&self, query: &'static str) -> i64 {
        sqlx::query_scalar(query)
            .fetch_one(&self.database.sql(TestDatabase::ADMIN))
            .await
            .unwrap()
    }
}

async fn call(app: &App, request: Request<Body>) -> (StatusCode, Value) {
    let response = app.router.clone().oneshot(request).await.unwrap();
    let status = response.status();
    let bytes = to_bytes(response.into_body(), usize::MAX).await.unwrap();
    let body = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    (status, body)
}

fn deposit_body(typed_name: Option<&str>) -> Value {
    let mut body = json!({
        "investor": WALLET,
        "amountAtomic": "1000000",
        "documentAcknowledgements": [
            {"document": "offering-memorandum"},
            {"document": "pricing-supplement"},
            {"document": "subscription-agreement"},
            {"document": "tokenized-loan-note"},
        ],
    });
    if let Some(typed_name) = typed_name {
        body["typedName"] = json!(typed_name);
    }
    body
}

/// A business's deposit: the typed name plus the entity block.
fn business_body(typed_name: Option<&str>) -> Value {
    let mut body = deposit_body(typed_name);
    body["investorName"] = json!("Acme Ltd");
    body["signatoryTitle"] = json!("Director");
    body["authorityConfirmed"] = json!(true);
    body
}

fn redemption_body(wording_version: Option<&str>) -> Value {
    let mut body = json!({
        "investor": WALLET,
        "amountAtomic": "1000000",
    });
    if let Some(wording_version) = wording_version {
        body["redemptionWordingVersion"] = json!(wording_version);
    }
    body
}

fn assert_rfc3339(value: &Value) {
    let text = value.as_str().expect("acceptedAt is a string");
    assert!(text.ends_with('Z'), "{text}");
    assert!(text.len() >= "2026-11-10T12:00:00Z".len(), "{text}");
    assert_eq!(&text[4..5], "-");
    assert_eq!(&text[10..11], "T");
}

#[tokio::test(flavor = "multi_thread")]
async fn me_is_empty_for_an_unknown_did() {
    let stack = Stack::start().await;

    let (status, body) = stack.get_me(Some(&stack.token())).await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(
        body,
        json!({"did": DID, "terms": null, "kycSubjectType": null, "whitelistedVaults": []})
    );
    assert_eq!(stack.count("SELECT count(*) FROM investor").await, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn accept_agreement_records_terms_and_me_reads_them_back() {
    let stack = Stack::start().await;

    let (status, body) = stack
        .post("/v1/auth/accept-agreement", json!({"agreement": "terms"}))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body["ok"], true);
    assert_eq!(body["terms"]["version"], "2.0");
    assert_rfc3339(&body["terms"]["acceptedAt"]);
    assert!(body.get("metadata").is_none());

    let (status, me) = stack.get_me(Some(&stack.token())).await;
    assert_eq!(status, StatusCode::OK, "{me}");
    assert_eq!(me["terms"]["version"], "2.0");
    assert_rfc3339(&me["terms"]["acceptedAt"]);

    let sources: Vec<String> =
        sqlx::query_scalar("SELECT source::text FROM terms_acceptance WHERE did = $1")
            .bind(DID)
            .fetch_all(&stack.database.sql(TestDatabase::ADMIN))
            .await
            .unwrap();
    assert_eq!(sources, ["app"]);

    let (status, _) = stack
        .post("/v1/auth/accept-agreement", json!({"agreement": "terms"}))
        .await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(
        stack.count("SELECT count(*) FROM terms_acceptance").await,
        2
    );
    let (_, me) = stack.get_me(Some(&stack.token())).await;
    assert_eq!(me["terms"]["version"], "2.0");
}

#[tokio::test(flavor = "multi_thread")]
async fn accept_agreement_rejects_anything_but_terms() {
    let stack = Stack::start().await;

    let (status, body) = stack
        .post("/v1/auth/accept-agreement", json!({"agreement": "sla"}))
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert_eq!(body["error"], "bad_request");
    assert_eq!(
        stack.count("SELECT count(*) FROM terms_acceptance").await,
        0
    );
    assert_eq!(stack.count("SELECT count(*) FROM investor").await, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn subject_type_round_trips_through_me() {
    let stack = Stack::start().await;

    let (status, body) = stack
        .post("/v1/kyc/subject-type", json!({"subjectType": "individual"}))
        .await;
    assert_eq!(status, StatusCode::OK, "{body}");
    assert_eq!(body, json!({"ok": true, "kycSubjectType": "individual"}));
    let (_, me) = stack.get_me(Some(&stack.token())).await;
    assert_eq!(me["kycSubjectType"], "individual");

    let (status, _) = stack
        .post("/v1/kyc/subject-type", json!({"subjectType": "company"}))
        .await;
    assert_eq!(status, StatusCode::OK);
    let (_, me) = stack.get_me(Some(&stack.token())).await;
    assert_eq!(me["kycSubjectType"], "company");

    let (status, body) = stack
        .post("/v1/kyc/subject-type", json!({"subjectType": "business"}))
        .await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "{body}");
    assert_eq!(body["error"], "bad_request");
    let (_, me) = stack.get_me(Some(&stack.token())).await;
    assert_eq!(me["kycSubjectType"], "company");
}

#[tokio::test(flavor = "multi_thread")]
async fn me_lists_only_active_vault_access() {
    let stack = Stack::start().await;
    let admin = stack.database.sql(TestDatabase::ADMIN);
    let other = "did:privy:cm3other";
    for did in [DID, other] {
        sqlx::query("INSERT INTO investor (did) VALUES ($1)")
            .bind(did)
            .execute(&admin)
            .await
            .unwrap();
    }
    sqlx::query("INSERT INTO vault_access (did, vault) VALUES ($1, $2)")
        .bind(DID)
        .bind(vault(1))
        .execute(&admin)
        .await
        .unwrap();
    sqlx::query("INSERT INTO vault_access (did, vault, revoked_at) VALUES ($1, $2, now())")
        .bind(DID)
        .bind(vault(2))
        .execute(&admin)
        .await
        .unwrap();
    sqlx::query("INSERT INTO vault_access (did, vault) VALUES ($1, $2)")
        .bind(other)
        .bind(vault(3))
        .execute(&admin)
        .await
        .unwrap();

    let (status, me) = stack.get_me(Some(&stack.token())).await;
    assert_eq!(status, StatusCode::OK, "{me}");
    assert_eq!(me["whitelistedVaults"], json!([vault(1)]));
}

#[tokio::test(flavor = "multi_thread")]
async fn bearer_is_required_and_verified() {
    let stack = Stack::start().await;
    let now = now();
    let claims = |sub: &str, aud: &str, iat: u64, exp: u64| json!({"sub": sub, "iss": "privy.io", "aud": aud, "iat": iat, "exp": exp});

    let (status, body) = stack.get_me(None).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{body}");
    assert_eq!(body["error"], "unauthorized");

    let bad = [
        stack
            .issuer
            .token_with("other", claims(DID, APP_ID, now, now + 600)),
        stack
            .issuer
            .token_with(KID, claims(DID, "other-app", now, now + 600)),
        stack
            .issuer
            .token_with(KID, claims("0xabc", APP_ID, now, now + 600)),
        stack
            .issuer
            .token_with(KID, claims(DID, APP_ID, now - 720, now - 120)),
    ];
    for token in &bad {
        let (status, body) = stack.get_me(Some(token)).await;
        assert_eq!(status, StatusCode::UNAUTHORIZED, "{body}");
        assert_eq!(body["error"], "unauthorized");
    }

    let (status, _) = stack.get_me(Some(&stack.token())).await;
    assert_eq!(status, StatusCode::OK);
}

#[tokio::test(flavor = "multi_thread")]
async fn me_without_privy_is_503_privy_unconfigured() {
    let database = TestDatabase::start().await;
    let app = app(&database, None).await;

    let (status, body) = call(
        &app,
        Request::get("/v1/auth/me")
            .header("authorization", "Bearer whatever")
            .body(Body::empty())
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{body}");
    assert_eq!(body["error"], "privy_unconfigured");

    let (status, body) = call(
        &app,
        Request::post("/v1/auth/accept-agreement")
            .header("authorization", "Bearer whatever")
            .header("content-type", "application/json")
            .body(Body::from(json!({"agreement": "terms"}).to_string()))
            .unwrap(),
    )
    .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{body}");
    assert_eq!(body["error"], "agreements_unconfigured");
}

#[tokio::test(flavor = "multi_thread")]
async fn deposit_build_without_privy_skips_the_signature() {
    let database = TestDatabase::start().await;
    let app = app(&database, None).await;
    let build = |kind: &str, body: Value| {
        Request::post(format!("/v1/transactions/{kind}/build"))
            .header("idempotency-key", "build-1")
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .unwrap()
    };

    let (status, body) = call(&app, build("deposit", deposit_body(None))).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY, "{body}");
    assert_eq!(body["error"], "rpc");

    let (status, body) = call(&app, build("deposit", deposit_body(Some("   ")))).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY, "{body}");
    assert_eq!(body["error"], "rpc");

    let mut unacknowledged = deposit_body(None);
    unacknowledged["documentAcknowledgements"] = json!([]);
    let (status, body) = call(&app, build("deposit", unacknowledged)).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert_eq!(body["error"], "bad_request");

    let (status, body) = call(&app, build("redemption", redemption_body(None))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert_eq!(body["error"], "bad_request");

    let current = redemption_body(Some(REDEMPTION_WORDING_VERSION));
    let (status, body) = call(&app, build("redemption", current)).await;
    assert_eq!(status, StatusCode::BAD_GATEWAY, "{body}");
    assert_eq!(body["error"], "rpc");

    let admin = database.sql(TestDatabase::ADMIN);
    for table in [
        "SELECT count(*) FROM subscription_signature",
        "SELECT count(*) FROM deposit_acknowledgement",
        "SELECT count(*) FROM redemption_acceptance",
        "SELECT count(*) FROM investor",
    ] {
        let count: i64 = sqlx::query_scalar(table).fetch_one(&admin).await.unwrap();
        assert_eq!(count, 0, "{table}");
    }
}

#[tokio::test(flavor = "multi_thread")]
async fn deposit_build_requires_a_typed_name() {
    let stack = Stack::start().await;
    let (status, _) = stack
        .post("/v1/kyc/subject-type", json!({"subjectType": "individual"}))
        .await;
    assert_eq!(status, StatusCode::OK);

    let long = "a".repeat(257);
    for typed_name in [None, Some(""), Some("   "), Some(long.as_str())] {
        let (status, body) = stack.build("deposit", deposit_body(typed_name)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{typed_name:?}: {body}");
        assert_eq!(body["error"], "bad_request");
        assert_eq!(body["message"], "typedName must be 1 to 256 characters");
    }
    assert_eq!(
        stack
            .count("SELECT count(*) FROM subscription_signature")
            .await,
        0
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn deposit_build_without_a_subject_type_defaults_to_individual() {
    let stack = Stack::start().await;

    let (status, body) = stack
        .build("deposit", deposit_body(Some("Jane Q Public")))
        .await;
    assert_eq!(status, StatusCode::BAD_GATEWAY, "{body}");
    assert_eq!(body["error"], "rpc");
    assert_eq!(stack.count("SELECT count(*) FROM investor").await, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn deposit_build_for_an_individual_refuses_the_entity_block() {
    let stack = Stack::start().await;
    let (status, _) = stack
        .post("/v1/kyc/subject-type", json!({"subjectType": "individual"}))
        .await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = stack
        .build("deposit", business_body(Some("Jane Q Public")))
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert_eq!(
        body["message"],
        "the entity signature block is for a business investor"
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn deposit_build_for_a_business_needs_the_whole_entity_block() {
    let stack = Stack::start().await;
    let (status, _) = stack
        .post("/v1/kyc/subject-type", json!({"subjectType": "company"}))
        .await;
    assert_eq!(status, StatusCode::OK);

    let (status, body) = stack
        .build("deposit", deposit_body(Some("Jane Q Public")))
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert_eq!(body["message"], "investorName must be 1 to 256 characters");

    let mut unconfirmed = business_body(Some("Jane Q Public"));
    unconfirmed["authorityConfirmed"] = json!(false);
    let (status, body) = stack.build("deposit", unconfirmed).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{body}");
    assert_eq!(
        body["message"],
        "a business deposit requires the signer to confirm their authority"
    );

    let (status, body) = stack
        .build("deposit", business_body(Some("Jane Q Public")))
        .await;
    assert_eq!(status, StatusCode::BAD_GATEWAY, "{body}");
    assert_eq!(body["error"], "rpc");
    assert_eq!(
        stack
            .count("SELECT count(*) FROM subscription_signature")
            .await,
        0
    );
    assert_eq!(
        stack
            .count("SELECT count(*) FROM deposit_acknowledgement")
            .await,
        0
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn signature_write_uses_the_current_wording_and_set() {
    let database = TestDatabase::start().await;
    let records = database.records("records_investor");
    let vault_key = Pubkey::new_from_array([1; 32]);
    let wallet_key = Pubkey::new_from_array([2; 32]);
    let proposal_key = Pubkey::new_from_array([3; 32]);
    let submit_by_unix = now() as i64 + 3_600;
    let facts = || SignatureFacts {
        vault: &vault_key,
        wallet: &wallet_key,
        proposal_id: u64::MAX,
        proposal: &proposal_key,
        amount_atomic: 1_000_000,
        submit_by_unix,
    };

    let signing = DepositSigning {
        did: Did::parse(DID).unwrap(),
        typed_name: TypedName::parse("  Jane Public").unwrap(),
        subject_type: KycSubjectType::Company,
        entity: Some(EntitySigning {
            investor_name: TypedName::parse("Acme Ltd").unwrap(),
            signatory_title: TypedName::parse("Director").unwrap(),
        }),
    };
    record_subscription_signature(&records, &signing, facts())
        .await
        .unwrap();

    let admin = database.sql(TestDatabase::ADMIN);
    type Row = (
        String,
        String,
        String,
        String,
        String,
        String,
        String,
        String,
        String,
        Option<String>,
        Option<String>,
        bool,
    );
    let rows: Vec<Row> = sqlx::query_as(
        "SELECT typed_name, subject_type::text, wording_version, document_set_id, documents::text, \
                vault, wallet, proposal_pda, proposal_id::text, investor_name, signatory_title, \
                authority_confirmed \
         FROM subscription_signature",
    )
    .fetch_all(&admin)
    .await
    .unwrap();
    assert_eq!(rows.len(), 1);
    let row = &rows[0];
    assert_eq!(row.0, "  Jane Public");
    assert_eq!(row.1, "company");
    assert_eq!(row.9.as_deref(), Some("Acme Ltd"));
    assert_eq!(row.10.as_deref(), Some("Director"));
    assert!(row.11);
    assert_eq!(row.2, SUBSCRIPTION_WORDING_VERSION);
    assert_eq!(row.3, "2026-10-26");
    assert_eq!(
        serde_json::from_str::<Value>(&row.4).unwrap(),
        json!({
            "offering-memorandum": "2026-09-10",
            "pricing-supplement": "2026-09-10",
            "subscription-agreement": "2026-10-26",
            "tokenized-loan-note": "2026-10-26",
        })
    );
    assert_eq!(row.5, vault_key.to_string());
    assert_eq!(row.6, wallet_key.to_string());
    assert_eq!(row.7, proposal_key.to_string());
    assert_eq!(row.8, "18446744073709551615");

    let retry = DepositSigning {
        did: Did::parse(DID).unwrap(),
        typed_name: TypedName::parse("Someone Else").unwrap(),
        subject_type: KycSubjectType::Company,
        entity: Some(EntitySigning {
            investor_name: TypedName::parse("Acme Ltd").unwrap(),
            signatory_title: TypedName::parse("CEO").unwrap(),
        }),
    };
    record_subscription_signature(&records, &retry, facts())
        .await
        .unwrap();
    let names: Vec<(String, Option<String>)> =
        sqlx::query_as("SELECT typed_name, signatory_title FROM subscription_signature")
            .fetch_all(&admin)
            .await
            .unwrap();
    assert_eq!(names, [("Someone Else".to_owned(), Some("CEO".to_owned()))]);
}

#[tokio::test(flavor = "multi_thread")]
async fn redemption_build_requires_the_current_wording() {
    let stack = Stack::start().await;
    for version in [None, Some(""), Some("2026-01-01")] {
        let (status, body) = stack.build("redemption", redemption_body(version)).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{version:?}: {body}");
        assert_eq!(body["error"], "bad_request");
        assert_eq!(
            body["message"],
            "redemption requires accepting the current redemption terms"
        );
    }
    assert_eq!(
        stack
            .count("SELECT count(*) FROM redemption_acceptance")
            .await,
        0
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn redemption_build_with_the_wording_records_nothing_until_it_builds() {
    let stack = Stack::start().await;
    let (status, body) = stack
        .build(
            "redemption",
            redemption_body(Some(REDEMPTION_WORDING_VERSION)),
        )
        .await;
    // Past the gate and the wallet check, then the chain is unreachable: nothing is recorded.
    assert_eq!(status, StatusCode::BAD_GATEWAY, "{body}");
    assert_eq!(body["error"], "rpc");
    assert_eq!(
        stack
            .count("SELECT count(*) FROM redemption_acceptance")
            .await,
        0
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn acceptance_write_uses_the_current_wording() {
    let database = TestDatabase::start().await;
    let records = database.records("records_investor");
    let vault_key = Pubkey::new_from_array([1; 32]);
    let wallet_key = Pubkey::new_from_array([2; 32]);
    let proposal_key = Pubkey::new_from_array([3; 32]);
    let did = Did::parse(DID).unwrap();
    let facts = || RedemptionFacts {
        vault: &vault_key,
        wallet: &wallet_key,
        proposal_id: u64::MAX,
        proposal: &proposal_key,
        vtoken_amount_atomic: 2_500_000,
    };

    record_redemption_acceptance(&records, &did, facts())
        .await
        .unwrap();
    // A retried build records nothing new.
    record_redemption_acceptance(&records, &did, facts())
        .await
        .unwrap();

    let admin = database.sql(TestDatabase::ADMIN);
    let rows: Vec<(String, String, String, String, String, String, String)> = sqlx::query_as(
        "SELECT did, vault, wallet, proposal_pda, proposal_id::text, amount_atomic::text, \
                wording_version \
         FROM redemption_acceptance",
    )
    .fetch_all(&admin)
    .await
    .unwrap();
    assert_eq!(
        rows,
        [(
            DID.to_owned(),
            vault_key.to_string(),
            wallet_key.to_string(),
            proposal_key.to_string(),
            "18446744073709551615".to_owned(),
            "2500000".to_owned(),
            REDEMPTION_WORDING_VERSION.to_owned(),
        )]
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn startup_fails_without_a_reachable_database() {
    let records = DatabaseConfig {
        host: "127.0.0.1".into(),
        port: 1,
        name: TestDatabase::DATABASE.into(),
        user: "records_investor".into(),
        password: Secret::new(TestDatabase::PASSWORD),
        ssl_mode: PgSslMode::Disable,
    };
    let (config, _keypairs) = config(records, None);

    let result = tokio::time::timeout(Duration::from_secs(10), AppState::from_config(config))
        .await
        .expect("startup gives up within 10 s");
    match result {
        Err(InvestorBackendError::Records(_)) => {}
        Err(other) => panic!("expected Records, got {other:?}"),
        Ok(_) => panic!("expected startup to fail"),
    }
}

/// The Turnstile `siteverify` stand-in: answers with `reply` and keeps every request it was sent.
struct Siteverify {
    reply: Mutex<(StatusCode, Value)>,
    requests: Mutex<Vec<Value>>,
}

const TURNSTILE_SECRET: &str = "ts-secret";
const ALLOWED_HOSTNAME: &str = "app.corda.xyz";
const CONSENT: &str = "notify-v1-2026-10";

fn passed() -> (StatusCode, Value) {
    (
        StatusCode::OK,
        json!({"success": true, "hostname": ALLOWED_HOSTNAME, "error-codes": []}),
    )
}

async fn siteverify(
    State(stand_in): State<Arc<Siteverify>>,
    axum::Json(body): axum::Json<Value>,
) -> (StatusCode, axum::Json<Value>) {
    stand_in.requests.lock().unwrap().push(body);
    let (status, reply) = stand_in.reply.lock().unwrap().clone();
    (status, axum::Json(reply))
}

async fn serve_siteverify() -> (Arc<Siteverify>, String) {
    let stand_in = Arc::new(Siteverify {
        reply: Mutex::new(passed()),
        requests: Mutex::new(Vec::new()),
    });
    let router = Router::new()
        .route("/siteverify", post(siteverify))
        .with_state(stand_in.clone());
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    (stand_in, format!("http://{address}/siteverify"))
}

async fn notify_app(database: &TestDatabase, verify_url: Option<String>) -> App {
    let (mut config, keypairs) = config(
        database.config("records_investor", TestDatabase::PASSWORD),
        None,
    );
    config.turnstile = verify_url.map(|verify_url| TurnstileConfig {
        secret_key: Secret::new(TURNSTILE_SECRET),
        allowed_hostnames: vec![ALLOWED_HOSTNAME.into()],
        verify_url,
    });
    let state = AppState::from_config(config).await.unwrap();
    App {
        router: investor_backend::app_with_state(Arc::new(state)),
        _keypairs: keypairs,
    }
}

/// A started database, siteverify stand-in and app with Turnstile on.
struct NotifyStack {
    database: TestDatabase,
    siteverify: Arc<Siteverify>,
    app: App,
}

impl NotifyStack {
    async fn start() -> Self {
        let database = TestDatabase::start().await;
        let (siteverify, verify_url) = serve_siteverify().await;
        let app = notify_app(&database, Some(verify_url)).await;
        Self {
            database,
            siteverify,
            app,
        }
    }

    fn reply_with(&self, status: StatusCode, body: Value) {
        *self.siteverify.reply.lock().unwrap() = (status, body);
    }

    fn verifications(&self) -> Vec<Value> {
        self.siteverify.requests.lock().unwrap().clone()
    }

    async fn signup(&self, body: Value) -> (StatusCode, Value) {
        call(&self.app, notify_request(body)).await
    }

    async fn signups(&self) -> i64 {
        sqlx::query_scalar("SELECT count(*) FROM notify_signup")
            .fetch_one(&self.database.sql(TestDatabase::ADMIN))
            .await
            .unwrap()
    }
}

fn notify_request(body: Value) -> Request<Body> {
    Request::post("/v1/notify")
        .header("content-type", "application/json")
        .header("cf-connecting-ip", "203.0.113.7")
        .body(Body::from(body.to_string()))
        .unwrap()
}

fn signup_body(email: &str, vault_id: &str, token: &str, consent: &str) -> Value {
    json!({"email": email, "vaultId": vault_id, "captchaToken": token, "consentVersion": consent})
}

#[tokio::test(flavor = "multi_thread")]
async fn notify_records_a_checked_signup_and_a_repeat_looks_the_same() {
    let stack = NotifyStack::start().await;
    let body = signup_body(" Jane@Example.com ", "tbills", "token-1", CONSENT);

    let (status, response) = stack.signup(body.clone()).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{response}");
    assert_eq!(response, json!({"ok": true}));
    assert_eq!(stack.signups().await, 1);
    assert_eq!(
        stack.verifications(),
        [json!({"secret": TURNSTILE_SECRET, "response": "token-1", "remoteip": "203.0.113.7"})]
    );

    let (status, repeat) = stack.signup(body).await;
    assert_eq!((status, repeat), (StatusCode::ACCEPTED, response));
    assert_eq!(stack.signups().await, 1);

    let stored: String = sqlx::query_scalar("SELECT email FROM notify_signup")
        .fetch_one(&stack.database.sql(TestDatabase::ADMIN))
        .await
        .unwrap();
    assert_eq!(stored, "jane@example.com");
}

#[tokio::test(flavor = "multi_thread")]
async fn notify_refuses_a_bad_request_without_checking_the_token() {
    let stack = NotifyStack::start().await;
    for (body, code) in [
        (
            signup_body("jane@example.com", "gold", "token", CONSENT),
            "invalid_vault",
        ),
        (
            signup_body("jane@example.com", "tbills", "token", "notify-v0"),
            "invalid_request",
        ),
        (
            signup_body("jane@example.com", "tbills", "", CONSENT),
            "captcha_failed",
        ),
        (
            signup_body("jane@example.com", "tbills", &"t".repeat(2049), CONSENT),
            "captcha_failed",
        ),
    ] {
        let (status, response) = stack.signup(body).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{response}");
        assert_eq!(response["error"], code, "{response}");
    }
    assert!(stack.verifications().is_empty());
    assert_eq!(stack.signups().await, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn notify_refuses_a_failed_or_foreign_token() {
    let stack = NotifyStack::start().await;
    for reply in [
        json!({"success": false, "error-codes": ["invalid-input-response"]}),
        json!({"success": false, "error-codes": ["timeout-or-duplicate"]}),
        json!({"success": true, "hostname": "elsewhere.example", "error-codes": []}),
    ] {
        stack.reply_with(StatusCode::OK, reply.clone());
        let (status, response) = stack
            .signup(signup_body("jane@example.com", "tbills", "token", CONSENT))
            .await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{reply}: {response}");
        assert_eq!(response["error"], "captcha_failed", "{reply}: {response}");
    }
    assert_eq!(stack.signups().await, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn notify_refuses_an_email_the_database_rejects_as_invalid_email() {
    let stack = NotifyStack::start().await;
    let (status, response) = stack
        .signup(signup_body("jane", "tbills", "token", CONSENT))
        .await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "{response}");
    assert_eq!(response["error"], "invalid_email", "{response}");
    assert_eq!(stack.signups().await, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn notify_fails_closed_when_the_check_cannot_run() {
    let stack = NotifyStack::start().await;
    for (status, reply) in [
        (StatusCode::INTERNAL_SERVER_ERROR, json!({})),
        (StatusCode::OK, json!("not a verdict")),
        (
            StatusCode::OK,
            json!({"success": false, "error-codes": ["invalid-input-secret"]}),
        ),
    ] {
        stack.reply_with(status, reply.clone());
        let (status, response) = stack
            .signup(signup_body("jane@example.com", "tbills", "token", CONSENT))
            .await;
        assert_eq!(status, StatusCode::BAD_GATEWAY, "{reply}: {response}");
        assert_eq!(
            response["error"], "turnstile_upstream",
            "{reply}: {response}"
        );
    }

    // Nothing listening at all.
    let unreachable = notify_app(
        &stack.database,
        Some("http://127.0.0.1:1/siteverify".into()),
    )
    .await;
    let (status, response) = call(
        &unreachable,
        notify_request(signup_body("jane@example.com", "tbills", "token", CONSENT)),
    )
    .await;
    assert_eq!(status, StatusCode::BAD_GATEWAY, "{response}");
    assert_eq!(stack.signups().await, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn notify_without_turnstile_is_503_notify_unconfigured() {
    let database = TestDatabase::start().await;
    let app = notify_app(&database, None).await;
    let (status, response) = call(
        &app,
        notify_request(signup_body("jane@example.com", "tbills", "token", CONSENT)),
    )
    .await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{response}");
    assert_eq!(response["error"], "notify_unconfigured");
}

#[tokio::test(flavor = "multi_thread")]
async fn notify_limits_signups_per_address() {
    let stack = NotifyStack::start().await;
    for n in 0..5 {
        let (status, response) = stack
            .signup(signup_body(
                &format!("jane{n}@example.com"),
                "tbills",
                "token",
                CONSENT,
            ))
            .await;
        assert_eq!(status, StatusCode::ACCEPTED, "signup {n}: {response}");
    }

    let response = stack
        .app
        .router
        .clone()
        .oneshot(notify_request(signup_body(
            "jane5@example.com",
            "tbills",
            "token",
            CONSENT,
        )))
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::TOO_MANY_REQUESTS);
    let retry_after: u64 = response.headers()["retry-after"]
        .to_str()
        .unwrap()
        .parse()
        .unwrap();
    assert!((1..=600).contains(&retry_after), "{retry_after}");
    let body: Value =
        serde_json::from_slice(&to_bytes(response.into_body(), usize::MAX).await.unwrap()).unwrap();
    assert_eq!(body["error"], "rate_limited");
    assert_eq!(
        stack.verifications().len(),
        5,
        "a limited attempt never reaches Cloudflare"
    );
    assert_eq!(stack.signups().await, 5);

    let other_address = Request::post("/v1/notify")
        .header("content-type", "application/json")
        .header("cf-connecting-ip", "198.51.100.9")
        .body(Body::from(
            signup_body("jane5@example.com", "tbills", "token", CONSENT).to_string(),
        ))
        .unwrap();
    let (status, response) = call(&stack.app, other_address).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{response}");
}

const WAITLIST_CONSENT: &str = "waitlist-v1-2026-11";

fn waitlist_body(source: &str, consent: &str) -> Value {
    json!({"source": source, "consentVersion": consent})
}

#[tokio::test(flavor = "multi_thread")]
async fn waitlist_records_the_privy_email_once_per_investor() {
    let stack = Stack::start().await;

    // An email in the body is ignored: the address always comes from Privy.
    let mut body = waitlist_body("investor-ui-welcome-modal", WAITLIST_CONSENT);
    body["email"] = json!("someone-else@example.com");
    let (status, response) = stack.post("/v1/waitlist", body).await;
    assert_eq!(status, StatusCode::ACCEPTED, "{response}");
    assert_eq!(response, json!({"ok": true}));

    // A repeat looks the same and adds no row.
    let (status, response) = stack
        .post(
            "/v1/waitlist",
            waitlist_body("investor-ui-welcome-modal", WAITLIST_CONSENT),
        )
        .await;
    assert_eq!(status, StatusCode::ACCEPTED, "{response}");

    assert_eq!(stack.count("SELECT count(*) FROM waitlist_signup").await, 1);
    let (did, email, source, consent): (String, String, String, String) =
        sqlx::query_as("SELECT did, email, source, consent_version FROM waitlist_signup")
            .fetch_one(&stack.database.sql(TestDatabase::ADMIN))
            .await
            .unwrap();
    assert_eq!(did, DID);
    assert_eq!(email, "jane@example.com");
    assert_eq!(source, "investor-ui-welcome-modal");
    assert_eq!(consent, WAITLIST_CONSENT);
    assert_eq!(stack.count("SELECT count(*) FROM investor").await, 1);
}

#[tokio::test(flavor = "multi_thread")]
async fn waitlist_refuses_an_unknown_source_or_stale_consent() {
    let stack = Stack::start().await;

    for body in [
        waitlist_body("app-other-waitlist", WAITLIST_CONSENT),
        waitlist_body("investor-ui-welcome-modal", "waitlist-v0"),
    ] {
        let (status, response) = stack.post("/v1/waitlist", body).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{response}");
        assert_eq!(response["error"], "bad_request", "{response}");
    }
    assert_eq!(stack.count("SELECT count(*) FROM waitlist_signup").await, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn waitlist_requires_a_verified_bearer() {
    let stack = Stack::start().await;

    let request = Request::post("/v1/waitlist")
        .header("content-type", "application/json")
        .body(Body::from(
            waitlist_body("investor-ui-welcome-modal", WAITLIST_CONSENT).to_string(),
        ))
        .unwrap();
    let (status, response) = call(&stack.app, request).await;
    assert_eq!(status, StatusCode::UNAUTHORIZED, "{response}");
    assert_eq!(stack.count("SELECT count(*) FROM waitlist_signup").await, 0);
}

#[tokio::test(flavor = "multi_thread")]
async fn waitlist_without_privy_is_503_privy_unconfigured() {
    let database = TestDatabase::start().await;
    let app = app(&database, None).await;

    let request = Request::post("/v1/waitlist")
        .header("content-type", "application/json")
        .body(Body::from(
            waitlist_body("investor-ui-welcome-modal", WAITLIST_CONSENT).to_string(),
        ))
        .unwrap();
    let (status, response) = call(&app, request).await;
    assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE, "{response}");
    assert_eq!(response["error"], "privy_unconfigured");
}
