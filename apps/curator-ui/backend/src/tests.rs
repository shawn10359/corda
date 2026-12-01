use anchor_lang::prelude::Pubkey;
use axum::{
    body::{to_bytes, Body},
    http::{header::CONTENT_TYPE, Method, Request, StatusCode},
};
use bff_core::BUILD_VERSION;
use serde_json::Value;
use solana_keypair::{Keypair, Signer};
use tower::ServiceExt;

use crate::{
    config::TEST_CUSTODY_WALLET, instructions::VaultInstruction, test_router,
    CuratorBackendSettings,
};

#[tokio::test]
async fn healthz_returns_curator_backend_status() {
    let app = test_router(CuratorBackendSettings::for_tests());
    let response = app
        .oneshot(
            Request::builder()
                .uri("/healthz")
                .body(Body::empty())
                .expect("request"),
        )
        .await
        .expect("response");

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    let payload = serde_json::from_slice::<Value>(&body).expect("json");
    assert_eq!(
        payload,
        serde_json::json!({
            "status": "ok",
            "service": "curator-backend",
            "version": BUILD_VERSION
        })
    );
}

#[tokio::test]
async fn public_config_returns_contract_target() {
    let settings = CuratorBackendSettings::for_tests();
    let expected = settings.contract.clone();
    let whitelist_signer = settings.backend_signing.whitelist_signer_address();
    let app = test_router(settings);
    let response = app
        .oneshot(
            Request::builder()
                .uri("/api/curator/config")
                .body(Body::empty())
                .expect("request"),
        )
        .await
        .expect("response");

    assert_eq!(response.status(), StatusCode::OK);
    let body = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    let payload = serde_json::from_slice::<Value>(&body).expect("json");
    // This route is unauthenticated and served from the curator ingress, so the endpoint it
    // reports has to be the key-less one rather than the one the backend itself uses.
    assert_ne!(
        payload["solanaRpcUrl"],
        serde_json::json!(expected.internal_rpc_url.reveal()),
        "/api/curator/config must not report the backend's own endpoint — it carries an api key"
    );
    assert_eq!(
        payload,
        serde_json::json!({
            "solanaRpcUrl": expected.public_rpc_url,
            "vaultProgramId": expected.vault_program_id.to_string(),
            "rbacProgramId": expected.rbac_program_id.to_string(),
            "oracleWrapperProgramId": expected.oracle_wrapper_program_id.to_string(),
            "vaultAddress": expected.vault_address.to_string(),
            "vaultId": expected.vault_id.to_string(),
            "privyAppId": "test-privy-app-id",
            "privyClientId": "test-privy-client-id",
            "backendSigningWhitelistAddress": whitelist_signer.to_string(),
            "backendSigningPayerAddress": expected.payer.to_string()
        })
    );
}

#[tokio::test(flavor = "multi_thread")]
async fn public_config_fails_when_the_vault_authority_cannot_be_read() {
    let mut settings = CuratorBackendSettings::for_tests();
    settings.contract.vault_authority_for_tests = None;
    settings.contract.internal_rpc_url = "http://127.0.0.1:1".to_string().into();
    let app = test_router(settings);
    let response = app
        .oneshot(
            Request::builder()
                .uri("/api/curator/config")
                .body(Body::empty())
                .expect("request"),
        )
        .await
        .expect("response");

    assert_eq!(response.status(), StatusCode::BAD_GATEWAY);
}

#[tokio::test]
async fn curator_action_rejects_missing_curator_address_before_forwarding() {
    let app = test_router(CuratorBackendSettings::for_tests());

    let response = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/curator/actions")
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from("{}"))
                .expect("request"),
        )
        .await
        .expect("response");

    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
}

#[tokio::test]
async fn pause_prepare_rejects_missing_target_flags() {
    let app = test_router(CuratorBackendSettings::for_tests());

    let response = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/curator/transactions/proxy/pause/prepare")
                .header(CONTENT_TYPE, "application/json")
                .header("x-curator-address", TEST_CUSTODY_WALLET)
                .body(Body::from(
                    serde_json::json!({
                        "walletAddress": TEST_CUSTODY_WALLET
                    })
                    .to_string(),
                ))
                .expect("request"),
        )
        .await
        .expect("response");

    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
}

