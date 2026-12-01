use std::fmt;

/// A contract-layer failure, split by who may read it.
///
/// Internal is the default: a bare `String` converts into one, which is what lets `?` keep working
/// unchanged through the builders. [`invalid`](Self::invalid) is the one exception.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ContractError {
    public: Option<String>,
    internal: String,
}

impl ContractError {
    /// The caller's request is wrong. Author-written text, returned to them.
    pub fn invalid(message: impl Into<String>) -> Self {
        let message = message.into();
        Self {
            public: Some(message.clone()),
            internal: message,
        }
    }

    /// What may be shown to the caller, if anything.
    pub fn into_parts(self) -> (Option<String>, String) {
        (self.public, self.internal)
    }
}

impl From<String> for ContractError {
    fn from(internal: String) -> Self {
        Self {
            public: None,
            internal,
        }
    }
}

impl From<solana_common::Error> for ContractError {
    fn from(error: solana_common::Error) -> Self {
        Self::from(error.to_string())
    }
}

impl From<&str> for ContractError {
    fn from(internal: &str) -> Self {
        Self::from(internal.to_string())
    }
}

/// Renders the internal half, so an outer `format!("…: {error}")` still composes — and drops the
/// public half, which is the safe direction.
impl fmt::Display for ContractError {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(&self.internal)
    }
}

/// Pulls Anchor's `Error Message: <text>` out of a transaction error. That text is the program's
/// own and already public on chain; the endpoint and logs around it are not.
pub fn on_chain_reason(rendered: &str) -> Option<String> {
    let after = rendered.split("Error Message:").nth(1)?;
    // The message runs to the next log marker; Anchor puts no delimiter of its own around it.
    let reason = after
        .split(" Program ")
        .next()
        .unwrap_or(after)
        .trim()
        .trim_end_matches(['.', ';']);
    (!reason.is_empty()).then(|| reason.split_whitespace().collect::<Vec<_>>().join(" "))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bare_string_is_internal_only() {
        let error = ContractError::from("read account 9xQ…: connection refused".to_string());
        assert_eq!(error.into_parts().0, None);
    }

    #[test]
    fn invalid_is_shown_to_the_caller() {
        let (public, _) =
            ContractError::invalid("proposalAddress is not a valid Solana pubkey").into_parts();
        assert_eq!(
            public.as_deref(),
            Some("proposalAddress is not a valid Solana pubkey")
        );
    }

    /// The shape a preflight failure actually arrives in — the reason is buried between the
    /// custom-error code and the program logs, and the endpoint is in there too.
    #[test]
    fn extracts_the_anchor_reason_and_nothing_else() {
        let rendered = "send signed curator transaction: RPC response error -32002: \
             Transaction simulation failed: Error processing Instruction 0: custom program error: \
             0x1771 [3 log messages] Error Code: MissingCapability. Error Number: 6001. \
             Error Message: signer does not hold the vault.settle capability. \
             Program log: left: 0 Program 9xQeWvG… consumed 12345 compute units";

        assert_eq!(
            on_chain_reason(rendered).as_deref(),
            Some("signer does not hold the vault.settle capability")
        );
    }

    #[test]
    fn no_reason_in_a_transport_failure() {
        assert_eq!(
            on_chain_reason("read account 9xQ…: error sending request for url (http://rpc:8899)"),
            None
        );
    }
}
