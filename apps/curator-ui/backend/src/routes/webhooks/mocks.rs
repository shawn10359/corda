//! In-process stand-ins for the gateway, the Solana RPC and Privy, plus the
//! signed payloads the webhook tests post.

use std::{
    collections::{HashMap, VecDeque},
    sync::{
        atomic::{AtomicUsize, Ordering},
        Arc, Mutex,
    },
};

use anchor_lang::{prelude::Pubkey, solana_program::system_program, Discriminator};
use axum::{
    http::StatusCode,
    response::IntoResponse,
    routing::{get, post},
    Json, Router,
};
use base64::{engine::general_purpose::STANDARD as BASE64, Engine};
use bytemuck::Zeroable;
use hmac::{Hmac, Mac};
use program_clients::{rbac, vault::accounts::Vault, ZeroCopyAccountExt};
use serde_json::{json, Value};
use sha2::Sha256;
use tokio::sync::Semaphore;
use vault_core::state::VaultWhitelistEntry;

use crate::webhook_sig;

/// `None` answers HTTP 500.
pub(super) async fn spawn_mock_gateway(verdict: Option<bool>) -> (String, Arc<AtomicUsize>) {
    let hits = Arc::new(AtomicUsize::new(0));
    let hits_handler = hits.clone();
    let app = Router::new().route(
        "/api/screening",
        post(move || {
            let hits = hits_handler.clone();
            async move {
                hits.fetch_add(1, Ordering::SeqCst);
                match verdict {
                    Some(allowed) => {
                        (StatusCode::OK, Json(json!({ "allowed": allowed }))).into_response()
                    }
                    None => (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        "screening upstream unavailable",
                    )
                        .into_response(),
                }
            }
        }),
    );
    (format!("http://{}", serve(app).await), hits)
}

/// A gateway that allows every wallet, but only once the test hands it a permit:
/// the semaphore starts at zero, so a request parks inside screening.
pub(super) async fn spawn_gated_mock_gateway() -> (String, Arc<Semaphore>, Arc<AtomicUsize>) {
    let gate = Arc::new(Semaphore::new(0));
    let hits = Arc::new(AtomicUsize::new(0));
    let (gate_handler, hits_handler) = (gate.clone(), hits.clone());
    let app = Router::new().route(
        "/api/screening",
        post(move || {
            let (gate, hits) = (gate_handler.clone(), hits_handler.clone());
            async move {
                hits.fetch_add(1, Ordering::SeqCst);
                gate.acquire().await.expect("gate open").forget();
                Json(json!({ "allowed": true }))
            }
        }),
    );
    (format!("http://{}", serve(app).await), gate, hits)
}

pub(super) struct MockAccount {
    pub(super) owner: Pubkey,
    pub(super) data: Vec<u8>,
}

pub(super) fn whitelist_entry(vault_program: Pubkey) -> MockAccount {
    MockAccount {
        owner: vault_program,
        data: VaultWhitelistEntry::DISCRIMINATOR.to_vec(),
    }
}

/// What CORDASC-14 plants: lamports sent to the entry's address before the
/// entry exists leave a system-owned account holding no data.
pub(super) fn pre_funded() -> MockAccount {
    MockAccount {
        owner: system_program::ID,
        data: Vec::new(),
    }
}

pub(super) fn vault_account(vault_program: Pubkey, vtoken_mint: Pubkey) -> MockAccount {
    let vault = Vault {
        vtoken_mint,
        ..Vault::zeroed()
    };
    MockAccount {
        owner: vault_program,
        data: vault.to_account_data(),
    }
}

/// An rbac vault authority with `rent_destination` set, so the reclaim_rent read
/// in a removal succeeds.
pub(super) fn vault_authority_account(
    rbac_program: Pubkey,
    rent_destination: Pubkey,
) -> MockAccount {
    let authority = rbac::accounts::VaultAuthority {
        rent_destination,
        ..rbac::accounts::VaultAuthority::zeroed()
    };
    MockAccount {
        owner: rbac_program,
        data: authority.to_account_data(),
    }
}

pub(super) fn entry_pda(vault_program: Pubkey, vtoken_mint: Pubkey, owner: Pubkey) -> Pubkey {
    Pubkey::find_program_address(
        &[
            VaultWhitelistEntry::SEED_PREFIX,
            vtoken_mint.as_ref(),
            owner.as_ref(),
        ],
        &vault_program,
    )
    .0
}

pub(super) async fn serve(app: Router) -> std::net::SocketAddr {
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0")
        .await
        .expect("bind mock server");
    let addr = listener.local_addr().expect("mock server addr");
    tokio::spawn(async move { axum::serve(listener, app).await.expect("serve mock") });
    addr
}

#[derive(Clone)]
pub(super) struct MockChain {
    /// Keyed by base58 address.
    pub(super) accounts: Arc<Mutex<HashMap<String, MockAccount>>>,
    /// Scripted `sendTransaction` answers, in order; an exhausted script fails.
    pub(super) sends: Arc<Mutex<VecDeque<Result<(), &'static str>>>>,
    pub(super) send_calls: Arc<AtomicUsize>,
}

