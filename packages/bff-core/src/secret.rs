use std::fmt;

/// What a redacted value renders as. The same string the hand-written `Debug` impls used before
/// this type existed.
const REDACTED: &str = "<redacted>";

/// A configuration value that must not reach a log.
///
/// [`reveal`](Self::reveal) is the only way to the plaintext, which makes every use of it a
/// deliberate line of code.
///
/// Mirrors `com.r3.protocol.shared.Secret` on the JVM side, which renders `***`.
#[derive(Clone)]
pub struct Secret(String);

impl Secret {
    pub fn new(value: impl Into<String>) -> Self {
        Self(value.into())
    }

    /// The plaintext. Every call is somewhere the value can escape, so keep them few and as close
    /// as possible to what actually needs it.
    pub fn reveal(&self) -> &str {
        &self.0
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(REDACTED)
    }
}

impl fmt::Display for Secret {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        formatter.write_str(REDACTED)
    }
}

impl From<String> for Secret {
    fn from(value: String) -> Self {
        Self(value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // Both fields are read only through the derived `Debug`, which is the thing under test.
    #[derive(Debug)]
    #[allow(dead_code)]
    struct Holder {
        name: &'static str,
        credential: Secret,
    }

    #[test]
    fn debug_and_display_redact() {
        let secret = Secret::new("api-key=deadbeef");
        assert_eq!(format!("{secret:?}"), REDACTED);
        assert_eq!(format!("{secret}"), REDACTED);
        assert_eq!(secret.reveal(), "api-key=deadbeef");
    }

    /// The point of the type: a derived `Debug` on the holder is enough.
    #[test]
    fn a_derived_debug_on_the_holder_does_not_leak() {
        let rendered = format!(
            "{:?}",
            Holder {
                name: "privy",
                credential: Secret::new("deadbeef"),
            }
        );
        assert!(!rendered.contains("deadbeef"), "{rendered}");
        assert!(rendered.contains("privy"), "{rendered}");
    }
}
