//! `GET /v1/healthz`
//!
//! Liveness probe — returns 200 with a small JSON payload as soon as the
//! process is serving traffic. Deliberately does not touch the RPC client
//! or the signer; that's the readiness probe story (`/v1/readyz`, future
//! work). We want this endpoint to keep responding even when the RPC
//! upstream is down so the load balancer doesn't shoot the investor-backend instead
//! of routing around the bad RPC.

use std::sync::Arc;

use axum::{routing::get, Json, Router};
use bff_core::BUILD_VERSION;
use serde::Serialize;

use crate::state::AppState;

/// How this build produces compliance attestations, decided at compile time: a
/// default build always uses the gateway; the dev-only `test-signer` feature
/// signs locally. Surfaced on healthz so an operator can confirm at a glance
/// that a deployed backend is the gateway-only build and not an accidental
/// `test-signer` image.
#[cfg(not(feature = "test-signer"))]
const ATTESTATION_MODE: &str = "gateway";
#[cfg(feature = "test-signer")]
const ATTESTATION_MODE: &str = "test-signer";

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct HealthResponse {
    pub status: &'static str,
    pub service: &'static str,
    pub version: &'static str,
    /// `"gateway"` in every shipped build; `"test-signer"` only in the dev-only
    /// local-signing build.
    pub attestation_mode: &'static str,
}

pub fn router() -> Router<Arc<AppState>> {
    Router::new().route("/healthz", get(handler))
}

async fn handler() -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        service: "investor-backend",
        version: BUILD_VERSION,
        attestation_mode: ATTESTATION_MODE,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn response_serialises_with_attestation_mode() {
        let serialised = serde_json::to_value(HealthResponse {
            status: "ok",
            service: "investor-backend",
            version: "test-version",
            attestation_mode: "gateway",
        })
        .unwrap();
        assert_eq!(
            serialised,
            serde_json::json!({
                "status": "ok",
                "service": "investor-backend",
                "version": "test-version",
                "attestationMode": "gateway"
            })
        );
    }

    /// The mode reflects the build: default is gateway-only, so a shipped image
    /// can be confirmed via healthz.
    #[test]
    fn attestation_mode_matches_build() {
        #[cfg(not(feature = "test-signer"))]
        assert_eq!(ATTESTATION_MODE, "gateway");
        #[cfg(feature = "test-signer")]
        assert_eq!(ATTESTATION_MODE, "test-signer");
    }
}
