//! Sumsub webhook payload types.
//!
//! Decodes the `applicantReviewed` event body. The webhook is trusted via its
//! HMAC signature (see `webhook_sig`); the review answer in the signed body is
//! authoritative, so no Sumsub REST call is needed.

use serde::Deserialize;

const REVIEW_ANSWER_APPROVED: &str = "GREEN";
const REJECT_TYPE_RETRY: &str = "RETRY";
const EVENT_APPLICANT_REVIEWED: &str = "applicantReviewed";

/// Decoded Sumsub webhook body. Only the fields the whitelisting flow needs are
/// modeled; unknown fields are ignored.
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SumsubWebhookPayload {
    #[serde(rename = "type")]
    pub event_type: String,
    #[serde(default)]
    pub external_user_id: Option<String>,
    #[serde(default)]
    pub review_result: Option<SumsubReviewResult>,
    /// `individual` or `company`. Logged only — the externalUserId decides
    /// what a review whitelists, and a business is whitelisted like a person.
    #[serde(default)]
    pub applicant_type: Option<String>,
    /// Reported to analytics only.
    #[serde(default)]
    pub level_name: Option<String>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SumsubReviewResult {
    #[serde(default)]
    pub review_answer: Option<String>,
    /// `FINAL` or `RETRY` on a RED answer. Reported to analytics only.
    #[serde(default)]
    pub review_reject_type: Option<String>,
    /// Why a review failed, as Sumsub categories. Reported to analytics only.
    #[serde(default)]
    pub reject_labels: Vec<String>,
}

impl SumsubWebhookPayload {
    /// True when this is a completed review whose answer is a KYC pass.
    pub(crate) fn is_approval(&self) -> bool {
        self.review_answer() == Some(REVIEW_ANSWER_APPROVED)
    }

    /// True when a completed review came back as anything other than a pass.
    ///
    /// Matched on "not GREEN" rather than a list of rejection answers: a
    /// re-review that downgrades an applicant has to revoke whatever answer
    /// Sumsub uses for it, and an answer we do not recognise is safer treated
    /// as a revocation than as a pass.
    pub(crate) fn is_revocation(&self) -> bool {
        matches!(self.review_answer(), Some(answer) if answer != REVIEW_ANSWER_APPROVED)
    }

    /// The review's outcome as the investor app names it (`kyc-status.ts`):
    /// a RED answer is final unless Sumsub asks for a retry.
    pub(crate) fn outcome(&self) -> &'static str {
        if self.is_approval() {
            return "approved";
        }
        let reject_type = self
            .review_result
            .as_ref()
            .and_then(|result| result.review_reject_type.as_deref());
        if reject_type == Some(REJECT_TYPE_RETRY) {
            "resubmission_required"
        } else {
            "rejected"
        }
    }

    pub(crate) fn reject_labels(&self) -> &[String] {
        self.review_result
            .as_ref()
            .map_or(&[], |result| result.reject_labels.as_slice())
    }

    /// The answer on a completed review, and only on a completed review — an
    /// applicant moving back to pending carries no answer and changes nothing.
    pub(crate) fn review_answer(&self) -> Option<&str> {
        if self.event_type != EVENT_APPLICANT_REVIEWED {
            return None;
        }
        self.review_result
            .as_ref()
            .and_then(|result| result.review_answer.as_deref())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn is_approval_only_for_green_reviewed() {
        let approved: SumsubWebhookPayload = serde_json::from_str(
            r#"{"type":"applicantReviewed","externalUserId":"did:privy:x-VAULT","reviewResult":{"reviewAnswer":"GREEN"}}"#,
        )
        .unwrap();
        assert!(approved.is_approval());
        assert_eq!(
            approved.external_user_id.as_deref(),
            Some("did:privy:x-VAULT")
        );

        let rejected: SumsubWebhookPayload = serde_json::from_str(
            r#"{"type":"applicantReviewed","reviewResult":{"reviewAnswer":"RED"}}"#,
        )
        .unwrap();
        assert!(!rejected.is_approval());

        let pending: SumsubWebhookPayload =
            serde_json::from_str(r#"{"type":"applicantPending"}"#).unwrap();
        assert!(!pending.is_approval());
    }

    #[test]
    fn is_revocation_for_any_completed_review_that_is_not_green() {
        for answer in ["RED", "ORANGE", "YELLOW"] {
            let payload: SumsubWebhookPayload = serde_json::from_str(&format!(
                r#"{{"type":"applicantReviewed","externalUserId":"did:privy:x-VAULT","reviewResult":{{"reviewAnswer":"{answer}"}}}}"#
            ))
            .unwrap();
            assert!(payload.is_revocation(), "{answer} should revoke");
            assert!(!payload.is_approval(), "{answer} should not approve");
        }
    }

    #[test]
    fn outcome_tells_a_retry_from_a_final_rejection() {
        for (answer, reject_type, outcome) in [
            ("GREEN", "", "approved"),
            ("RED", "RETRY", "resubmission_required"),
            ("RED", "FINAL", "rejected"),
        ] {
            let payload: SumsubWebhookPayload = serde_json::from_str(&format!(
                r#"{{"type":"applicantReviewed","reviewResult":{{"reviewAnswer":"{answer}","reviewRejectType":"{reject_type}"}}}}"#
            ))
            .unwrap();
            assert_eq!(payload.outcome(), outcome, "{answer}/{reject_type}");
        }
    }

    #[test]
    fn a_pass_never_revokes() {
        let approved: SumsubWebhookPayload = serde_json::from_str(
            r#"{"type":"applicantReviewed","reviewResult":{"reviewAnswer":"GREEN"}}"#,
        )
        .unwrap();
        assert!(!approved.is_revocation());
    }

    #[test]
    fn an_incomplete_review_neither_approves_nor_revokes() {
        // No answer yet, and events other than a completed review, must leave
        // an existing whitelist entry alone — a re-review in progress is not a
        // rejection.
        for raw in [
            r#"{"type":"applicantReviewed"}"#,
            r#"{"type":"applicantPending","reviewResult":{"reviewAnswer":"RED"}}"#,
            r#"{"type":"applicantCreated"}"#,
        ] {
            let payload: SumsubWebhookPayload = serde_json::from_str(raw).unwrap();
            assert!(!payload.is_revocation(), "{raw} should not revoke");
            assert!(!payload.is_approval(), "{raw} should not approve");
        }
    }
}
