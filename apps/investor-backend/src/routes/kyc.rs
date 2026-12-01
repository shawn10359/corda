//! `POST /v1/kyc/subject-type` — record whether the authenticated Privy user verifies as an
//! individual or as a legal entity (Sumsub KYB); the DID comes from the verified token.

use std::sync::Arc;

use axum::{extract::State, http::HeaderMap, routing::post, Router};
use investor_records::KycSubjectType;
use serde::{Deserialize, Serialize};

use super::agreements::authenticate;
use crate::error::InvestorBackendError;
use crate::extract::Json;
use crate::state::AppState;

pub fn router() -> Router<Arc<AppState>> {
    Router::new().route("/kyc/subject-type", post(subject_type_handler))
}

#[derive(Debug, Deserialize)]
pub struct SubjectTypeRequest {
    #[serde(rename = "subjectType", alias = "subject_type")]
    pub subject_type: KycSubjectType,
}

#[derive(Debug, Serialize)]
pub struct SubjectTypeResponse {
    pub ok: bool,
    #[serde(rename = "kycSubjectType")]
    pub kyc_subject_type: KycSubjectType,
}

async fn subject_type_handler(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    Json(req): Json<SubjectTypeRequest>,
) -> Result<Json<SubjectTypeResponse>, InvestorBackendError> {
    let privy = state
        .privy
        .as_ref()
        .ok_or(InvestorBackendError::PrivyUnconfigured)?;

    let subject_type = req.subject_type;
    let did = authenticate(privy, &headers).await?;
    state
        .records
        .set_kyc_subject_type(&did, subject_type)
        .await?;

    Ok(Json(SubjectTypeResponse {
        ok: true,
        kyc_subject_type: subject_type,
    }))
}