fn sumsub_digest(secret: &str, body: &[u8]) -> String {
    use hmac::{Hmac, Mac};
    use sha2::Sha256;
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("hmac key");
    mac.update(body);
    hex::encode(mac.finalize().into_bytes())
}

#[tokio::test]
async fn sumsub_webhook_rejects_missing_signature() {
    let app = test_router(CuratorBackendSettings::for_tests());
    let response = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/webhooks/sumsub")
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from("{}"))
                .expect("request"),
        )
        .await
        .expect("response");
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn sumsub_webhook_rejects_invalid_signature() {
    let app = test_router(CuratorBackendSettings::for_tests());
    let response = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/webhooks/sumsub")
                .header(CONTENT_TYPE, "application/json")
                .header("X-Payload-Digest-Alg", "HMAC_SHA256_HEX")
                .header("X-Payload-Digest", "deadbeef")
                .body(Body::from(r#"{"type":"applicantReviewed"}"#))
                .expect("request"),
        )
        .await
        .expect("response");
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

/// A valid signature on a non-approval event exercises the full verify → parse
/// → ack path without touching Privy/Sumsub/RPC.
#[tokio::test]
async fn sumsub_webhook_acks_non_approval_with_valid_signature() {
    let app = test_router(CuratorBackendSettings::for_tests());
    let body = r#"{"type":"applicantPending"}"#;
    let digest = sumsub_digest("test-sumsub-webhook-secret", body.as_bytes());

    let response = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/webhooks/sumsub")
                .header(CONTENT_TYPE, "application/json")
                .header("X-Payload-Digest-Alg", "HMAC_SHA256_HEX")
                .header("X-Payload-Digest", digest)
                .body(Body::from(body))
                .expect("request"),
        )
        .await
        .expect("response");

    assert_eq!(response.status(), StatusCode::OK);
    let bytes = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    let payload = serde_json::from_slice::<Value>(&bytes).expect("json");
    assert_eq!(
        payload,
        serde_json::json!({
            "received": true,
            "whitelisted": 0,
            "alreadyWhitelisted": 0,
            "revoked": 0,
            "alreadyRevoked": 0
        })
    );
}

#[tokio::test]
async fn privy_webhook_rejects_missing_signature() {
    let app = test_router(CuratorBackendSettings::for_tests());
    let response = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/webhooks/privy")
                .header(CONTENT_TYPE, "application/json")
                .body(Body::from("{}"))
                .expect("request"),
        )
        .await
        .expect("response");
    assert_eq!(response.status(), StatusCode::UNAUTHORIZED);
}

#[tokio::test]
async fn update_vault_config_prepare_rejects_empty_patch_before_rpc() {
    let app = test_router(CuratorBackendSettings::for_tests());

    let response = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/curator/transactions/proxy/update-vault-config/prepare")
                .header(CONTENT_TYPE, "application/json")
                .header("x-curator-address", TEST_CUSTODY_WALLET)
                .body(Body::from(
                    serde_json::json!({
                        "walletAddress": TEST_CUSTODY_WALLET
                    })
                    .to_string(),
                ))
                .expect("request"),
        )
        .await
        .expect("response");

    assert_eq!(response.status(), StatusCode::BAD_REQUEST);
    let body = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    let payload = serde_json::from_slice::<Value>(&body).expect("json");
    assert_eq!(
        payload["detail"],
        "at least one vault config field must be provided"
    );
}

