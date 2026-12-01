use std::sync::{Arc, Mutex};

use axum::extract::{Query, State};
use axum::http::HeaderMap;
use axum::routing::{get, post};
use axum::{Json, Router};
use dfns_client::{
    BlockchainKind, CredentialKey, DfnsClient, Error, SignatureRequestBody, SignatureStatus,
};
use ed25519_dalek::pkcs8::{spki::der::pem::LineEnding, EncodePrivateKey};
use ed25519_dalek::SigningKey;
use serde_json::{json, Value};

#[derive(Default)]
struct Seen {
    init: Option<Value>,
    signed_challenge: Option<Value>,
    signature_request: Option<(HeaderMap, String)>,
}

type Shared = Arc<Mutex<Seen>>;

async fn serve(router: Router) -> String {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let address = listener.local_addr().unwrap();
    tokio::spawn(async move { axum::serve(listener, router).await.unwrap() });
    format!("http://{address}")
}

fn credential_key() -> CredentialKey {
    let pem = SigningKey::from_bytes(&[9; 32])
        .to_pkcs8_pem(LineEnding::LF)
        .unwrap();
    CredentialKey::from_pkcs8_pem(&pem).unwrap()
}

fn signing_router(seen: Shared) -> Router {
    Router::new()
        .route(
            "/auth/action/init",
            post(|State(seen): State<Shared>, Json(body): Json<Value>| async move {
                seen.lock().unwrap().init = Some(body);
                Json(json!({
                    "challenge": "challenge-1",
                    "challengeIdentifier": "challenge-jwt",
                    "allowCredentials": {"key": [{"type": "public-key", "id": "cr-key"}], "webauthn": []},
                }))
            }),
        )
        .route(
            "/auth/action",
            post(|State(seen): State<Shared>, Json(body): Json<Value>| async move {
                seen.lock().unwrap().signed_challenge = Some(body);
                Json(json!({"userAction": "user-action-token"}))
            }),
        )
        .route(
            "/keys/key-1/signatures",
            post(|State(seen): State<Shared>, headers: HeaderMap, body: String| async move {
                seen.lock().unwrap().signature_request = Some((headers, body));
                Json(json!({
                    "id": "sig-1",
                    "keyId": "key-1",
                    "status": "Pending",
                    "requestBody": {"kind": "Transaction", "blockchainKind": "Solana", "transaction": "0x0a0b"},
                }))
            }),
        )
        .with_state(seen)
}

#[tokio::test]
async fn generate_signature_carries_a_user_action_over_the_exact_body_sent() {
    let seen = Shared::default();
    let url = serve(signing_router(seen.clone())).await;
    let client = DfnsClient::with_api_url(&url, "the-token".to_owned(), credential_key()).unwrap();

    let request = client
        .generate_signature(
            "key-1",
            &SignatureRequestBody::Transaction {
                blockchain_kind: BlockchainKind::Solana,
                transaction: vec![0x0a, 0x0b],
            },
        )
        .await
        .unwrap();

    assert_eq!(request.id, "sig-1");
    assert_eq!(request.status, SignatureStatus::Pending);

    let seen = seen.lock().unwrap();
    let init = seen.init.as_ref().unwrap();
    let (headers, body) = seen.signature_request.as_ref().unwrap();
    assert_eq!(init["userActionHttpMethod"], "POST");
    assert_eq!(init["userActionHttpPath"], "/keys/key-1/signatures");
    assert_eq!(init["userActionPayload"].as_str().unwrap(), body);
    assert_eq!(
        serde_json::from_str::<Value>(body).unwrap(),
        json!({"kind": "Transaction", "blockchainKind": "Solana", "transaction": "0x0a0b"})
    );

    let signed = seen.signed_challenge.as_ref().unwrap();
    assert_eq!(signed["challengeIdentifier"], "challenge-jwt");
    assert_eq!(signed["firstFactor"]["kind"], "Key");
    assert_eq!(
        signed["firstFactor"]["credentialAssertion"]["credId"],
        "cr-key"
    );

    assert_eq!(headers["authorization"], "Bearer the-token");
    assert_eq!(headers["x-dfns-useraction"], "user-action-token");
}

#[tokio::test]
async fn list_wallets_follows_every_page() {
    let router = Router::new().route(
        "/wallets",
        get(|Query(query): Query<Vec<(String, String)>>| async move {
            let token = query
                .iter()
                .find(|(name, _)| name == "paginationToken")
                .map(|(_, value)| value.as_str());
            Json(match token {
                None => json!({
                    "items": [{"id": "wa-1", "address": "A1", "name": "first", "signingKey": {"id": "key-1"}}],
                    "nextPageToken": "page two/+",
                }),
                Some("page two/+") => json!({
                    "items": [{"id": "wa-2", "signingKey": {"id": "key-2"}}],
                }),
                Some(other) => panic!("unexpected page token {other}"),
            })
        }),
    );
    let url = serve(router).await;
    let client = DfnsClient::with_api_url(&url, "the-token".to_owned(), credential_key()).unwrap();

    let wallets = client.list_wallets().await.unwrap();

    let ids: Vec<_> = wallets.iter().map(|wallet| wallet.id.as_str()).collect();
    assert_eq!(ids, ["wa-1", "wa-2"]);
    assert_eq!(wallets[0].address.as_deref(), Some("A1"));
    assert_eq!(wallets[1].signing_key.id, "key-2");
}

#[tokio::test]
async fn an_error_status_surfaces_the_body() {
    let router = Router::new().route(
        "/keys/key-1/signatures/sig-9",
        get(|| async {
            (
                axum::http::StatusCode::NOT_FOUND,
                r#"{"error":{"message":"not found"}}"#,
            )
        }),
    );
    let url = serve(router).await;
    let client = DfnsClient::with_api_url(&url, "the-token".to_owned(), credential_key()).unwrap();

    let error = client.get_signature("key-1", "sig-9").await.unwrap_err();

    assert!(error.is_not_found());
    assert!(!error.is_transient());
    match error {
        Error::Api { status, body, .. } => {
            assert_eq!(status, 404);
            assert!(body.contains("not found"));
        }
        other => panic!("expected an API error, got {other}"),
    }
}
