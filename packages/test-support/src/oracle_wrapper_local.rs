//! Bindings for the `local-mode` oracle_wrapper interface: the same program as
//! [`crate::oracle_wrapper`] plus `initialize_local_mode` and
//! `update_token_price`, which only exist when the program was built with the
//! `local-mode` feature. Test harnesses that set a vToken price go through
//! these; `ID` and the PDA derivations are shared with the production
//! interface, so the helpers live in [`crate::oracle_wrapper`] alone.

pub use program_clients::oracle_wrapper_local::*;