#[tokio::test]
async fn update_vault_config_prepare_accepts_legacy_offboard_alias() {
    let app = test_router(CuratorBackendSettings::for_tests());

    let response = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/curator/transactions/proxy/update-vault-config/prepare")
                .header(CONTENT_TYPE, "application/json")
                .header("x-curator-address", TEST_CUSTODY_WALLET)
                .body(Body::from(
                    serde_json::json!({
                        "walletAddress": TEST_CUSTODY_WALLET,
                        "offboardDestination": "not-a-solana-address"
                    })
                    .to_string(),
                ))
                .expect("request"),
        )
        .await
        .expect("response");

    // Read through the alias, the invalid address fails the body. Ignored, it would leave an empty
    // patch, which the handler refuses with a 400.
    assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY);
}

#[tokio::test]
async fn update_vault_config_prepare_rejects_invalid_oracle_addresses_before_rpc() {
    for field in ["oracleWrapperConfig", "priceFeed"] {
        for invalid in ["not-a-solana-address", ""] {
            let app = test_router(CuratorBackendSettings::for_tests());
            let mut oracle = serde_json::json!({
                "oracleWrapperConfig": "11111111111111111111111111111111",
                "priceFeed": "11111111111111111111111111111111",
                "assetType": "vtoken",
            });
            oracle[field] = serde_json::json!(invalid);
            let response = app
                .oneshot(
                    Request::builder()
                        .method(Method::POST)
                        .uri("/api/curator/transactions/proxy/update-vault-config/prepare")
                        .header(CONTENT_TYPE, "application/json")
                        .header("x-curator-address", TEST_CUSTODY_WALLET)
                        .body(Body::from(
                            serde_json::json!({
                                "walletAddress": TEST_CUSTODY_WALLET,
                                "oracleWrapper": oracle,
                            })
                            .to_string(),
                        ))
                        .expect("request"),
                )
                .await
                .expect("response");
            assert_eq!(
                response.status(),
                StatusCode::UNPROCESSABLE_ENTITY,
                "{field}: {invalid:?}"
            );
        }
    }
}

/// The vToken whitelist is driven by the KYC webhook, signed with the backend's own
/// key. Building one of those for a caller to sign would hand back a transaction the
/// granted authority never sees, so neither instruction is served here.
#[tokio::test]
async fn the_vtoken_whitelist_instructions_have_no_prepare_route() {
    for slug in ["add-to-vtoken-whitelist", "remove-from-vtoken-whitelist"] {
        let app = test_router(CuratorBackendSettings::for_tests());

        let response = app
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/curator/transactions/proxy/{slug}/prepare"))
                    .header(CONTENT_TYPE, "application/json")
                    .header("x-curator-address", TEST_CUSTODY_WALLET)
                    .body(Body::from(
                        serde_json::json!({
                            "walletAddress": TEST_CUSTODY_WALLET,
                            "ownerAddress": "11111111111111111111111111111111"
                        })
                        .to_string(),
                    ))
                    .expect("request"),
            )
            .await
            .expect("response");

        assert_eq!(response.status(), StatusCode::NOT_FOUND, "{slug}");
    }
}

