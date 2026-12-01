use std::fmt;

use rand::RngExt;

/// Ties a generic error response back to the log line carrying the real cause.
///
/// Random rather than derived from anything, so it says nothing about the failure, who asked, or
/// how many the service has served. Sixteen hex digits, the same shape the Kotlin and TypeScript
/// services emit, so one grep pattern finds an id from any of them.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct ErrorId(u64);

impl ErrorId {
    /// A fresh id. Cheap enough to mint on every error.
    pub fn new() -> Self {
        Self(rand::rng().random())
    }
}

impl Default for ErrorId {
    fn default() -> Self {
        Self::new()
    }
}

impl fmt::Display for ErrorId {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "{:016x}", self.0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashSet;

    #[test]
    fn ids_do_not_repeat() {
        let ids: HashSet<_> = (0..10_000).map(|_| ErrorId::new()).collect();
        assert_eq!(ids.len(), 10_000);
    }

    #[test]
    fn renders_as_sixteen_hex_digits() {
        let rendered = ErrorId::new().to_string();
        assert_eq!(rendered.len(), 16);
        assert!(rendered
            .chars()
            .all(|character| character.is_ascii_hexdigit()));
    }
}
