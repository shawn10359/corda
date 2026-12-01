//! Static checks on protocol-program source. Each rule encodes a convention
//! that is necessary for safe operation but isn't expressible in Anchor's type
//! system.

use std::fs;
use std::path::PathBuf;

use walkdir::WalkDir;

const PROGRAMS_ROOT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/../../programs");

/// Anchor's `init` CPIs into `system_program::create_account`, which only
/// accepts a payer that's both a signer and owned by the System Program —
/// i.e., a wallet keypair. Admin signers are authorization identities, while
/// the payer is a SOL/fee holder; they must remain independent.
///
/// Tests often reuse a wallet for both roles, so the bug only shows in
/// production; this static check catches it at PR time across every program.
///
/// Not foolproof however: literal substring match. Misses non-standard spacing
/// and macro-generated constraints.
#[test]
fn payer_is_never_an_admin_signer() {
    let programs_root = PathBuf::from(PROGRAMS_ROOT);
    for program in fs::read_dir(programs_root).unwrap().filter_map(Result::ok) {
        let root = program.path().join("src");
        if !root.is_dir() {
            continue;
        }
        for entry in WalkDir::new(&root)
            .into_iter()
            .filter_map(Result::ok)
            .filter(|e| e.path().extension().is_some_and(|x| x == "rs"))
        {
            let relative_path = entry
                .path()
                .strip_prefix(&root)
                .unwrap()
                .to_string_lossy()
                .replace('\\', "/");
            let text = fs::read_to_string(entry.path()).unwrap();
            for (i, line) in text.lines().enumerate() {
                if line.trim_start().starts_with("//") {
                    continue;
                }
                for forbidden in [
                    "payer = authority",
                    "payer = admin",
                    "payer = upgrade_authority",
                    "payer = bootstrap_authority",
                    "payer = signer",
                ] {
                    assert!(
                        !line.contains(forbidden),
                        "`{forbidden}` is forbidden ({relative_path}:{}): use a separate `payer: Signer<'info>` field.",
                        i + 1,
                    );
                }
            }
        }
    }
}
