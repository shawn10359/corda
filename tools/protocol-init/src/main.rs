//! Generates the deployment's keys and stands the vault stack up.
//!
//! `keygen` and `initialize` run as Kubernetes Jobs: their keys are Secrets in
//! the namespace they run in, and they never leave it. `reset-init-authority`
//! and `rotate-upgrade-authority` are signed by the deploy authority, which
//! lives on the build agent for the length of a build, so those two take a
//! keypair file and touch no K8s at all.

mod authority;
mod cli_config;
mod cluster;
mod custody;
mod error;
mod initialize;
mod keygen;
mod keys;
mod preflight;
mod read_addresses;
mod settings;

mod cli {
    use std::path::PathBuf;
    use std::process::ExitCode;

    use anchor_lang::prelude::Pubkey;
    use clap::{Args, Parser, Subcommand};

    use crate::{authority, cli_config, initialize, keygen, read_addresses, settings::Settings};

    #[derive(Parser)]
    #[command(
        name = "protocol-init",
        about = "Generate the protocol's role keys and stand a deployed vault stack up"
    )]
    struct Cli {
        #[command(subcommand)]
        command: Command,
    }

    /// A Chainlink Data Streams feed id: 32 bytes of hex, `0x` optional.
    #[derive(Subcommand)]
    enum Command {
        /// Generate the role keys into Secrets and publish their addresses.
        Keygen(KeygenCommand),
        /// Create the vault, its oracles and its rbac binding.
        Initialize(Box<InitializeCommand>),
        /// Report where a deployment's accounts are, from the namespace and the chain.
        ReadAddresses(ReadAddressesCommand),
        /// Bootstrap the protocol config against the init authority keygen made.
        BootstrapProtocolConfig(BootstrapProtocolConfigCommand),
        /// Point the protocol config's init authority at a lasting holder.
        ResetInitAuthority(ResetInitAuthorityCommand),
        /// Hand the deployed programs to their lasting upgrade authority.
        RotateUpgradeAuthority(RotateUpgradeAuthorityCommand),
    }

    #[derive(Args)]
    struct KeygenCommand {
        #[arg(long, env = "NAMESPACE")]
        namespace: String,
        #[arg(long, default_value = "protocol-key-addresses")]
        addresses_config_map: String,
    }

    #[derive(Args)]
    struct InitializeCommand {
        #[arg(long, env = "NAMESPACE")]
        namespace: String,
        #[arg(long)]
        rpc_url: String,

        #[arg(long)]
        vault_program_id: Pubkey,
        #[arg(long)]
        rbac_program_id: Pubkey,
        #[arg(long)]
        oracle_wrapper_program_id: Pubkey,

        /// Defaults to a fresh random id, and to whatever a previous run of this
        /// namespace published.
        #[arg(long)]
        vault_id: Option<u64>,
        #[arg(long)]
        vtoken_oracle_id: Option<u64>,
        #[arg(long)]
        stablecoin_oracle_id: Option<u64>,

        /// Seed prices, in the oracle's 6-decimal units, defaulting to the $1.00
        /// `initialize_local_mode` writes for itself. Only in local mode: a pull
        /// cache takes no price, and passing one there is refused rather than
        /// ignored.
        #[arg(long)]
        vtoken_price: Option<u64>,
        #[arg(long)]
        stablecoin_price: Option<u64>,

        /// Create the vToken mint at the keypair in the `vtoken-mint` Secret rather than at a
        /// generated one.
        #[arg(long)]
        vtoken_mint_from_secret: bool,

        /// The settings file helm/protocol-init renders and mounts, holding what an
        /// environment deploys with rather than what this run discovered.
        #[arg(long)]
        config: PathBuf,

        #[arg(long, default_value = "protocol-init-idls")]
        idl_config_map: String,
        #[arg(long, default_value = "protocol-key-addresses")]
        key_addresses_config_map: String,
        #[arg(long, default_value = "protocol-deploy-addresses")]
        deploy_addresses_config_map: String,
    }

    #[derive(Args)]
    struct ReadAddressesCommand {
        #[arg(long, env = "NAMESPACE")]
        namespace: String,
        #[command(flatten)]
        rpc: RpcArgs,
        #[arg(long, default_value = "protocol-deploy-addresses")]
        deploy_addresses_config_map: String,
    }

    /// The endpoint the agent-side subcommands take. Optional throughout,
    /// because a build agent's Solana CLI is already pointed at the Solana cluster being
    /// deployed to — see `cli_config`.
    #[derive(Args)]
    struct RpcArgs {
        /// Defaults to the endpoint the Solana CLI is configured for.
        #[arg(long)]
        rpc_url: Option<String>,
    }

    #[derive(Args)]
    struct BootstrapProtocolConfigCommand {
        #[command(flatten)]
        rpc: RpcArgs,
        #[arg(long)]
        vault_program_id: Pubkey,
        /// Keypair file for the program's upgrade authority, which signs and
        /// pays.
        #[arg(long)]
        authority: PathBuf,
        /// Address the keygen phase published for the init authority.
        #[arg(long)]
        init_authority: Pubkey,
    }

    #[derive(Args)]
    struct ResetInitAuthorityCommand {
        #[command(flatten)]
        rpc: RpcArgs,
        #[arg(long)]
        vault_program_id: Pubkey,
        /// Keypair file for the program's upgrade authority.
        #[arg(long)]
        authority: PathBuf,
        /// The settings file helm/protocol-init renders, which names the init authority this
        /// repoints the config at.
        #[arg(long)]
        config: PathBuf,
    }

    #[derive(Args)]
    struct RotateUpgradeAuthorityCommand {
        #[command(flatten)]
        rpc: RpcArgs,
        /// Repeat for each deployed program.
        #[arg(long = "program-id", required = true)]
        program_ids: Vec<Pubkey>,
        /// Keypair file for the current upgrade authority.
        #[arg(long)]
        authority: PathBuf,
        /// The settings file helm/protocol-init renders, which names the authority the
        /// programs are handed to.
        #[arg(long)]
        config: PathBuf,
    }

    pub fn run() -> ExitCode {
        match dispatch(Cli::parse().command) {
            Ok(()) => ExitCode::SUCCESS,
            Err(error) => {
                eprintln!("protocol-init: {error}");
                ExitCode::FAILURE
            }
        }
    }

    fn dispatch(command: Command) -> crate::error::Result<()> {
        match command {
            Command::Keygen(command) => keygen::run(&keygen::Args {
                namespace: command.namespace,
                addresses_config_map: command.addresses_config_map,
            }),
            Command::Initialize(command) => {
                let settings = Settings::read(&command.config)?;
                settings.check_feed_ids()?;
                let vault = settings.vault;
                initialize::run(&initialize::Args {
                    namespace: command.namespace,
                    rpc_url: command.rpc_url,
                    vault_program_id: command.vault_program_id,
                    rbac_program_id: command.rbac_program_id,
                    oracle_wrapper_program_id: command.oracle_wrapper_program_id,
                    vault_id: command.vault_id,
                    vtoken_oracle_id: command.vtoken_oracle_id,
                    stablecoin_oracle_id: command.stablecoin_oracle_id,
                    stablecoin_mint: *vault.stablecoin_mint,
                    vtoken_name: vault.vtoken_name,
                    vtoken_symbol: vault.vtoken_symbol,
                    vtoken_uri: vault.vtoken_uri,
                    vtoken_metadata_update_authority: *settings.init_authority,
                    fee_recipient_owner: *vault.initial_config.fee_recipient_owner,
                    offramp_destination_owner: *vault.initial_config.offramp_destination_owner,
                    entry_fee_bps: vault.initial_config.entry_fee_bps,
                    exit_fee_bps: vault.initial_config.exit_fee_bps,
                    price_tolerance_bps: vault.initial_config.price_tolerance_bps,
                    min_investment: vault.initial_config.min_investment,
                    vtoken_oracle: vault.initial_config.vtoken_oracle,
                    vtoken_price: command.vtoken_price,
                    stablecoin_price: command.stablecoin_price,
                    vtoken_mint_from_secret: command.vtoken_mint_from_secret,
                    stablecoin_oracle: vault.initial_config.stablecoin_oracle,
                    sweep_destination: *settings.sweep_destination,
                    expiry_window_minutes: settings.expiry_window_minutes,
                    custodied_signers: settings.custodied_signers,
                    squads_signers: settings.squads_signers,
                    idl_config_map: command.idl_config_map,
                    key_addresses_config_map: command.key_addresses_config_map,
                    deploy_addresses_config_map: command.deploy_addresses_config_map,
                })
            }
            Command::ReadAddresses(command) => read_addresses::run(&read_addresses::Args {
                namespace: command.namespace,
                rpc_url: cli_config::resolve(command.rpc.rpc_url)?,
                deploy_addresses_config_map: command.deploy_addresses_config_map,
            }),
            Command::BootstrapProtocolConfig(command) => {
                authority::bootstrap_protocol_config(&authority::BootstrapProtocolConfigArgs {
                    rpc_url: cli_config::resolve(command.rpc.rpc_url)?,
                    vault_program_id: command.vault_program_id,
                    authority: command.authority,
                    init_authority: command.init_authority,
                })
            }
            Command::ResetInitAuthority(command) => {
                let settings = Settings::read(&command.config)?;
                authority::reset_init_authority(&authority::ResetInitAuthorityArgs {
                    rpc_url: cli_config::resolve(command.rpc.rpc_url)?,
                    vault_program_id: command.vault_program_id,
                    authority: command.authority,
                    new_authority: *settings.init_authority,
                })
            }
            Command::RotateUpgradeAuthority(command) => {
                let settings = Settings::read(&command.config)?;
                authority::rotate_upgrade_authority(&authority::RotateUpgradeAuthorityArgs {
                    rpc_url: cli_config::resolve(command.rpc.rpc_url)?,
                    program_ids: command.program_ids,
                    authority: command.authority,
                    new_authority: *settings.upgrade_authority,
                })
            }
        }
    }
}

fn main() -> std::process::ExitCode {
    cli::run()
}