#[tokio::test]
async fn settlement_prepare_routes_validate_inputs_before_rpc() {
    let app = test_router(CuratorBackendSettings::for_tests());
    let wallet = TEST_CUSTODY_WALLET;
    let valid_account = "11111111111111111111111111111111";
    let cases = [
        (
            "/api/curator/transactions/proxy/create-deposit-snapshot/prepare",
            serde_json::json!({
                "walletAddress": wallet,
                "snapshotId": "not-a-u64"
            }),
        ),
        (
            "/api/curator/transactions/proxy/create-redemption-snapshot/prepare",
            serde_json::json!({
                "walletAddress": wallet,
                "snapshotId": "not-a-u64"
            }),
        ),
        (
            "/api/curator/transactions/proxy/seal-deposit-snapshot/prepare",
            serde_json::json!({
                "walletAddress": wallet,
                "snapshotAddress": "not-a-solana-address"
            }),
        ),
        (
            "/api/curator/transactions/proxy/seal-redemption-snapshot/prepare",
            serde_json::json!({
                "walletAddress": wallet,
                "snapshotAddress": "not-a-solana-address"
            }),
        ),
        (
            "/api/curator/transactions/proxy/add-to-deposit-snapshot/prepare",
            serde_json::json!({
                "walletAddress": wallet,
                "snapshotAddress": valid_account,
                "proposalAddresses": ["not-a-solana-address"]
            }),
        ),
        (
            "/api/curator/transactions/proxy/add-to-redemption-snapshot/prepare",
            serde_json::json!({
                "walletAddress": wallet,
                "snapshotAddress": valid_account,
                "proposalAddresses": ["not-a-solana-address"]
            }),
        ),
        (
            "/api/curator/transactions/proxy/price-deposit-snapshot/prepare",
            serde_json::json!({
                "walletAddress": wallet,
                "snapshotAddress": valid_account,
                "totalVtokensToMint": "not-a-u64"
            }),
        ),
        (
            "/api/curator/transactions/proxy/price-redemption-snapshot/prepare",
            serde_json::json!({
                "walletAddress": wallet,
                "snapshotAddress": valid_account,
                "totalGrossStablecoin": "not-a-u64"
            }),
        ),
        (
            "/api/curator/transactions/proxy/finalize-deposit-snapshot/prepare",
            serde_json::json!({
                "walletAddress": wallet,
                "snapshotAddress": "not-a-solana-address"
            }),
        ),
        (
            "/api/curator/transactions/proxy/finalize-redemption-snapshot/prepare",
            serde_json::json!({
                "walletAddress": wallet,
                "snapshotAddress": "not-a-solana-address"
            }),
        ),
        (
            "/api/curator/transactions/proxy/discard-deposit-snapshot/prepare",
            serde_json::json!({
                "walletAddress": wallet,
                "snapshotAddress": "not-a-solana-address"
            }),
        ),
        (
            "/api/curator/transactions/proxy/discard-redemption-snapshot/prepare",
            serde_json::json!({
                "walletAddress": wallet,
                "snapshotAddress": "not-a-solana-address"
            }),
        ),
        (
            "/api/curator/transactions/proxy/transfer-to-tokenizer/prepare",
            serde_json::json!({
                "walletAddress": wallet,
                "proposalAddress": "not-a-solana-address"
            }),
        ),
        (
            "/api/curator/transactions/proxy/reject-investment/prepare",
            serde_json::json!({
                "walletAddress": wallet,
                "proposalAddress": "not-a-solana-address",
                "investorAddress": valid_account,
                "investorUsdcAccount": valid_account
            }),
        ),
        (
            "/api/curator/transactions/proxy/settle-investment/prepare",
            serde_json::json!({
                "walletAddress": wallet,
                "proposalAddress": valid_account,
                "investorAddress": valid_account,
                "investorVtokenAccount": valid_account,
                "investorVtokens": "not-a-u64"
            }),
        ),
        (
            "/api/curator/transactions/proxy/settle-redemption/prepare",
            serde_json::json!({
                "walletAddress": wallet,
                "proposalAddress": valid_account,
                "investorAddress": valid_account,
                "investorUsdcAccount": valid_account,
                "grossStablecoin": "not-a-u64"
            }),
        ),
        (
            "/api/curator/transactions/proxy/cancel-redemption-proposal/prepare",
            serde_json::json!({
                "walletAddress": wallet,
                "proposalAddress": valid_account,
                "investorAddress": valid_account,
                "investorVtokenAccount": "not-a-solana-address"
            }),
        ),
        (
            "/api/curator/transactions/proxy/match-deposit-redemption/prepare",
            serde_json::json!({
                "walletAddress": wallet,
                "depositProposalAddress": "not-a-solana-address",
                "redemptionProposalAddress": valid_account,
                "depositorAddress": valid_account,
                "redeemerAddress": valid_account,
                "depositorVtokenAccount": valid_account,
                "redeemerUsdcAccount": valid_account,
                "stablecoinAmount": "1"
            }),
        ),
        (
            "/api/curator/transactions/proxy/freeze-vtoken-account/prepare",
            serde_json::json!({
                "walletAddress": wallet,
                "targetVtokenAccount": "not-a-solana-address"
            }),
        ),
        (
            "/api/curator/transactions/proxy/thaw-vtoken-account/prepare",
            serde_json::json!({
                "walletAddress": wallet,
                "targetVtokenAccount": "not-a-solana-address"
            }),
        ),
        (
            "/api/curator/transactions/proxy/settle-deposit-snapshot/prepare",
            serde_json::json!({
                "walletAddress": wallet,
                "snapshotAddress": valid_account,
                "proposalAddress": "not-a-solana-address",
                "investorAddress": valid_account,
                "investorVtokenAccount": valid_account
            }),
        ),
        (
            "/api/curator/transactions/proxy/settle-redemption-snapshot/prepare",
            serde_json::json!({
                "walletAddress": wallet,
                "snapshotAddress": valid_account,
                "proposalAddress": "not-a-solana-address",
                "investorAddress": valid_account,
                "investorUsdcAccount": valid_account
            }),
        ),
    ];

    for (uri, body) in cases {
        let response = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(uri)
                    .header(CONTENT_TYPE, "application/json")
                    .header("x-curator-address", wallet)
                    .body(Body::from(body.to_string()))
                    .expect("request"),
            )
            .await
            .expect("response");

        assert_eq!(response.status(), StatusCode::UNPROCESSABLE_ENTITY, "{uri}");
    }
}

