//! Exercises the shipped executable from an empty working directory.
use std::{
    fs::{self, File},
    process::{Child, Command},
    time::Duration,
};

use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use reqwest::{Client, StatusCode};

const BINARY: &str = env!("CARGO_BIN_EXE_transaction-parser");
const SAMPLE: &str = include_str!("../examples/update-vault-config.base64");
const V1_SAMPLE: &str = include_str!("../examples/update-vault-config-v1.base64");
const SQUADS_SAMPLE: &str = include_str!("../examples/squads-proposal.base64");
const DEPOSIT_SNAPSHOT: &str = include_str!("fixtures/deposit-snapshot.base64");

struct Server {
    child: Child,
    url: String,
    _directory: tempfile::TempDir,
}

impl Drop for Server {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

impl Server {
    async fn start(rpc_enabled: bool) -> Self {
        let directory = tempfile::tempdir().unwrap();
        let stdout_path = directory.path().join("stdout.log");
        let stderr_path = directory.path().join("stderr.log");
        let child = Command::new(BINARY)
            .current_dir(directory.path())
            .env_clear()
            .env("TRANSACTION_PARSER_HTTP_PORT", "0")
            .env("TRANSACTION_PARSER_RPC_ENABLED", rpc_enabled.to_string())
            .stdout(File::create(&stdout_path).unwrap())
            .stderr(File::create(&stderr_path).unwrap())
            .spawn()
            .unwrap();
        let mut server = Self {
            child,
            url: String::new(),
            _directory: directory,
        };
        for _ in 0..100 {
            let stdout = fs::read_to_string(&stdout_path).unwrap();
            if let Some(address) = listening_address(&stdout) {
                server.url = format!("http://{address}");
                return server;
            }
            if server.child.try_wait().unwrap().is_some() {
                panic!(
                    "server exited during startup: {}",
                    fs::read_to_string(&stderr_path).unwrap()
                );
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        panic!("server did not report its listening address");
    }
}

fn listening_address(stdout: &str) -> Option<&str> {
    let (_, rest) = stdout.split_once(" listening on ")?;
    // The address is complete only once the separator after it has been written.
    rest.split_once(';').map(|(address, _)| address)
}

#[tokio::test]
async fn standalone_binary_serves_and_decodes_offline_forms() {
    let client = Client::builder()
        .timeout(Duration::from_secs(2))
        .no_proxy()
        .build()
        .unwrap();
    let server = Server::start(false).await;
    let health: serde_json::Value = client
        .get(format!("{}/healthz", server.url))
        .send()
        .await
        .unwrap()
        .json()
        .await
        .unwrap();
    assert_eq!(health["rpcEnabled"], false);
    assert_eq!(health["bundledIdls"].as_array().unwrap().len(), 3);

    let home = client.get(&server.url).send().await.unwrap();
    assert_eq!(home.status(), StatusCode::OK);
    assert_eq!(home.headers()["cache-control"], "no-store");
    // Native form POSTs use this policy to decide whether to send Origin: null.
    assert_eq!(home.headers()["referrer-policy"], "same-origin");
    assert!(home.headers()["content-security-policy"]
        .to_str()
        .unwrap()
        .contains("default-src 'none'"));
    let html = home.text().await.unwrap();
    assert!(html.contains("<style>"));
    assert!(html.contains("Offline"));
    // Without RPC the build network drives Explorer links, so there is no selector.
    assert!(!html.contains("<select name=\"network\">"));
    assert!(html.contains("src=\"/assets/form.js\""));
    assert!(!html.contains("<script>"));

    for sample in [SAMPLE, V1_SAMPLE] {
        let bytes = BASE64.decode(sample.trim()).unwrap();
        for input in [
            sample.trim().to_owned(),
            bs58::encode(&bytes).into_string(),
            // Spaces exercise the encoded-input and percent-escaped form bounds.
            bytes.iter().map(|byte| format!("{byte:02x} ")).collect(),
        ] {
            let response = client
                .post(format!("{}/parse", server.url))
                .header("Origin", &server.url)
                .form(&[("input", input.as_str()), ("network", "devnet")])
                .send()
                .await
                .unwrap();
            assert_eq!(response.status(), StatusCode::OK);
            // Results contain the form too, so subsequent submissions need the policy.
            assert_eq!(response.headers()["referrer-policy"], "same-origin");
            let html = response.text().await.unwrap();
            assert!(html.contains("Change Vault settings"));
            assert!(html.contains("100 bps (1.00%)"));
            assert!(html.contains("All instruction values"));
            assert!(html.contains("expires_at"));
            assert!(html.contains("Required signers"));
            assert!(html.contains("F4GBu7TDoaaNmLRG1tAz4hLMqG9CwGrGgoihpLezXeq7"));
            assert!(!html.contains("Some transaction details could not be read"));
            assert!(html.contains("href=\"https://explorer.solana.com/address/F4GBu7TDoaaNmLRG1tAz4hLMqG9CwGrGgoihpLezXeq7?cluster=devnet\""));
            if sample == V1_SAMPLE {
                assert!(html.contains("Version 1"));
                assert!(html.contains("Transaction fees and limits"));
                assert!(html.contains("1000 lamports"));
                assert!(html.contains("200000 CU"));
                assert!(html.contains("Other instructions (1)"));
            }
        }
    }

    let response = client
        .post(format!("{}/parse", server.url))
        .header("Origin", &server.url)
        .form(&[("input", SQUADS_SAMPLE.trim()), ("network", "devnet")])
        .send()
        .await
        .unwrap();
    assert_eq!(response.status(), StatusCode::OK);
    let html = response.text().await.unwrap();
    for expected in [
        "Squads Multisig",
        "Propose a vault transaction",
        "Executes as",
        "Proposed instructions (1)",
        "Approving the proposal approves them.",
        ">1.1<",
        "Change Vault settings",
        "100 bps (1.00%)",
        "Open a proposal for voting",
    ] {
        assert!(html.contains(expected), "{expected}");
    }
    assert!(!html.contains("Some transaction details could not be read"));

    let oversized = client
        .post(format!("{}/parse", server.url))
        .header("Origin", &server.url)
        .form(&[("input", "a".repeat(50_000))])
        .send()
        .await
        .unwrap();
    assert_eq!(oversized.status(), StatusCode::BAD_REQUEST);

    let escaped = client
        .post(format!("{}/parse", server.url))
        .header("Origin", &server.url)
        .form(&[("input", "</textarea><script>alert(1)</script>")])
        .send()
        .await
        .unwrap();
    assert_eq!(escaped.status(), StatusCode::OK);
    assert_eq!(escaped.headers()["referrer-policy"], "same-origin");
    let escaped = escaped.text().await.unwrap();
    assert!(!escaped.contains("<script>"));
    assert!(escaped.contains("&lt;script&gt;"));
}

#[tokio::test]
async fn form_posts_still_require_an_allowed_host_and_explicit_origin() {
    let client = Client::builder().no_proxy().build().unwrap();
    let server = Server::start(false).await;

    for origin in [None, Some("null"), Some("https://unexpected.example")] {
        let mut request = client
            .post(format!("{}/parse", server.url))
            // Neither header may rescue a missing, opaque, or foreign Origin.
            .header("Referer", format!("{}/", server.url))
            .header("Sec-Fetch-Site", "same-origin")
            .form(&[("input", SAMPLE)]);
        if let Some(origin) = origin {
            request = request.header("Origin", origin);
        }
        let denied = request.send().await.unwrap();
        assert_eq!(denied.status(), StatusCode::FORBIDDEN, "{origin:?}");
        assert_eq!(denied.headers()["referrer-policy"], "same-origin");
    }

    for method in [reqwest::Method::GET, reqwest::Method::POST] {
        let denied = client
            .request(method, format!("{}/parse", server.url))
            .header("Host", "unexpected.example")
            .header("Origin", &server.url)
            .form(&[("input", SAMPLE)])
            .send()
            .await
            .unwrap();
        assert_eq!(denied.status(), StatusCode::FORBIDDEN);
    }
}

#[tokio::test]
async fn enabling_rpc_preserves_the_per_request_offline_choice() {
    let client = Client::builder()
        .timeout(Duration::from_secs(2))
        .no_proxy()
        .build()
        .unwrap();
    let server = Server::start(true).await;
    let html = client
        .post(format!("{}/parse", server.url))
        .header("Origin", &server.url)
        .form(&[("input", SAMPLE)])
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(html.contains("100 bps (1.00%)"));
    assert!(html.contains("href=\"https://explorer.solana.com/address/"));
    let signature = bs58::encode([0; 64]).into_string();
    let html = client
        .post(format!("{}/parse", server.url))
        .header("Origin", &server.url)
        .form(&[("input", signature.as_str())])
        .send()
        .await
        .unwrap()
        .text()
        .await
        .unwrap();
    assert!(html.contains("cannot look up a transaction signature"));
}

#[test]
fn binary_help_and_version_work_without_a_workspace() {
    let directory = tempfile::tempdir().unwrap();
    for flag in ["--help", "--version", "--manifest"] {
        let result = Command::new(BINARY)
            .arg(flag)
            .env_clear()
            .current_dir(directory.path())
            .output()
            .unwrap();
        assert!(result.status.success());
        assert!(String::from_utf8(result.stdout)
            .unwrap()
            .contains("transaction-parser"));
    }
}

#[tokio::test]
async fn transactions_decode_without_settings_and_ignore_legacy_address_fields() {
    let client = Client::builder().no_proxy().build().unwrap();
    let server = Server::start(false).await;
    for fields in [
        vec![("input", DEPOSIT_SNAPSHOT)],
        // An old tab submitting stale profile settings cannot constrain decoding.
        vec![
            ("input", DEPOSIT_SNAPSHOT),
            ("profile_name", ""),
            ("rbac", "not an address"),
            ("vault", "11111111111111111111111111111111"),
            ("schema", "previous-schema"),
        ],
    ] {
        let response = client
            .post(format!("{}/parse", server.url))
            .header("Origin", &server.url)
            .form(&fields)
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let html = response.text().await.unwrap();
        for name in [
            "advance_nonce_account",
            "create_deposit_snapshot",
            "add_to_deposit_snapshot",
            "seal_deposit_snapshot",
        ] {
            assert!(html.contains(name), "missing {name}");
        }
        assert!(html.contains("8hi28CaoJ56Tht9YFwFgK1WtfyaP2Gg1dnYZq6Zf4zAd"));
        assert!(!html.contains("Some transaction details could not be read"));
        assert!(!html.contains("Deployment settings"));
    }
}

#[tokio::test]
async fn network_selection_is_validated_and_preserved_on_the_form() {
    let client = Client::builder().no_proxy().build().unwrap();
    let server = Server::start(true).await;
    for network in [
        "devnet",
        "testnet",
        "mainnet",
        "https://untrusted-rpc.invalid",
    ] {
        let html = client
            .post(format!("{}/parse", server.url))
            .header("Origin", &server.url)
            .form(&[("input", SAMPLE), ("network", network)])
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        if network.starts_with("https:") {
            assert!(html.contains("Network must be devnet, testnet, or mainnet"));
            assert!(!html.contains("Change Vault settings"));
        } else {
            assert!(html.contains("Change Vault settings"));
            let option = html
                .split("<option")
                .find(|option| option.starts_with(&format!(" value=\"{network}\"")))
                .unwrap();
            assert!(option.split('>').next().unwrap().contains(" selected"));
            let cluster = if network == "mainnet" {
                "mainnet-beta"
            } else {
                network
            };
            assert!(html.contains(&format!("href=\"https://explorer.solana.com/address/F4GBu7TDoaaNmLRG1tAz4hLMqG9CwGrGgoihpLezXeq7?cluster={cluster}\"")));
        }
        assert!(!html.contains("name=\"rbac\""));
        assert!(!html.contains("name=\"vault\""));
    }
}

pub mod support;

#[tokio::test]
async fn serialized_transactions_never_fetch_accounts_even_with_rpc_enabled() {
    let client = Client::builder().no_proxy().build().unwrap();
    let server = Server::start(true).await;
    let rpc =
        support::MockRpc::start(|_| panic!("Serialized input must not make RPC requests")).await;
    let fixtures: Vec<serde_json::Value> =
        serde_json::from_str(include_str!("fixtures/devnet-transactions.json")).unwrap();
    let offramp = fixtures
        .iter()
        .find(|fixture| fixture["expected"][0]["name"] == "transfer_to_tokenizer")
        .unwrap();
    for input in [
        SAMPLE,
        DEPOSIT_SNAPSHOT,
        offramp["transaction"].as_str().unwrap(),
    ] {
        let page = client
            .post(format!("{}/parse", server.url))
            .header("Origin", &server.url)
            .form(&[
                ("input", input),
                ("rpc_url", rpc.url.as_str()),
                ("lookup", "1"),
            ])
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        assert!(page.contains("All instruction values"));
        assert!(page.contains("expires_at"));
        assert!(!page.contains("Some transaction details could not be read"));
        assert!(!page.contains("Pending snapshot changes"));
        assert!(!page.contains("Current on-chain data"));
    }
    assert!(rpc.requests.lock().unwrap().is_empty());
}

#[tokio::test]
async fn signature_lookup_fetches_only_the_recorded_transaction() {
    use serde_json::json;
    let client = Client::builder().no_proxy().build().unwrap();
    let server = Server::start(true).await;
    let rpc = support::MockRpc::start(|request| {
        assert_eq!(request["method"], "getTransaction");
        (
            200,
            json!({"jsonrpc": "2.0", "id": 1, "result": {
                "transaction": [SAMPLE.trim(), "base64"],
                "slot": 120,
                "blockTime": 1_789_399_064,
                "meta": {"err": null, "fee": 5000}
            }}),
        )
    })
    .await;
    let signature = bs58::encode([0; 64]).into_string();
    for enabled in [false, true] {
        let page = client
            .post(format!("{}/parse", server.url))
            .header("Origin", &server.url)
            .form(&[
                ("input", signature.as_str()),
                ("rpc_url", rpc.url.as_str()),
                ("lookup", if enabled { "1" } else { "0" }),
            ])
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        if enabled {
            assert!(page.contains("Confirmed successfully"));
            assert!(page.contains("update_vault_config"));
            assert!(page.contains("100 bps (1.00%)"));
            assert!(page.contains("5000 lamports"));
            assert!(page.contains("expires_at"));
        } else {
            assert!(page.contains("cannot look up a transaction signature"));
            assert!(rpc.requests.lock().unwrap().is_empty());
        }
    }
    let requests = rpc.requests.lock().unwrap();
    assert_eq!(requests.len(), 1);
    assert!(requests[0].0.contains("/rpc?api-key=test-secret"));
    assert_eq!(requests[0].1["params"][0], signature);
}

#[tokio::test]
async fn signature_lookup_reports_rpc_errors_and_respects_startup_gating() {
    use serde_json::json;
    let client = Client::builder().no_proxy().build().unwrap();
    let rpc = support::MockRpc::start(|_| (503, json!({"error": "unavailable"}))).await;
    let signature = bs58::encode([0; 64]).into_string();
    for enabled in [false, true] {
        let server = Server::start(enabled).await;
        let page = client
            .post(format!("{}/parse", server.url))
            .header("Origin", &server.url)
            .form(&[
                ("input", signature.as_str()),
                ("rpc_url", rpc.url.as_str()),
                ("lookup", "1"),
            ])
            .send()
            .await
            .unwrap()
            .text()
            .await
            .unwrap();
        if enabled {
            assert!(page.contains("RPC returned HTTP 503"));
            assert_eq!(rpc.requests.lock().unwrap().len(), 1);
        } else {
            assert!(page.contains("cannot look up a transaction signature"));
            assert!(rpc.requests.lock().unwrap().is_empty());
        }
    }
}
