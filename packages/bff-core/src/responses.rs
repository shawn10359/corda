use serde::{Deserialize, Serialize};

/// The error body a BFF sends. Every field is fixed text or an opaque handle — a caught error's
/// `Display`, an upstream body, a path or a URL all reach the log instead.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct ApiErrorResponse {
    pub status: String,
    /// Fixed and enumerable, so a caller need not match free-form text.
    pub code: String,
    pub message: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<String>,
    /// Ties this response to its log line. See `bff_core::ErrorId`.
    #[serde(rename = "errorId")]
    pub error_id: String,
}