// ── Entra SSO authorization ──────────────────────────────────────────────────
//
// The unit tests in auth::authorize prove the route -> instruction mapping. These
// prove the middleware is actually wired into the router, which the mapping alone
// does not.

mod sso {
    use std::{
        collections::{BTreeMap, HashMap},
        time::Duration,
    };

    use axum::{
        body::{to_bytes, Body},
        http::{header::COOKIE, Request, StatusCode},
        Router,
    };
    use bff_core::Secret;
    use serde_json::Value;
    use tower::ServiceExt;
    use tower_sessions::{
        cookie::time::{Duration as CookieDuration, OffsetDateTime},
        session::{Id, Record},
        SessionStore,
    };

    use crate::{
        auth::{
            capability::{Capability, RoleCapabilities},
            session::{Operator, SESSION_COOKIE},
        },
        config::{CuratorBackendSettings, EntraConfig},
        routes::router_with_state,
        state::AppState,
        test_router,
    };

    fn roles() -> RoleCapabilities {
        RoleCapabilities::new(BTreeMap::from([
            ("Viewer".to_string(), [Capability::VaultRead].into()),
            (
                "Curator".to_string(),
                [
                    Capability::VaultRead,
                    Capability::VaultConfig,
                    Capability::Settlement,
                ]
                .into(),
            ),
            (
                "Support".to_string(),
                [Capability::VaultRead, Capability::Emergency].into(),
            ),
        ]))
    }

    /// Settings with SSO on. Everything else matches `for_tests`.
    fn settings_with_sso() -> CuratorBackendSettings {
        let mut settings = CuratorBackendSettings::for_tests();
        settings.entra = Some(EntraConfig {
            tenant_id: "tenant".to_string(),
            client_id: "client".to_string(),
            client_secret: Secret::new("secret"),
            redirect_uri: "https://admin.test/api/auth/callback".to_string(),
            post_logout_redirect_uri: "https://admin.test/".to_string(),
            session_ttl: Duration::from_secs(3600),
            authority_base_url: "https://login.microsoftonline.com".to_string(),
            roles: roles(),
        });
        settings
    }

