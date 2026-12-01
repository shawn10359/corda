//! `GET /v1/rewards/points` and `GET /v1/rewards/leaderboard` — proxy to
//! Fuul (`api.fuul.xyz`).
//!
//! The bearer token lives only inside the investor-backend process; the UI talks to
//! these routes and never sees the upstream credentials. When
//! `FUUL_API_KEY` is unset, both routes return 503 with
//! `error: "rewards_unconfigured"` so the UI can degrade to the empty
//! state without guessing.
//!
//! Wire shape is camelCase + the small subset of fields the leaderboard
//! UI cares about; the upstream response carries more (affiliate names,
//! attribution counts) which we drop here so a Fuul schema change doesn't
//! ripple into the UI.

use std::sync::Arc;

use crate::extract::{Json, Query};
use axum::{extract::State, routing::get, Router};
use serde::{Deserialize, Serialize};
use solana_common::json::Base58Pubkey;

use crate::error::InvestorBackendError;
use crate::state::{AppState, FuulClient};

pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route("/rewards/points", get(points_handler))
        .route("/rewards/leaderboard", get(leaderboard_handler))
}

const FUUL_POINTS_PATH: &str = "/api/v1/payouts/leaderboard/points";

#[derive(Debug, Deserialize)]
pub struct PointsQuery {
    pub address: Base58Pubkey,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PointsResponse {
    pub address: String,
    /// Total points the wallet has accrued. Numeric on the wire — Fuul's
    /// totals comfortably fit a JS number for the foreseeable future.
    pub total_amount: u64,
    /// Position in the leaderboard, or `null` if the wallet hasn't earned
    /// any points yet (Fuul returns no row in that case).
    pub rank: Option<u64>,
    pub total_attributions: u64,
    pub calculated_at: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct LeaderboardQuery {
    #[serde(default = "default_page")]
    pub page: u32,
    #[serde(default = "default_page_size")]
    pub page_size: u32,
}

fn default_page() -> u32 {
    1
}
fn default_page_size() -> u32 {
    25
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LeaderboardEntry {
    pub rank: u64,
    pub address: String,
    pub total_amount: u64,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LeaderboardResponse {
    pub entries: Vec<LeaderboardEntry>,
    pub page: u32,
    pub page_size: u32,
    pub total_results: u64,
    pub calculated_at: Option<String>,
}

// ─── Upstream (Fuul) shapes ────────────────────────────────────────────
// Kept private — the only thing that escapes this module is our normalised
// wire shape above.

#[derive(Debug, Deserialize)]
struct FuulPointsEnvelope {
    #[serde(default)]
    results: Vec<FuulPointsRow>,
    #[serde(default)]
    calculated_at: Option<String>,
    #[serde(default)]
    total_results: Option<u64>,
}

#[derive(Debug, Deserialize)]
struct FuulPointsRow {
    address: String,
    #[serde(default)]
    total_amount: u64,
    #[serde(default)]
    rank: Option<u64>,
    #[serde(default)]
    total_attributions: u64,
}

// ─── Handlers ──────────────────────────────────────────────────────────

async fn points_handler(
    State(state): State<Arc<AppState>>,
    Query(query): Query<PointsQuery>,
) -> Result<Json<PointsResponse>, InvestorBackendError> {
    let address = query.address.to_string();
    let fuul = state
        .fuul
        .as_ref()
        .ok_or(InvestorBackendError::RewardsUnconfigured)?;

    let envelope = fetch_fuul_points(
        fuul,
        &[
            ("user_identifier", &address),
            ("user_identifier_type", &"solana_address".to_string()),
        ],
    )
    .await?;

    if let Some(row) = envelope.results.into_iter().next() {
        Ok(Json(PointsResponse {
            address: row.address,
            total_amount: row.total_amount,
            rank: row.rank,
            total_attributions: row.total_attributions,
            calculated_at: envelope.calculated_at,
        }))
    } else {
        Ok(Json(PointsResponse {
            address,
            total_amount: 0,
            rank: None,
            total_attributions: 0,
            calculated_at: envelope.calculated_at,
        }))
    }
}

async fn leaderboard_handler(
    State(state): State<Arc<AppState>>,
    Query(query): Query<LeaderboardQuery>,
) -> Result<Json<LeaderboardResponse>, InvestorBackendError> {
    let fuul = state
        .fuul
        .as_ref()
        .ok_or(InvestorBackendError::RewardsUnconfigured)?;

    // Fuul's leaderboard endpoint accepts page/page_size; we forward the
    // values verbatim and clamp page_size in `Config` defaults rather than
    // silently truncating large requests here.
    let page = query.page.max(1);
    let page_size = query.page_size.clamp(1, 100);

    let envelope = fetch_fuul_points(
        fuul,
        &[
            ("page", &page.to_string()),
            ("page_size", &page_size.to_string()),
        ],
    )
    .await?;

    let total_results = envelope
        .total_results
        .unwrap_or(envelope.results.len() as u64);
    let entries = envelope
        .results
        .into_iter()
        .filter_map(|row| {
            row.rank.map(|rank| LeaderboardEntry {
                rank,
                address: row.address,
                total_amount: row.total_amount,
            })
        })
        .collect();

    Ok(Json(LeaderboardResponse {
        entries,
        page,
        page_size,
        total_results,
        calculated_at: envelope.calculated_at,
    }))
}

async fn fetch_fuul_points(
    fuul: &FuulClient,
    query: &[(&str, &String)],
) -> Result<FuulPointsEnvelope, InvestorBackendError> {
    let url = format!("{}{}", fuul.config.base_url, FUUL_POINTS_PATH);
    let res = fuul
        .http
        .get(&url)
        .bearer_auth(fuul.config.api_key.reveal())
        .header("accept", "application/json")
        .query(query)
        .send()
        .await
        .map_err(|e| InvestorBackendError::RewardsUpstream(format!("send: {e}")))?;

    if !res.status().is_success() {
        let status = res.status();
        // Body intentionally not echoed back to the client (may leak the
        // upstream's internal error wording); log the status here, the
        // tracing layer captures the URL.
        return Err(InvestorBackendError::RewardsUpstream(format!(
            "fuul http {status}"
        )));
    }

    res.json::<FuulPointsEnvelope>()
        .await
        .map_err(|e| InvestorBackendError::RewardsUpstream(format!("decode: {e}")))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn upstream_row_decodes() {
        let raw = r#"{
            "results": [{
                "address": "73fWzDAfUgjYGiBe6XWC3fLD8rGzgDooZhTnvUS1WMos",
                "total_amount": 220150,
                "rank": 6,
                "total_attributions": 12
            }],
            "calculated_at": "2026-06-04T12:00:00Z"
        }"#;
        let env: FuulPointsEnvelope = serde_json::from_str(raw).unwrap();
        assert_eq!(env.results.len(), 1);
        assert_eq!(env.results[0].total_amount, 220150);
        assert_eq!(env.results[0].rank, Some(6));
    }

    #[test]
    fn upstream_empty_results_decodes() {
        // Fuul omits `results` entirely when the wallet has no points.
        let raw = r#"{ "calculated_at": "2026-06-04T12:00:00Z" }"#;
        let env: FuulPointsEnvelope = serde_json::from_str(raw).unwrap();
        assert!(env.results.is_empty());
    }

    #[test]
    fn leaderboard_query_defaults_match_ui() {
        // Defaults are wired through `#[serde(default = ...)]` on the
        // query struct; assert the helpers themselves so the wire defaults
        // stay aligned with the UI's mock paginator (page 1, 25 rows).
        assert_eq!(default_page(), 1);
        assert_eq!(default_page_size(), 25);
    }
}
