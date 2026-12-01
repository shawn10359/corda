use chainlink_reader::reader::ChainlinkWatcher;
use clap::Parser;
use program_clients::vault::vault_pda;
use solana_keypair::Address;
use std::env::home_dir;
use tracing::info;
use tracing_subscriber::fmt::time::UtcTime;

mod chainlink_reader;

mod errors;
mod vault_oracle;
mod wrapper_client;

use crate::{
    errors::WatcherError,
    vault_oracle::{read_stream_cache, Oracle},
    wrapper_client::{
        client::WrapperClient,
        signer::{KeypairSigner, SigningFacility},
    },
    Network::{DevNet, MainNet},
};

#[derive(Debug, Clone, PartialEq, Eq)]
enum Network {
    MainNet,
    DevNet,
}

const BUILD_VERSION: &str = match option_env!("BUILD_VERSION") {
    Some(version) => version,
    None => "0.0.0-dev",
};

#[derive(Parser, Debug)]
#[command(version = BUILD_VERSION, about, long_about = None)]
struct Args {
    /// The vault program. With `--vault-id` it locates the vault whose oracle wrapper is watched.
    #[arg(long)]
    vault_program: Address,

    #[arg(long)]
    vault_id: u64,

    #[arg(long, value_enum)]
    oracle: Oracle,

    #[arg(short, long, default_value_t = false)]
    verbose: bool,

    #[arg(short, long, default_value_t="devnet".to_owned())]
    network: String,

    #[arg(short, long, default_value_t=format!("{}/.config/solana/id.json", home_dir().unwrap().display()))]
    keypair: String,

    /// Read from the environment so a keyed endpoint reaches the process from a
    /// Secret rather than through the pod spec, where anyone who can read the
    /// Deployment can read the key.
    #[arg(short('u'), long, env = "SOLANA_RPC_URL")]
    rpc_url: Option<String>,
}

#[tokio::main]
async fn main() -> Result<(), WatcherError> {
    // Initialize logging with UTC timestamps
    tracing_subscriber::fmt()
        .with_timer(UtcTime::rfc_3339())
        .with_max_level(tracing::Level::INFO)
        .init();

    info!(version = BUILD_VERSION, "chainlink-watcher starting");

    let args = Args::parse();

    let network = match args.network.to_lowercase().as_str() {
        "mainnet" => MainNet,
        "devnet" => DevNet,
        other => {
            return Err(WatcherError::ConfigError(format!(
                "Invalid Network type {}",
                other
            )))
        }
    };

    let (rest_url, ws_url, rpc_url_tmp) = get_urls(&network);
    let rpc_url = if let Some(rpc_url) = args.rpc_url {
        rpc_url
    } else {
        rpc_url_tmp.to_owned()
    };

    let vault = vault_pda(args.vault_program, args.vault_id);
    let wrapper_client = WrapperClient::new(rpc_url.as_str(), network == MainNet);
    let signing_facilty = KeypairSigner::new(args.keypair.as_str(), &wrapper_client.rpc);

    let stream_cache = read_stream_cache(&wrapper_client.rpc, vault, args.oracle)?;
    info!(
        "the {:?} price of vault {vault} comes from {stream_cache:?}",
        args.oracle
    );

    let chainlink_reader = ChainlinkWatcher::new(rest_url, ws_url, args.verbose)?;

    chainlink_reader
        .run_loop(vec![stream_cache.sdk_feed_id()], |raw_report| {
            info!("Op called - pushing on chain");
            wrapper_client.publish_report(
                &stream_cache,
                raw_report,
                &signing_facilty,
                &signing_facilty.payer(),
            )
        })
        .await
}

/// Fetch the URLs that are required for the type of network
/// Note that the Solana RPC URL is only the fallback if not configured on the
/// command line with `-u` or set via the `SOLANA_RPC_URL` env variable.
fn get_urls(network: &Network) -> (&'static str, &'static str, &'static str) {
    match network {
        Network::MainNet => (
            "https://api.dataengine.chain.link",
            "wss://ws.dataengine.chain.link",
            "https://api.mainnet.solana.com",
        ),
        Network::DevNet => (
            "https://api.testnet-dataengine.chain.link",
            "wss://ws.testnet-dataengine.chain.link",
            "https://api.devnet.solana.com",
        ),
    }
}
