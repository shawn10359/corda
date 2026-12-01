//! Assertion helpers shared across program test suites.

use regex::Regex;
use std::fmt::Debug;

pub trait ResultErrorExt<T> {
    fn expect_error<E: Debug>(self, expected: E);
}

impl<T> ResultErrorExt<T> for Result<T, String> {
    /// Assert that a fallible call returned an `Err` whose stringified form
    /// contains the `Debug` rendering of `expected` as a discrete word. Lets tests write
    /// `result.expect_error(VaultError::VaultFrozen)`.
    fn expect_error<E: Debug>(self, expected: E) {
        let err = self.err().expect("expected an Err but got Ok");
        let expected_name = format!("{expected:?}");
        let pattern = format!(r"\b{}\b", regex::escape(&expected_name));
        let matcher = Regex::new(&pattern).expect("regex compiles");
        assert!(
            matcher.is_match(&err),
            "expected `{expected_name}` token in error, got: {err}"
        );
    }
}