impl MockChain {
    fn answer(&self, request: &Value) -> Value {
        let id = request.get("id").cloned().unwrap_or_else(|| Value::from(1));
        let first_param = request
            .get("params")
            .and_then(|params| params.get(0))
            .and_then(Value::as_str)
            .unwrap_or_default();
        let unsupported = Err((-32601, "unsupported in this mock"));
        let result = match request.get("method").and_then(Value::as_str) {
            Some("getAccountInfo") => {
                let accounts = self.accounts.lock().expect("accounts");
                let value = accounts.get(first_param).map(|account| {
                    json!({
                        "lamports": 890_880u64,
                        "owner": account.owner.to_string(),
                        "data": [BASE64.encode(&account.data), "base64"],
                        "executable": false,
                        "rentEpoch": 0u64,
                        "space": account.data.len(),
                    })
                });
                Ok(json!({ "context": { "apiVersion": "2.3.0", "slot": 1 }, "value": value }))
            }
            Some("getLatestBlockhash") => Ok(json!({
                "context": { "slot": 1 },
                "value": {
                    "blockhash": Pubkey::new_unique().to_string(),
                    "lastValidBlockHeight": 1000,
                },
            })),
            Some("sendTransaction") => {
                self.send_calls.fetch_add(1, Ordering::SeqCst);
                let scripted = self.sends.lock().expect("sends").pop_front();
                match scripted {
                    Some(Ok(())) => {
                        let bytes = BASE64.decode(first_param).expect("base64 transaction");
                        let transaction: solana_transaction::Transaction =
                            bincode::deserialize(&bytes).expect("a legacy transaction");
                        Ok(Value::from(transaction.signatures[0].to_string()))
                    }
                    Some(Err(message)) => Err((-32002, message)),
                    None => unsupported,
                }
            }
            Some("getSignatureStatuses") => Ok(json!({
                "context": { "slot": 1 },
                "value": [{
                    "slot": 1,
                    "confirmations": null,
                    "err": null,
                    "status": { "Ok": null },
                    "confirmationStatus": "confirmed",
                }],
            })),
            _ => unsupported,
        };
        match result {
            Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
            Err((code, message)) => json!({
                "jsonrpc": "2.0", "id": id,
                "error": { "code": code, "message": message },
            }),
        }
    }
}

/// Answers `getAccountInfo` out of `accounts`, confirms every scripted submit at
/// once and fails every other method, so the clock and fee estimate use their fallbacks.
pub(super) async fn spawn_mock_rpc(accounts: Vec<(Pubkey, MockAccount)>) -> (String, MockChain) {
    let chain = MockChain {
        accounts: Arc::new(Mutex::new(
            accounts
                .into_iter()
                .map(|(address, account)| (address.to_string(), account))
                .collect(),
        )),
        sends: Arc::new(Mutex::new(VecDeque::new())),
        send_calls: Arc::new(AtomicUsize::new(0)),
    };
    let handler_chain = chain.clone();
    let app = Router::new().route(
        "/",
        post(move |Json(request): Json<Value>| {
            let chain = handler_chain.clone();
            async move { Json(chain.answer(&request)) }
        }),
    );
    (format!("http://{}", serve(app).await), chain)
}

pub(super) async fn spawn_mock_privy(wallets: &[Pubkey]) -> (String, Arc<AtomicUsize>) {
    let user = json!({
        "linked_accounts": wallets
            .iter()
            .map(|wallet| json!({
                "type": "wallet", "chain_type": "solana", "address": wallet.to_string(),
            }))
            .collect::<Vec<_>>(),
    });
    let hits = Arc::new(AtomicUsize::new(0));
    let hits_handler = hits.clone();
    let app = Router::new().route(
        "/api/v1/users/{did}",
        get(move || {
            let (user, hits) = (user.clone(), hits_handler.clone());
            async move {
                hits.fetch_add(1, Ordering::SeqCst);
                Json(user)
            }
        }),
    );
    (format!("http://{}", serve(app).await), hits)
}

pub(super) fn sumsub_digest(secret: &str, body: &[u8]) -> String {
    let mut mac = Hmac::<Sha256>::new_from_slice(secret.as_bytes()).expect("hmac key");
    mac.update(body);
    hex::encode(mac.finalize().into_bytes())
}

pub(super) fn svix_headers(secret: &str, body: &str) -> [(&'static str, String); 3] {
    let id = "msg_test";
    let timestamp = webhook_sig::current_unix_time().to_string();
    let key = BASE64
        .decode(secret.strip_prefix("whsec_").unwrap_or(secret))
        .expect("base64 secret");
    let mut mac = Hmac::<Sha256>::new_from_slice(&key).expect("hmac key");
    mac.update(format!("{id}.{timestamp}.{body}").as_bytes());
    let signature = BASE64.encode(mac.finalize().into_bytes());
    [
        ("svix-id", id.to_string()),
        ("svix-timestamp", timestamp),
        ("svix-signature", format!("v1,{signature}")),
    ]
}

pub(super) fn green(did: &str, vault: Pubkey) -> String {
    sumsub_review(did, vault, "GREEN")
}

pub(super) fn red(did: &str, vault: Pubkey) -> String {
    sumsub_review(did, vault, "RED")
}

fn sumsub_review(did: &str, vault: Pubkey, answer: &str) -> String {
    json!({
        "type": "applicantReviewed",
        "externalUserId": format!("{did}-{vault}"),
        "reviewResult": { "reviewAnswer": answer },
    })
    .to_string()
}

pub(super) fn linked_account_event(did: &str) -> String {
    json!({ "type": "user.linked_account", "user": { "id": did } }).to_string()
}

fn account(wallet: Pubkey) -> Value {
    json!({ "type": "wallet", "chain_type": "solana", "address": wallet.to_string() })
}

pub(super) fn unlinked_account_event(did: &str, wallet: Pubkey) -> String {
    json!({
        "type": "user.unlinked_account",
        "user": { "id": did },
        "account": account(wallet),
    })
    .to_string()
}
