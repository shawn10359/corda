//! Server-side funnel events for PostHog (PROT-3969).
//!
//! Only the Sumsub webhook sees a KYC review's outcome reliably — a rejected
//! investor may never return to the app — so the `kyc_reviewed` event is sent
//! from here, under the investor's Privy DID, the same distinct id the investor
//! app identifies them by. Sending is fire-and-forget: analytics never delays
//! or fails a webhook.
//!
//! R3 staff and QA test accounts are marked `$internal_or_test_user`, which the
//! PostHog project's test-account filter excludes. This has to happen here too:
//! the investor app only marks people who accepted analytics cookies.

use anchor_lang::prelude::Pubkey;
use serde_json::{json, Value};

use crate::{config::PostHogConfig, privy::PrivyApiClient, sumsub::SumsubWebhookPayload};

const KYC_REVIEWED: &str = "kyc_reviewed";

#[derive(Clone)]
pub(crate) struct AnalyticsClient {
    http: reqwest::Client,
    capture_url: String,
    api_key: String,
    /// Looks up whether an applicant is staff or a test account. `None` sends
    /// events unmarked.
    privy: Option<PrivyApiClient>,
}

impl AnalyticsClient {
    pub(crate) fn new(
        config: &PostHogConfig,
        http: reqwest::Client,
        privy: Option<PrivyApiClient>,
    ) -> Self {
        Self {
            http,
            capture_url: format!("{}/i/v0/e/", config.host),
            api_key: config.api_key.clone(),
            privy,
        }
    }

    /// Records a completed review for `did` in the background.
    pub(crate) fn kyc_reviewed(&self, did: &str, vault: &Pubkey, payload: &SumsubWebhookPayload) {
        let mut body = kyc_reviewed_event(&self.api_key, did, vault, payload);
        let did = did.to_owned();
        let client = self.clone();
        tokio::spawn(async move {
            if let Some(privy) = &client.privy {
                match privy.is_internal_user(&did).await {
                    Ok(true) => mark_internal(&mut body),
                    Ok(false) => {}
                    Err(err) => tracing::warn!(
                        %err,
                        "privy lookup failed; kyc_reviewed sent without the internal-user mark"
                    ),
                }
            }
            let result = client
                .http
                .post(&client.capture_url)
                .json(&body)
                .send()
                .await;
            if let Err(err) = result.and_then(reqwest::Response::error_for_status) {
                tracing::warn!(%err, "posthog capture failed; kyc_reviewed not recorded");
            }
        });
    }
}

/// Marks the person as staff or a test account. Only ever set, never cleared.
fn mark_internal(body: &mut Value) {
    body["properties"]["$set"]["$internal_or_test_user"] = json!(true);
}

/// The capture body. Carries no PII: the DID is an opaque id, and Sumsub's
/// reject labels are categories (e.g. `FORBIDDEN_JURISDICTION`), not data.
fn kyc_reviewed_event(
    api_key: &str,
    did: &str,
    vault: &Pubkey,
    payload: &SumsubWebhookPayload,
) -> Value {
    let outcome = payload.outcome();
    json!({
        "api_key": api_key,
        "event": KYC_REVIEWED,
        "distinct_id": did,
        "properties": {
            "outcome": outcome,
            "reject_labels": payload.reject_labels(),
            "level_name": payload.level_name,
            "applicant_type": payload.applicant_type,
            "vault": vault.to_string(),
            "$set": {
                "kyc_outcome": outcome,
                "kyc_level": payload.level_name,
            },
        },
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_rejection_carries_its_labels_and_level_under_the_did() {
        let payload: SumsubWebhookPayload = serde_json::from_str(
            r#"{"type":"applicantReviewed","externalUserId":"did:privy:x-VAULT",
                "levelName":"KYC - Jurisdiction - prod","applicantType":"individual",
                "reviewResult":{"reviewAnswer":"RED","reviewRejectType":"FINAL",
                                "rejectLabels":["FORBIDDEN_JURISDICTION"]}}"#,
        )
        .unwrap();
        let vault = Pubkey::new_unique();
        let event = kyc_reviewed_event("phc_test", "did:privy:x", &vault, &payload);

        assert_eq!(event["event"], "kyc_reviewed");
        assert_eq!(event["distinct_id"], "did:privy:x");
        assert_eq!(event["api_key"], "phc_test");
        let properties = &event["properties"];
        assert_eq!(properties["outcome"], "rejected");
        assert_eq!(
            properties["reject_labels"],
            json!(["FORBIDDEN_JURISDICTION"])
        );
        assert_eq!(properties["level_name"], "KYC - Jurisdiction - prod");
        assert_eq!(properties["vault"], vault.to_string());
        assert_eq!(properties["$set"]["kyc_outcome"], "rejected");
        assert!(properties["$set"].get("$internal_or_test_user").is_none());
    }

    #[test]
    fn an_internal_applicant_is_marked_alongside_the_review() {
        let payload: SumsubWebhookPayload = serde_json::from_str(
            r#"{"type":"applicantReviewed","externalUserId":"did:privy:x-VAULT",
                "reviewResult":{"reviewAnswer":"GREEN"}}"#,
        )
        .unwrap();
        let mut event =
            kyc_reviewed_event("phc_test", "did:privy:x", &Pubkey::new_unique(), &payload);
        mark_internal(&mut event);

        let set = &event["properties"]["$set"];
        assert_eq!(set["$internal_or_test_user"], true);
        assert_eq!(set["kyc_outcome"], "approved");
    }
}
