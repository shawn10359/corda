//! The Solana CLI's own config, as `solana config get` shows it.

pub use solana_cli_config::Config;
use solana_cli_config::CONFIG_FILE;

/// The Solana CLI's config, or its defaults when the file is missing or unreadable.
pub fn load() -> Config {
    CONFIG_FILE
        .as_ref()
        .and_then(|path| Config::load(path).ok())
        .unwrap_or_default()
}

/// `rpc_url`, or the Solana CLI's configured RPC URL when it is `None`.
pub fn resolve_rpc_url(rpc_url: Option<String>) -> String {
    rpc_url.unwrap_or_else(|| load().json_rpc_url)
}