    /// A router plus a cookie header naming a session holding `user_roles`.
    ///
    /// Seeded straight into the store rather than driven through the sign-in flow,
    /// which would need a live Entra tenant. The cookie is the session id in the
    /// form the layer writes it, so the request travels the real path.
    async fn app_with_session(user_roles: &[&str]) -> (Router, String) {
        let state = AppState::for_tests(settings_with_sso());
        let id = Id::default();
        let operator = Operator {
            subject: "oid-test".to_string(),
            display_name: Some("Test Operator".to_string()),
            username: Some("test@corda.net".to_string()),
            roles: user_roles.iter().map(|role| role.to_string()).collect(),
        };
        let mut data = HashMap::new();
        data.insert(
            "operator".to_string(),
            serde_json::to_value(&operator).expect("serialize operator"),
        );
        state
            .session_store
            .save(&Record {
                id,
                data,
                expiry_date: OffsetDateTime::now_utc() + CookieDuration::hours(1),
            })
            .await
            .expect("seed session");
        (router_with_state(state), format!("{SESSION_COOKIE}={id}"))
    }

    async fn status(app: Router, uri: &str, cookie: Option<&str>) -> StatusCode {
        let mut request = Request::builder().uri(uri);
        if let Some(cookie) = cookie {
            request = request.header(COOKIE, cookie);
        }
        app.oneshot(request.body(Body::empty()).expect("request"))
            .await
            .expect("response")
            .status()
    }

    /// Halborn FIND-005. The refusal path matters as much as the happy one: a 401 is still a
    /// document a browser will render inside a frame.
    #[tokio::test]
    async fn every_response_refuses_to_be_framed() {
        // A public 200, a gated 401 and a 404 — the three shapes a browser can be handed.
        for uri in [
            "/healthz",
            "/api/curator/config",
            "/api/curator/state",
            "/does-not-exist",
        ] {
            let app = router_with_state(AppState::for_tests(settings_with_sso()));
            let response = app
                .oneshot(
                    Request::builder()
                        .uri(uri)
                        .body(Body::empty())
                        .expect("request"),
                )
                .await
                .expect("response");
            let headers = response.headers();
            assert_eq!(
                headers.get("x-frame-options").map(|v| v.to_str().unwrap()),
                Some("DENY"),
                "{uri} ({})",
                response.status()
            );
            assert_eq!(
                headers
                    .get("content-security-policy")
                    .map(|v| v.to_str().unwrap()),
                Some("frame-ancestors 'none'"),
                "{uri} ({})",
                response.status()
            );
        }
    }

    #[tokio::test]
    async fn without_a_session_curator_routes_are_unauthorized() {
        let app = router_with_state(AppState::for_tests(settings_with_sso()));
        assert_eq!(
            status(app, "/api/curator/state", None).await,
            StatusCode::UNAUTHORIZED
        );
    }

    #[tokio::test]
    async fn a_forged_cookie_is_not_a_session() {
        let app = router_with_state(AppState::for_tests(settings_with_sso()));
        let forged = format!("{SESSION_COOKIE}=made-up-session-id");
        assert_eq!(
            status(app, "/api/curator/state", Some(&forged)).await,
            StatusCode::UNAUTHORIZED
        );
    }

    #[tokio::test]
    async fn sign_in_and_health_stay_reachable_without_a_session() {
        for uri in ["/healthz", "/api/auth/me", "/api/curator/config"] {
            let app = router_with_state(AppState::for_tests(settings_with_sso()));
            assert_eq!(status(app, uri, None).await, StatusCode::OK, "{uri}");
        }
    }

    /// Webhooks authenticate with an HMAC and have no cookie to present, so the
    /// session layer must not stand in front of them.
    ///
    /// An unsigned request is still rejected — by the handler's own signature
    /// check, which also answers 401. The two are told apart by the message: the
    /// request has to reach the handler at all, which is the point here.
    #[tokio::test]
    async fn webhooks_are_not_gated_by_the_session() {
        let app = router_with_state(AppState::for_tests(settings_with_sso()));
        let response = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/webhooks/sumsub")
                    .body(Body::from("{}"))
                    .expect("request"),
            )
            .await
            .expect("response");

