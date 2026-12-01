//! A client for the DFNS API calls the workspace uses: listing wallets and requesting
//! signatures.
//!
//! Every call carries an access token (personal or service account), and calls that change state
//! are also signed with that token's credential key.

mod types;
mod user_action;

use std::time::Duration;

use reqwest::header::CONTENT_TYPE;
use reqwest::{Method, StatusCode};
use serde::de::DeserializeOwned;
use serde::Serialize;

pub use types::{
    BlockchainKind, SignatureRequest, SignatureRequestBody, SignatureStatus, SigningKey, Wallet,
};
pub use user_action::CredentialKey;
use user_action::{Challenge, ChallengeRequest, SignedChallenge, UserActionToken};

const API_URL: &str = "https://api.dfns.io";
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
/// DFNS rejects requests without a user agent, and reqwest doesn't send one by default.
const USER_AGENT: &str = concat!("dfns-client/", env!("CARGO_PKG_VERSION"));
const WALLET_PAGE_SIZE: u32 = 100;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error("{method} {path}: {}", chain(source))]
    Transport {
        method: Method,
        path: String,
        #[source]
        source: reqwest::Error,
    },
    #[error("{method} {path}: DFNS answered {status}: {body}")]
    Api {
        method: Method,
        path: String,
        status: StatusCode,
        body: String,
    },
    #[error("{path}: request body does not encode: {source}")]
    Encode {
        path: String,
        #[source]
        source: serde_json::Error,
    },
    #[error("{method} {path}: response does not decode: {source}")]
    Decode {
        method: Method,
        path: String,
        #[source]
        source: serde_json::Error,
    },
    #[error("DFNS offered no Key credential to sign the user action with")]
    NoKeyCredential,
    #[error("credential key: {0}")]
    CredentialKey(String),
    #[error("{0}")]
    Config(String),
    #[error("the transaction does not encode: {0}")]
    EncodeTransaction(#[source] wincode::WriteError),
    #[error("DFNS reports it signed but returned no transaction")]
    NoSignedTransaction,
    #[error("DFNS returned a transaction that does not decode: {0}")]
    DecodeTransaction(#[source] wincode::ReadError),
}

impl Error {
    /// Whether DFNS answered that what was asked for doesn't exist.
    pub fn is_not_found(&self) -> bool {
        matches!(self, Error::Api { status, .. } if *status == StatusCode::NOT_FOUND)
    }

    /// Whether the same call may succeed later: a failed connection, rate limiting or a DFNS
    /// server error. Anything else, such as an expired token, fails the same way every time.
    pub fn is_transient(&self) -> bool {
        match self {
            Error::Transport { .. } => true,
            Error::Api { status, .. } => {
                *status == StatusCode::TOO_MANY_REQUESTS || status.is_server_error()
            }
            _ => false,
        }
    }
}

pub type Result<T> = std::result::Result<T, Error>;

pub struct DfnsClient {
    http: reqwest::Client,
    api_url: String,
    token: String,
    credential_key: CredentialKey,
}

impl DfnsClient {
    pub fn new(token: String, credential_key: CredentialKey) -> Result<Self> {
        Self::with_api_url(API_URL, token, credential_key)
    }

    /// For tests against a local server.
    #[doc(hidden)]
    pub fn with_api_url(
        api_url: &str,
        token: String,
        credential_key: CredentialKey,
    ) -> Result<Self> {
        let http = reqwest::Client::builder()
            .timeout(REQUEST_TIMEOUT)
            .user_agent(USER_AGENT)
            .build()
            .map_err(|e| Error::Config(format!("build HTTP client: {e}")))?;
        Ok(DfnsClient {
            http,
            api_url: api_url.trim_end_matches('/').to_owned(),
            token,
            credential_key,
        })
    }

    /// Every wallet in the token's organization.
    pub async fn list_wallets(&self) -> Result<Vec<Wallet>> {
        let mut wallets = Vec::new();
        let mut query = vec![("limit", WALLET_PAGE_SIZE.to_string())];
        loop {
            let page: types::WalletPage = self
                .send(Method::GET, "/wallets", &query, None, None)
                .await?;
            wallets.extend(page.items);
            match page.next_page_token {
                Some(token) => {
                    query.truncate(1);
                    query.push(("paginationToken", token));
                }
                None => return Ok(wallets),
            }
        }
    }

    /// Ask `key_id` to sign. The request comes back `Signed` only if no policy needs approval.
    pub async fn generate_signature(
        &self,
        key_id: &str,
        body: &SignatureRequestBody,
    ) -> Result<SignatureRequest> {
        self.post_signed(&format!("/keys/{key_id}/signatures"), body)
            .await
    }

    pub async fn get_signature(
        &self,
        key_id: &str,
        signature_id: &str,
    ) -> Result<SignatureRequest> {
        let path = format!("/keys/{key_id}/signatures/{signature_id}");
        self.send(Method::GET, &path, &[], None, None).await
    }

    async fn post_signed<B: Serialize, R: DeserializeOwned>(
        &self,
        path: &str,
        body: &B,
    ) -> Result<R> {
        let payload = encode(path, body)?;
        let user_action = self.user_action(&Method::POST, path, &payload).await?;
        self.send(Method::POST, path, &[], Some(payload), Some(&user_action))
            .await
    }

    async fn user_action(&self, method: &Method, path: &str, payload: &str) -> Result<String> {
        let challenge: Challenge = self
            .send_json(
                "/auth/action/init",
                &ChallengeRequest {
                    user_action_payload: payload,
                    user_action_http_method: method.as_str(),
                    user_action_http_path: path,
                    user_action_server_kind: "Api",
                },
            )
            .await?;
        let token: UserActionToken = self
            .send_json(
                "/auth/action",
                &SignedChallenge {
                    challenge_identifier: &challenge.challenge_identifier,
                    first_factor: self.credential_key.sign(&challenge)?,
                },
            )
            .await?;
        Ok(token.user_action)
    }

    async fn send_json<B: Serialize, R: DeserializeOwned>(
        &self,
        path: &str,
        body: &B,
    ) -> Result<R> {
        self.send(Method::POST, path, &[], Some(encode(path, body)?), None)
            .await
    }

    async fn send<R: DeserializeOwned>(
        &self,
        method: Method,
        path: &str,
        query: &[(&str, String)],
        body: Option<String>,
        user_action: Option<&str>,
    ) -> Result<R> {
        let mut request = self
            .http
            .request(method.clone(), format!("{}{path}", self.api_url))
            .query(query)
            .bearer_auth(&self.token);
        if let Some(body) = body {
            request = request.header(CONTENT_TYPE, "application/json").body(body);
        }
        if let Some(user_action) = user_action {
            request = request.header("X-DFNS-USERACTION", user_action);
        }
        let transport = |source| Error::Transport {
            method: method.clone(),
            path: path.to_owned(),
            source,
        };
        let response = request.send().await.map_err(transport)?;
        let status = response.status();
        let bytes = response.bytes().await.map_err(transport)?;
        if !status.is_success() {
            return Err(Error::Api {
                method,
                path: path.to_owned(),
                status,
                body: String::from_utf8_lossy(&bytes).into_owned(),
            });
        }
        serde_json::from_slice(&bytes).map_err(|source| Error::Decode {
            method,
            path: path.to_owned(),
            source,
        })
    }
}

fn encode<B: Serialize>(path: &str, body: &B) -> Result<String> {
    serde_json::to_string(body).map_err(|source| Error::Encode {
        path: path.to_owned(),
        source,
    })
}

/// `error` and all its causes, since reqwest's message leaves the cause out.
fn chain(error: &(dyn std::error::Error + 'static)) -> String {
    let mut rendered = error.to_string();
    let mut source = error.source();
    while let Some(cause) = source {
        rendered.push_str(": ");
        rendered.push_str(&cause.to_string());
        source = cause.source();
    }
    rendered
}
