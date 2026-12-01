//! Minimal client for the investor-gateway address-screening endpoint.
//!
//! The gateway owns the Hypernative integration; the curator backend never
//! talks to Hypernative directly. Before whitelisting a wallet on-chain it POSTs
//! the address to the gateway's `POST /api/screening`, which runs the same
//! Hypernative reputation check used on the deposit/redemption attestation path,
//! and returns whether the address is allowed. Configured via
//! `CURATOR_SCREENING_GATEWAY_URL`; when unset there is no client and callers
//! whitelist without screening.

use anchor_lang::prelude::Pubkey;
use serde::{Deserialize, Serialize};

#[derive(Clone)]
pub(crate) struct ScreeningClient {
    http: reqwest::Client,
    /// Investor-gateway base URL (no trailing slash); `/api/screening` is appended.
    base_url: String,
}

#[derive(Serialize)]
struct ScreeningRequest<'a> {
    address: &'a str,
}

/// Subset of the gateway's `ScreeningResponse` the whitelist path needs.
#[derive(Debug, Deserialize)]
pub(crate) struct ScreeningVerdict {
    #[serde(default)]
    pub allowed: bool,
    #[serde(default)]
    pub recommendation: Option<String>,
    #[serde(default)]
    pub severity: Option<String>,
}

impl ScreeningClient {
    pub(crate) fn new(base_url: String, http: reqwest::Client) -> Self {
        Self {
            http,
            base_url: base_url.trim_end_matches('/').to_string(),
        }
    }

    /// Screen `address` via the gateway. `Ok` carries the gateway's verdict;
    /// `Err` signals a transport/HTTP/decode failure — the caller decides whether
    /// that blocks (retry) or is tolerated, rather than being read as "allowed".
    pub(crate) async fn screen(&self, address: &Pubkey) -> Result<ScreeningVerdict, String> {
        let url = format!("{}/api/screening", self.base_url);
        let response = self
            .http
            .post(&url)
            .json(&ScreeningRequest {
                address: &address.to_string(),
            })
            .send()
            .await
            .map_err(|err| format!("screening request failed: {err}"))?;

        let status = response.status();
        if !status.is_success() {
            let body = response.text().await.unwrap_or_default();
            return Err(format!("screening returned {status}: {body}"));
        }
        response
            .json::<ScreeningVerdict>()
            .await
            .map_err(|err| format!("decode screening response: {err}"))
    }
}