        let body = to_bytes(response.into_body(), usize::MAX)
            .await
            .expect("body");
        let payload = serde_json::from_slice::<Value>(&body).expect("json");
        let message = payload["error"].as_str().unwrap_or_default();
        assert_ne!(
            message, "not signed in",
            "the session layer refused a webhook instead of letting its signature check run"
        );
    }

    #[tokio::test]
    async fn a_viewer_may_read() {
        let (app, cookie) = app_with_session(&["Viewer"]).await;
        assert_eq!(
            status(app, "/api/curator/config", Some(&cookie)).await,
            StatusCode::OK
        );
    }

    #[tokio::test]
    async fn a_viewer_may_not_build_a_transaction_for_anything() {
        for slug in [
            "update-vault-config",
            "engage-emergency-stop",
            "freeze-vtoken-account",
            "settle-investment",
            "transfer-to-tokenizer-batch",
        ] {
            let (app, cookie) = app_with_session(&["Viewer"]).await;
            let uri = format!("/api/curator/transactions/proxy/{slug}/prepare");
            let response = app
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(&uri)
                        .header(COOKIE, &cookie)
                        .body(Body::from("{}"))
                        .expect("request"),
                )
                .await
                .expect("response");
            assert_eq!(response.status(), StatusCode::FORBIDDEN, "{uri}");
        }
    }

    /// A Curator holds settlement and vault.config but not emergency, so the
    /// refusal is per-capability rather than "can or cannot write".
    #[tokio::test]
    async fn a_curator_is_refused_only_what_its_capabilities_exclude() {
        let (app, cookie) = app_with_session(&["Curator"]).await;
        let response = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/curator/transactions/proxy/engage-emergency-stop/prepare")
                    .header(COOKIE, &cookie)
                    .body(Body::from("{}"))
                    .expect("request"),
            )
            .await
            .expect("response");
        assert_eq!(response.status(), StatusCode::FORBIDDEN);

        // ...and what it does hold is not refused. The handler then fails for its
        // own reasons (no signer configured in tests), which is not an authorization
        // outcome — so assert only that authorization let it through.
        let (app, cookie) = app_with_session(&["Curator"]).await;
        let response = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/curator/transactions/proxy/update-vault-config/prepare")
                    .header(COOKIE, &cookie)
                    .body(Body::from("{}"))
                    .expect("request"),
            )
            .await
            .expect("response");
        assert_ne!(response.status(), StatusCode::FORBIDDEN);
        assert_ne!(response.status(), StatusCode::UNAUTHORIZED);
    }

    /// Union across roles: neither role alone covers both of these.
    #[tokio::test]
    async fn two_roles_grant_the_union_of_their_capabilities() {
        let (app, cookie) = app_with_session(&["Curator", "Support"]).await;
        let response = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/curator/transactions/proxy/engage-emergency-stop/prepare")
                    .header(COOKIE, &cookie)
                    .body(Body::from("{}"))
                    .expect("request"),
            )
            .await
            .expect("response");
        assert_ne!(response.status(), StatusCode::FORBIDDEN);
    }

    /// A user whose roles are all unrecognised has no capabilities, so not even
    /// reading is allowed.
    #[tokio::test]
    async fn an_unrecognised_role_grants_nothing() {
        let (app, cookie) = app_with_session(&["SomeOtherAppRole"]).await;
        assert_eq!(
            status(app, "/api/curator/state", Some(&cookie)).await,
            StatusCode::FORBIDDEN
        );
    }

    /// The SPA needs to tell "SSO is off, let me in" apart from "SSO is on and you
    /// are signed out, go sign in". Both used to answer `authenticated: false`, so
    /// the gate offered a sign-in that /api/auth/login answers 503.
    #[tokio::test]
    async fn me_reports_whether_sso_is_configured() {
        for (settings, expected) in [
            (CuratorBackendSettings::for_tests(), false),
            (settings_with_sso(), true),
        ] {
            let app = router_with_state(AppState::for_tests(settings));
            let response = app
                .oneshot(
                    Request::builder()
                        .uri("/api/auth/me")
                        .body(Body::empty())
                        .expect("request"),
                )
                .await
                .expect("response");
            assert_eq!(response.status(), StatusCode::OK);
            let body = to_bytes(response.into_body(), usize::MAX)
                .await
                .expect("body");
            let payload = serde_json::from_slice::<Value>(&body).expect("json");
            assert_eq!(
                payload["ssoEnabled"], expected,
                "ssoEnabled should be {expected}"
            );
        }
    }

    /// With SSO unconfigured the backend behaves exactly as it did before, which
    /// is what makes this safe to merge ahead of the UI.
    #[tokio::test]
    async fn with_sso_disabled_nothing_is_gated() {
        let app = test_router(CuratorBackendSettings::for_tests());
        assert_eq!(
            status(app, "/api/curator/config", None).await,
            StatusCode::OK
        );
    }
}

