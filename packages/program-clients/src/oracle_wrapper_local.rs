//! Bindings for the `local-mode` oracle_wrapper interface: the same program as
//! [`crate::oracle_wrapper`] plus `initialize_local_mode` and
//! `update_token_price`, which only exist when the program was built with the
//! `local-mode` feature. Use these against a deployment built that way; the
//! deployed program rejects them otherwise.
//!
//! `ID` and the PDA derivations are identical to the production interface, so
//! the helpers live in [`crate::oracle_wrapper`] alone.

use anchor_lang::{self, declare_program};

declare_program!(oracle_wrapper_local);

/// The IDL the bindings above were generated from, verbatim. Compare it
/// against what a deployment actually has to catch a client built for a
/// different interface than the one deployed.
pub const IDL: &str = include_str!("../idls/oracle_wrapper_local.json");

pub use oracle_wrapper_local::*;
