//! `GET /v1/auth/me` — the authenticated Privy user's investor record: terms, KYC subject type
//! and active vault access. A read never creates an investor row.

use std::sync::Arc;

use axum::{extract::State, http::HeaderMap, routing::get, Router};
use investor_records::{Did, KycSubjectType, SolanaPubkey};
use serde::Serialize;

use super::agreements::{authenticate, TermsResponse};
use crate::{error::InvestorBackendError, extract::Json, state::AppState};

pub fn router() -> Router<Arc<AppState>> {
    Router::new().route("/auth/me", get(handler))
}

/// Lockstep with corda-rr's `InvestorProfile` (src/lib/investor-records.ts).
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MeResponse {
    pub did: Did,
    pub terms: Option<TermsResponse>,
    pub kyc_subject_type: Option<KycSubjectType>,
    pub whitelisted_vaults: Vec<SolanaPubkey>,
}

async fn handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
) -> Result<Json<MeResponse>, InvestorBackendError> {
    let privy = state
        .privy
        .as_ref()
        .ok_or(InvestorBackendError::PrivyUnconfigured)?;
    let did = authenticate(privy, &headers).await?;
    let profile = state.records.investor_profile(&did).await?;
    Ok(Json(MeResponse {
        did,
        terms: profile.terms.map(TermsResponse::from),
        kyc_subject_type: profile.kyc_subject_type,
        whitelisted_vaults: profile.active_vaults,
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use time::OffsetDateTime;

    #[test]
    fn response_serialises_nulls_and_camel_case() {
        let empty = serde_json::to_value(MeResponse {
            did: Did::parse("did:privy:x").unwrap(),
            terms: None,
            kyc_subject_type: None,
            whitelisted_vaults: vec![],
        })
        .unwrap();
        assert_eq!(
            empty,
            json!({"did":"did:privy:x","terms":null,"kycSubjectType":null,"whitelistedVaults":[]})
        );

        let full = serde_json::to_value(MeResponse {
            did: Did::parse("did:privy:x").unwrap(),
            terms: Some(TermsResponse {
                version: "2.0".into(),
                accepted_at: OffsetDateTime::from_unix_timestamp(1_794_312_000).unwrap(),
            }),
            kyc_subject_type: Some(KycSubjectType::Company),
            whitelisted_vaults: vec![SolanaPubkey::parse(
                "73fWzDAfUgjYGiBe6XWC3fLD8rGzgDooZhTnvUS1WMos",
            )
            .unwrap()],
        })
        .unwrap();
        assert_eq!(full["terms"]["version"], "2.0");
        assert_eq!(full["terms"]["acceptedAt"], "2026-11-10T12:00:00Z");
        assert_eq!(full["kycSubjectType"], "company");
        assert_eq!(
            full["whitelistedVaults"],
            json!(["73fWzDAfUgjYGiBe6XWC3fLD8rGzgDooZhTnvUS1WMos"])
        );
    }
}
