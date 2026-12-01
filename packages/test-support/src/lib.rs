//! Shared helpers for `cargo test` tests across the workspace.

use std::path::Path;

pub use anchor_lang_idl_spec::{
    Idl, IdlInstruction, IdlInstructionAccount, IdlInstructionAccountItem, IdlInstructionAccounts,
};

pub mod assertions;
pub mod svm;
pub mod validator_rpc;
pub use assertions::ResultErrorExt;
pub use validator_rpc::ValidatorRpc;

#[cfg(feature = "oracle_wrapper")]
pub mod oracle_wrapper;
#[cfg(feature = "oracle_wrapper")]
pub mod oracle_wrapper_local;
#[cfg(feature = "rbac")]
pub mod rbac;
#[cfg(feature = "vault")]
pub mod vault;

/// Absolute path to the workspace root.
pub static WORKSPACE_ROOT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../..");

/// Embed a deployed program's `.so` from `target/deploy/` at compile time.
#[macro_export]
macro_rules! include_so {
    ($program:literal) => {
        include_bytes!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../target/deploy/",
            $program,
            ".so"
        ))
    };
}

/// Read and parse a program's IDL from `target/idl/`. Panics with a pointer
/// at `scripts/build-idls.sh` if the file is missing or malformed.
pub fn load_idl(program: &str) -> Idl {
    let path = Path::new(WORKSPACE_ROOT)
        .join("target/idl")
        .join(format!("{program}.json"));
    let bytes = std::fs::read(&path).unwrap_or_else(|e| {
        panic!(
            "read {}: {e} — run scripts/build-idls.sh first",
            path.display()
        )
    });
    serde_json::from_slice(&bytes).expect("parse IDL")
}
