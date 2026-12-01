//! Boots the standalone server; all web assets and IDLs are embedded.
mod config;
mod server;
mod views;

use config::Config;
use server::AppState;
use std::{env, process};
use topcoat::router::{Router, RouterBuilderDiscoverExt};
use transaction_parser::{bundled_idl_manifest, IdlRegistry, BUILD_VERSION, GIT_COMMIT};

const BUILD_DEPLOYMENT: &str = env!("TRANSACTION_PARSER_DEPLOYMENT_NAME");
const DEFAULT_NETWORK: &str = env!("TRANSACTION_PARSER_NETWORK");
const HELP: &str = "\
transaction-parser — local Vault, RBAC, and Squads transaction inspector

Usage: transaction-parser [--help | --version | --manifest]

Run without arguments, then open http://127.0.0.1:3000.
All web assets and IDLs are embedded. No runtime files are needed.

Environment:
  TRANSACTION_PARSER_HTTP_PORT     Listener port; 0 picks a free one (default: 3000)
  TRANSACTION_PARSER_BIND_HOST     Listener IP (default: 127.0.0.1)
  TRANSACTION_PARSER_RPC_ENABLED   Enable signature lookup (default: false)

For hosted configuration, see apps/transaction-parser/README.md.";

#[tokio::main]
async fn main() {
    let args: Vec<String> = env::args().skip(1).collect();
    match args.as_slice() {
        [] => {}
        [flag] if flag == "--help" || flag == "-h" => {
            println!("{HELP}");
            return;
        }
        [flag] if flag == "--version" || flag == "-V" => {
            println!("transaction-parser {BUILD_VERSION} ({GIT_COMMIT})");
            return;
        }
        [flag] if flag == "--manifest" => {
            let manifest = bundled_idl_manifest();
            if let Err(error) = IdlRegistry::bundled() {
                eprintln!("Invalid embedded IDLs: {error}");
                process::exit(2);
            }
            println!(
                "{}",
                serde_json::json!({
                    "service": "transaction-parser",
                    "version": BUILD_VERSION,
                    "commit": GIT_COMMIT,
                    "deployment": {"name": BUILD_DEPLOYMENT, "network": DEFAULT_NETWORK},
                    "bundledIdls": manifest,
                })
            );
            return;
        }
        _ => {
            eprintln!("Unrecognized arguments. Run transaction-parser --help.");
            process::exit(2);
        }
    }
    let config = match Config::from_env() {
        Ok(config) => config,
        Err(error) => {
            eprintln!("transaction-parser: config error: {error}");
            process::exit(2);
        }
    };
    let idls = match IdlRegistry::bundled() {
        Ok(idls) => idls,
        Err(error) => {
            eprintln!("Could not load IDLs: {error}");
            process::exit(2);
        }
    };
    let idl_manifest = bundled_idl_manifest();
    let listener = match tokio::net::TcpListener::bind((config.bind_host, config.http_port)).await {
        Ok(listener) => listener,
        Err(error) => {
            eprintln!(
                "transaction-parser: could not bind {}:{}: {error}",
                config.bind_host, config.http_port
            );
            process::exit(1);
        }
    };
    let address = match listener.local_addr() {
        Ok(address) => address,
        Err(error) => {
            eprintln!("transaction-parser: could not inspect listening address: {error}");
            process::exit(1);
        }
    };
    let config = config.listening_on(address.port());

    println!(
        "transaction-parser {BUILD_VERSION} ({GIT_COMMIT}) listening on {address}; RPC {}; {} IDL(s) embedded",
        if config.rpc_enabled {
            "enabled"
        } else {
            "disabled"
        },
        idls.program_count(),
    );
    for idl in &idl_manifest {
        println!("embedded IDL: {} sha256:{}", idl.program, idl.sha256);
    }

    if let Err(error) = topcoat::serve(
        listener,
        Router::builder()
            .discover()
            .app_context(AppState {
                idls,
                config,
                idl_manifest,
            })
            .build(),
    )
    .await
    {
        eprintln!("Server stopped: {error}");
        process::exit(1);
    }
}
