//! `GET /v1/config`
//!
//! Public, browser-safe configuration for corda-rr. Secrets stay server-side;
//! this only exposes values that must reach the browser, such as the Privy app
//! id used to initialise the Privy SDK.

use std::sync::Arc;

use axum::{extract::State, routing::get, Json, Router};
use serde::Serialize;

use crate::state::AppState;

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PublicConfigResponse {
    pub privy: PublicPrivyConfig,
}

#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct PublicPrivyConfig {
    pub enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub app_id: Option<String>,
}

pub fn router() -> Router<Arc<AppState>> {
    Router::new().route("/config", get(handler))
}

async fn handler(State(state): State<Arc<AppState>>) -> Json<PublicConfigResponse> {
    Json(response(&state))
}

fn response(state: &AppState) -> PublicConfigResponse {
    let app_id = state
        .privy
        .as_ref()
        .map(|privy| privy.config.app_id.clone());
    PublicConfigResponse {
        privy: PublicPrivyConfig {
            enabled: app_id.is_some(),
            app_id,
        },
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn response_serialises_without_app_id_when_privy_disabled() {
        let serialised = serde_json::to_value(PublicConfigResponse {
            privy: PublicPrivyConfig {
                enabled: false,
                app_id: None,
            },
        })
        .unwrap();
        assert_eq!(
            serialised,
            serde_json::json!({
                "privy": {
                    "enabled": false
                }
            })
        );
    }

    #[test]
    fn response_serialises_public_privy_app_id() {
        let serialised = serde_json::to_value(PublicConfigResponse {
            privy: PublicPrivyConfig {
                enabled: true,
                app_id: Some("test-app-id".to_string()),
            },
        })
        .unwrap();
        assert_eq!(
            serialised,
            serde_json::json!({
                "privy": {
                    "enabled": true,
                    "appId": "test-app-id"
                }
            })
        );
    }
}
