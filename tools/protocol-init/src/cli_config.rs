//! The endpoint, when the caller did not name one.
//!
//! The steps that run on a build agent are driven by a machine whose Solana CLI is
//! already pointed at the Solana cluster being deployed to, and on devnet that endpoint
//! carries an api key. Reading it from there rather than taking it as an argument
//! keeps the key off every command line, and so out of every build log.
//!
//! Shelling out rather than using `solana-cli-config`, which reads the same file: that
//! crate depends non-optionally on `solana-clap-utils`, so it brings clap 2 alongside the
//! workspace's clap 4, the USB libraries behind Ledger support, and a second major of the
//! core Solana types. Around 58 extra crates to replace the call below.

use std::process::Command;

use crate::error::{Error, Result};

/// `rpc_url` when the caller gave one, and the Solana CLI's configured endpoint
/// otherwise.
pub fn resolve(rpc_url: Option<String>) -> Result<String> {
    if let Some(url) = rpc_url {
        return Ok(url);
    }
    let output = Command::new("solana")
        .args(["config", "get", "json_rpc_url"])
        .output()
        .map_err(|e| {
            Error::precondition(format!(
                "no --rpc-url given and the Solana CLI could not be run to find one: {e}"
            ))
        })?;
    if !output.status.success() {
        return Err(Error::precondition(format!(
            "no --rpc-url given and `solana config get json_rpc_url` failed: {}",
            String::from_utf8_lossy(&output.stderr).trim()
        )));
    }
    // One "RPC URL: <url>" line, which is what the shell callers parse with sed too.
    let stdout = String::from_utf8_lossy(&output.stdout);
    let url = stdout
        .lines()
        .find_map(|line| line.strip_prefix("RPC URL:"))
        .map(str::trim)
        .filter(|url| !url.is_empty())
        .ok_or_else(|| {
            Error::precondition(
                "no --rpc-url given and the Solana CLI has no configured RPC URL".to_owned(),
            )
        })?;
    Ok(url.to_owned())
}