#[tokio::test]
async fn every_response_carries_the_security_headers() {
    for uri in ["/healthz", "/api/does-not-exist"] {
        let app = test_router(CuratorBackendSettings::for_tests());
        let response = app
            .oneshot(
                Request::builder()
                    .uri(uri)
                    .body(Body::empty())
                    .expect("request"),
            )
            .await
            .expect("response");

        // A 404 is answered before any handler runs, so it proves the layer is outermost.
        for (name, expected) in bff_core::security_headers() {
            assert_eq!(
                response.headers().get(&name),
                Some(&expected),
                "{name} missing from {uri}"
            );
        }
    }
}

/// AC: a closed operation is refused up front, before any RPC call.
#[tokio::test]
async fn a_closed_instruction_is_refused_before_it_is_prepared() {
    let mut settings = CuratorBackendSettings::for_tests();
    settings
        .contract
        .grant_for_tests(VaultInstruction::SettleRedemption, Pubkey::default());
    let (status, detail) = prepare_settle_redemption(settings, TEST_CUSTODY_WALLET).await;

    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(
        detail.contains("settle_redemption") && detail.contains("granted to nobody"),
        "{detail}"
    );
}

#[tokio::test]
async fn a_grant_the_config_cannot_sign_for_is_refused_naming_it() {
    let mut settings = CuratorBackendSettings::for_tests();
    let unlisted = Keypair::new().pubkey();
    settings
        .contract
        .grant_for_tests(VaultInstruction::SettleRedemption, unlisted);
    let (status, detail) = prepare_settle_redemption(settings, TEST_CUSTODY_WALLET).await;

    assert_eq!(status, StatusCode::CONFLICT);
    assert!(
        detail.contains("`settle_redemption`") && detail.contains(&unlisted.to_string()),
        "{detail}"
    );
}

#[tokio::test]
async fn a_wallet_other_than_the_granted_custody_wallet_is_refused() {
    let other = Keypair::new().pubkey().to_string();
    let (status, detail) =
        prepare_settle_redemption(CuratorBackendSettings::for_tests(), &other).await;

    assert_eq!(status, StatusCode::BAD_REQUEST);
    assert!(
        detail.contains(&other) && detail.contains(TEST_CUSTODY_WALLET),
        "{detail}"
    );
}

async fn prepare_settle_redemption(
    settings: CuratorBackendSettings,
    wallet: &str,
) -> (StatusCode, String) {
    let app = test_router(settings);

    let response = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/curator/transactions/proxy/settle-redemption/prepare")
                .header(CONTENT_TYPE, "application/json")
                .header("x-curator-address", wallet)
                .body(Body::from(
                    serde_json::json!({
                        "walletAddress": wallet,
                        "proposalAddress": wallet,
                        "investorAddress": wallet,
                        "investorUsdcAccount": wallet,
                        "grossStablecoin": "1"
                    })
                    .to_string(),
                ))
                .expect("request"),
        )
        .await
        .expect("response");

    let status = response.status();
    let body = to_bytes(response.into_body(), usize::MAX)
        .await
        .expect("body");
    let payload = serde_json::from_slice::<Value>(&body).expect("json");
    (
        status,
        payload["detail"].as_str().unwrap_or_default().to_string(),
    )
}
