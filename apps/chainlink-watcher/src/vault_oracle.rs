use anchor_lang::prelude::Pubkey;
use chainlink_streams::StreamCache;
use clap::ValueEnum;
use program_clients::{vault::accounts::Vault, ZeroCopyAccountExt};
use solana_rpc_client::rpc_client::RpcClient;

use crate::errors::WatcherError;

/// Which of the vault's two prices a watcher keeps fresh.
#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
pub enum Oracle {
    Vtoken,
    Stablecoin,
}

/// Reads the oracle wrapper configured on `vault` for `oracle`, as a stream cache.
pub fn read_stream_cache(
    rpc: &RpcClient,
    vault: Pubkey,
    oracle: Oracle,
) -> Result<StreamCache, WatcherError> {
    let address = wrapper_config_of(rpc, vault, oracle)?;
    StreamCache::read(rpc, address).map_err(|error| {
        WatcherError::ConfigError(format!(
            "the {oracle:?} oracle wrapper of vault {vault}: {error}"
        ))
    })
}

fn wrapper_config_of(
    rpc: &RpcClient,
    vault: Pubkey,
    oracle: Oracle,
) -> Result<Pubkey, WatcherError> {
    let account = rpc
        .get_account(&vault)
        .map_err(|err| WatcherError::RpcError(format!("read vault {vault}: {err}")))?;
    let state = Vault::try_decode(&account.data)
        .map_err(|err| WatcherError::DecodingError(format!("vault {vault}: {err}")))?;
    Ok(match oracle {
        Oracle::Vtoken => state.vtoken_oracle_wrapper_config,
        Oracle::Stablecoin => state.stablecoin_oracle_wrapper_config,
    })
}
