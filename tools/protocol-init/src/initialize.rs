//! Stand the deployed programs up into a usable vault, from inside K8s.
//!
//! Every step checks for what it would create before creating it, so a run that
//! dies part way is repeated rather than unwound. What it cannot repeat is a
//! second vault: the ids it generates are published, and a re-run adopts the
//! published ones rather than minting new ones.

use std::collections::BTreeMap;
use std::thread::sleep;
use std::time::{Duration, Instant};

use crate::cluster::Cluster;
use crate::custody::{self, CustodiedSigner, SquadsSigner};
use crate::error::{Error, Result};
use crate::keys::{self, Role};
use crate::preflight;
use crate::settings::{Oracle, OracleMode};
use anchor_lang::prelude::Pubkey;
use program_clients::squads::squads_multisig::accounts::Multisig;
use protocol_setup::{
    oracle, protocol_config, proxies, rbac, token, vault, OracleIds, OraclePdas, ProgramIds,
};
use solana_commitment_config::CommitmentConfig;
use solana_common::json::FeedId;
use solana_common::{account_exists, funding};
use solana_keypair::{Keypair, Signer};
use solana_rpc_client::rpc_client::RpcClient;
use vault::vtoken_mint;

/// How long a read of the grants may disagree with what was just written before that counts as
/// the write having failed.
const GRANTS_READBACK_WINDOW: Duration = Duration::from_secs(30);

pub struct Args {
    pub namespace: String,
    pub rpc_url: String,
    pub vault_program_id: Pubkey,
    pub rbac_program_id: Pubkey,
    pub oracle_wrapper_program_id: Pubkey,
    pub vault_id: Option<u64>,
    pub vtoken_oracle_id: Option<u64>,
    pub stablecoin_oracle_id: Option<u64>,
    /// The mint the vault takes deposits in. An environment with no mint of its
    /// own creates one before this phase runs, so this is always an address.
    pub stablecoin_mint: Pubkey,
    /// Human-readable vToken identity written to the Metaplex metadata account for a fresh mint.
    pub vtoken_name: String,
    pub vtoken_symbol: String,
    pub vtoken_uri: String,
    /// Lasting authority for future Metaplex metadata updates. The generated init authority is
    /// deleted at the end of this phase, so it must not own the metadata account.
    pub vtoken_metadata_update_authority: Pubkey,
    pub fee_recipient_owner: Pubkey,
    pub offramp_destination_owner: Pubkey,
    pub entry_fee_bps: u16,
    pub exit_fee_bps: u16,
    pub price_tolerance_bps: u16,
    pub min_investment: u64,
    /// settings for the oracle wrappers
    pub vtoken_oracle: Oracle,
    pub stablecoin_oracle: Oracle,
    /// initial prices for local wrappers
    pub vtoken_price: Option<u64>,
    pub stablecoin_price: Option<u64>,
    /// Create the vToken mint at the keypair in [`Role::VtokenMint`]'s Secret instead of at a
    /// generated one.
    pub vtoken_mint_from_secret: bool,
    /// Where this phase's own key is swept once it is done. Deployment SOL going
    /// back to whoever put it up, which on mainnet is not the vault's rent
    /// destination.
    pub sweep_destination: Pubkey,
    /// Ceiling on how far ahead a proxied call may be dated, in minutes. `0` leaves
    /// it uncapped.
    pub expiry_window_minutes: u32,
    /// Vault instruction name to the custody signer for it.
    pub custodied_signers: BTreeMap<String, CustodiedSigner>,
    /// Vault instruction name to the multisig it is proposed to.
    pub squads_signers: BTreeMap<String, SquadsSigner>,
    pub idl_config_map: String,
    pub key_addresses_config_map: String,
    pub deploy_addresses_config_map: String,
}

/// What `initialize_local_mode` writes for itself, so passing no price leaves
/// the instance where the instruction would have left it anyway.
pub const DEFAULT_SEED_PRICE: u64 = 1_000_000;

/// What type of oracle instance to set up
#[derive(Debug, PartialEq)]
enum OracleSetup {
    Local {
        price: u64,
        staleness_threshold: u32,
    },
    ChainlinkPullCache {
        feed_id: FeedId,
        staleness_threshold: u32,
    },
    Pyth {
        feed_id: FeedId,
        account: Pubkey,
        staleness_threshold: u32,
    },
}

impl OracleSetup {
    pub fn is_local(&self) -> bool {
        matches!(
            self,
            OracleSetup::Local {
                price: _,
                staleness_threshold: _
            }
        )
    }

    pub fn get_feed_account(&self, oracle_pdas: OraclePdas) -> Pubkey {
        if let OracleSetup::Pyth {
            feed_id: _,
            account,
            staleness_threshold: _,
        } = self
        {
            *account
        } else {
            oracle_pdas.feed
        }
    }
}

struct OracleSetups {
    pub vtoken_oracle: OracleSetup,
    pub stablecoin_oracle: OracleSetup,
}

impl OracleSetups {
    pub fn has_local_oracle(&self) -> bool {
        self.vtoken_oracle.is_local() || self.stablecoin_oracle.is_local()
    }
}

fn oracle_setup(oracle_settings: &Oracle, price: &Option<u64>) -> Result<OracleSetup> {
    match oracle_settings.mode {
        OracleMode::Local => {
            if oracle_settings.feed_id.is_some() {
                return Err(Error::precondition(
                    "local mode does not take a price feed.",
                ));
            }
            if oracle_settings.source_account.is_some() {
                return Err(Error::precondition(
                    "local mode derives the oracle source account as PDA, it cannot be set.",
                ));
            }
            Ok(OracleSetup::Local {
                price: price.unwrap_or(DEFAULT_SEED_PRICE),
                staleness_threshold: oracle_settings.staleness_threshold_seconds,
            })
        }
        OracleMode::ChainLinkCache => {
            if price.is_some() {
                return Err(Error::precondition(
                    "chainlink cache mode does not take a price.",
                ));
            }
            if oracle_settings.source_account.is_some() {
                return Err(Error::precondition(
                    "chainlink cache mode derives the oracle source account as PDA, it cannot be set.",
                ));
            }

            if let Some(feed) = oracle_settings.feed_id {
                Ok(OracleSetup::ChainlinkPullCache {
                    feed_id: feed,
                    staleness_threshold: oracle_settings.staleness_threshold_seconds,
                })
            } else {
                Err(Error::precondition(
                    "chainlink cache mode requires a price feed",
                ))
            }
        }
        OracleMode::Pyth => {
            if price.is_some() {
                return Err(Error::precondition("pyth mode does not take a price."));
            }
            if let (Some(feed), Some(account)) =
                (oracle_settings.feed_id, oracle_settings.source_account)
            {
                Ok(OracleSetup::Pyth {
                    feed_id: feed,
                    account: *account,
                    staleness_threshold: oracle_settings.staleness_threshold_seconds,
                })
            } else {
                Err(Error::precondition(
                    "pyth mode requires a price feed and a source account",
                ))
            }
        }
    }
}

/// Resolve the mode's arguments, rejecting what it does not read as well as what
/// it needs and was not given. Both before anything is created: a run that
/// accepted an unused price would let an operator believe a pull cache had been
/// seeded, and one that noticed a missing feed id at the oracle step would
/// already have made the mints and token accounts.
fn oracle_setups(args: &Args) -> Result<OracleSetups> {
    Ok(OracleSetups {
        vtoken_oracle: oracle_setup(&args.vtoken_oracle, &args.vtoken_price)?,
        stablecoin_oracle: oracle_setup(&args.stablecoin_oracle, &args.stablecoin_price)?,
    })
}

#[allow(clippy::too_many_arguments)]
fn ensure_oracle(
    asset: &str,
    oracle_setup: &OracleSetup,
    client: &RpcClient,
    ids: &ProgramIds,
    wrapper_id: u64,
    wrapper_admin: &Keypair,
    init_authority: &Keypair,
) -> Result<()> {
    match *oracle_setup {
        OracleSetup::Local {
            price,
            staleness_threshold,
        } => {
            oracle::ensure_local_mode_oracle(
                client,
                ids,
                wrapper_id,
                wrapper_admin,
                init_authority,
                staleness_threshold,
                price,
            )?;
            println!("{asset} oracle             seeded at {price}");
        }
        OracleSetup::ChainlinkPullCache {
            feed_id,
            staleness_threshold,
        } => {
            oracle::ensure_pull_cache_oracle(
                client,
                ids,
                wrapper_id,
                wrapper_admin,
                init_authority,
                staleness_threshold,
                feed_id,
            )?;
            // No price here: a cache holds nothing until a signed report for its feed is
            // pushed in, so the vault reads a stale price until that happens.
            println!(
                "{} oracle             pull cache created, awaiting the first report",
                asset
            );
        }
        OracleSetup::Pyth {
            feed_id,
            account,
            staleness_threshold,
        } => {
            oracle::ensure_pyth_oracle(
                client,
                ids,
                wrapper_id,
                wrapper_admin,
                init_authority,
                staleness_threshold,
                account,
                feed_id,
            )?;
            println!("{} oracle             pyth push oracle created.", asset);
        }
    }
    Ok(())
}

pub fn run(args: &Args) -> Result<()> {
    let oracle_setups = oracle_setups(args)?;
    let cluster = Cluster::connect(&args.namespace)?;
    preflight::check(
        &cluster,
        &args.idl_config_map,
        oracle_setups.has_local_oracle(),
    )?;

    let client =
        RpcClient::new_with_commitment(args.rpc_url.clone(), CommitmentConfig::confirmed());

    let key_addresses = cluster.require_config_map(&args.key_addresses_config_map)?;
    let compliance_authority = address(&key_addresses, Role::ComplianceAuthority)?;

    let init_authority = keys::read(&cluster, Role::InitAuthority)?;
    let rbac_admin = keys::read(&cluster, Role::RbacAdmin)?;
    let vtoken_whitelist_signer = address(&key_addresses, Role::VtokenWhitelistSigner)?;
    let protocol_payer = address(&key_addresses, Role::ProtocolPayer)?;
    let nonce_authority = address(&key_addresses, Role::NonceAuthority)?;
    let vtoken_wrapper_admin = keys::read(&cluster, Role::VtokenWrapperAdmin)?;
    let stablecoin_wrapper_admin = keys::read(&cluster, Role::StablecoinWrapperAdmin)?;
    let supplied_vtoken_mint = args
        .vtoken_mint_from_secret
        .then(|| keys::read(&cluster, Role::VtokenMint))
        .transpose()?;

    // Before the vault exists: a typo in an instruction name should not leave a
    // vault standing with a permission granted to an address nobody holds.
    let proxied_ixs = proxies::proxied_discriminators()?;
    let grants = custody::resolve(
        &args.custodied_signers,
        &args.squads_signers,
        &proxied_ixs,
        vtoken_whitelist_signer,
    )?;

    // The vault PDA a multisig's proposals execute under derives whether or not the
    // multisig exists, so a mistyped one grants the permission to an address nobody can
    // reach and only surfaces when a curator first runs the instruction. Read before the
    // grants for the same reason every other check here is.
    for (name, signer) in &args.squads_signers {
        Multisig::fetch(&client, *signer.multisig)
            .map_err(|e| Error::precondition(format!("`{name}`: {e}")))?;
    }

    let published = cluster
        .read_config_map(&args.deploy_addresses_config_map)?
        .unwrap_or_default();
    let vault_id = resolve_id(&published, "vault-id", args.vault_id)?;
    let oracle_ids = OracleIds {
        vtoken: resolve_id(&published, "vtoken-oracle-id", args.vtoken_oracle_id)?,
        stablecoin: resolve_id(
            &published,
            "stablecoin-oracle-id",
            args.stablecoin_oracle_id,
        )?,
    };

    let ids = ProgramIds::new(
        args.vault_program_id,
        args.rbac_program_id,
        args.oracle_wrapper_program_id,
    );

    let recorded = protocol_config::init_authority(&client, &ids)?.ok_or_else(|| {
        Error::precondition(format!(
            "vault program {} has no protocol config; the pipeline bootstraps it before this phase",
            ids.vault
        ))
    })?;
    if recorded != init_authority.pubkey() {
        return Err(Error::precondition(format!(
            "the protocol config admits {recorded} as init authority, but this namespace holds {}",
            init_authority.pubkey()
        )));
    }

    let vault_pda = ids.vault_pda(vault_id);
    println!("vault_id            {vault_id}");
    println!("vault               {vault_pda}");
    println!("init_authority      {}", init_authority.pubkey());

    let (vtoken_mint, vtoken_vault) = ensure_vtoken_mint(
        &client,
        args,
        supplied_vtoken_mint,
        vault_pda,
        &init_authority,
    )?;

    let stablecoin_mint = args.stablecoin_mint;

    let accounts = vault::VaultTokenAccounts {
        stablecoin_mint,
        vtoken_mint,
        stablecoin_vault: token::ensure_associated_token_account(
            &client,
            stablecoin_mint,
            vault_pda,
            &init_authority,
        )?,
        vtoken_vault,
        fee_recipient: token::ensure_associated_token_account(
            &client,
            stablecoin_mint,
            args.fee_recipient_owner,
            &init_authority,
        )?,
        offramp_destination: token::ensure_associated_token_account(
            &client,
            stablecoin_mint,
            args.offramp_destination_owner,
            &init_authority,
        )?,
    };

    ensure_oracle(
        "vtoken",
        &oracle_setups.vtoken_oracle,
        &client,
        &ids,
        oracle_ids.vtoken,
        &vtoken_wrapper_admin,
        &init_authority,
    )?;
    ensure_oracle(
        "stable coin",
        &oracle_setups.stablecoin_oracle,
        &client,
        &ids,
        oracle_ids.stablecoin,
        &stablecoin_wrapper_admin,
        &init_authority,
    )?;

    let params = vault::VaultParams {
        vault_id,
        oracle_ids,
        compliance_authority,
        min_investment: args.min_investment,
        entry_fee_bps: args.entry_fee_bps,
        exit_fee_bps: args.exit_fee_bps,
        price_tolerance_bps: args.price_tolerance_bps,
    };
    vault::ensure_vault(
        &client,
        &ids,
        &params,
        &accounts,
        &init_authority,
        &init_authority,
        oracle_setups
            .vtoken_oracle
            .get_feed_account(ids.oracle_pdas(oracle_ids.vtoken)),
        oracle_setups
            .stablecoin_oracle
            .get_feed_account(ids.oracle_pdas(oracle_ids.stablecoin)),
    )?;
    println!("vault               initialized (paused)");

    let vault_authority = rbac::ensure_bound(
        &client,
        &ids,
        vault_pda,
        &init_authority,
        &init_authority,
        &rbac_admin,
        rbac::BindSettings {
            expiry_window_seconds: expiry_window_seconds(args.expiry_window_minutes),
            rent_destination: protocol_payer,
        },
    )?;

    for (grantee, discriminators) in custody::grants_by_authority(&grants, &proxied_ixs) {
        rbac::grant(
            &client,
            &ids,
            vault_authority,
            &init_authority,
            &rbac_admin,
            &discriminators,
            grantee,
        )?;
    }
    println!(
        "rbac                bound under {}, {} of {} instructions granted ({} to {})",
        rbac_admin.pubkey(),
        grants.len(),
        proxied_ixs.len(),
        grants.len() - args.custodied_signers.len() - args.squads_signers.len(),
        vtoken_whitelist_signer,
    );
    for (name, signer) in &args.custodied_signers {
        println!("  custodied         {name} -> {}", signer.address);
    }
    for (name, signer) in &args.squads_signers {
        println!(
            "  proposed          {name} -> {} (multisig {})",
            signer.vault(),
            signer.multisig,
        );
    }

    // The endpoint may be load balanced, so a read can land on a node that has not seen the
    // grants yet. Read until one agrees, and fail only on a disagreement that outlasts the window.
    let deadline = Instant::now() + GRANTS_READBACK_WINDOW;
    loop {
        let checked = rbac::read_vault_authority(&client, vault_authority)
            .map_err(Error::from)
            .and_then(|state| check_grants(&state, &proxied_ixs, &grants));
        match checked {
            Ok(()) => break,
            Err(error) if Instant::now() >= deadline => return Err(error),
            Err(_) => sleep(Duration::from_secs(1)),
        }
    }

    // Opening it calls the `resume` proxy, which only the address holding that permission
    // can sign — a wallet outside the cluster, so a curator does it from the UI.
    println!("vault               left paused");

    // Only that which can't be determined from on-chain: the ids that are PDA seed pre-images, the
    // program ids, and the addresses of principals. Anything derivable from those or held
    // on the vault is left to `read-addresses`, so no config update can strand a stale copy
    // here. The role addresses are in this map as well as in the key addresses map because
    // .cd/scripts/build-description.groovy reads this one alone, so a principal missing
    // here reaches the build page as a link to nothing.
    let addresses = BTreeMap::from([
        ("vault-id".to_owned(), vault_id.to_string()),
        ("vtoken-oracle-id".to_owned(), oracle_ids.vtoken.to_string()),
        (
            "stablecoin-oracle-id".to_owned(),
            oracle_ids.stablecoin.to_string(),
        ),
        ("vault-program".to_owned(), ids.vault.to_string()),
        ("rbac-program".to_owned(), ids.rbac.to_string()),
        (
            "oracle-wrapper-program".to_owned(),
            ids.oracle_wrapper.to_string(),
        ),
        (
            "fee-recipient-owner".to_owned(),
            args.fee_recipient_owner.to_string(),
        ),
        (
            "offramp-destination-owner".to_owned(),
            args.offramp_destination_owner.to_string(),
        ),
        (
            "vtoken-whitelist-signer".to_owned(),
            vtoken_whitelist_signer.to_string(),
        ),
        ("payer".to_owned(), protocol_payer.to_string()),
        ("rbac-admin".to_owned(), rbac_admin.pubkey().to_string()),
        (
            "vtoken-wrapper-admin".to_owned(),
            vtoken_wrapper_admin.pubkey().to_string(),
        ),
        (
            "stablecoin-wrapper-admin".to_owned(),
            stablecoin_wrapper_admin.pubkey().to_string(),
        ),
        ("nonce-authority".to_owned(), nonce_authority.to_string()),
    ]);
    cluster.write_config_map(&args.deploy_addresses_config_map, addresses)?;
    println!(
        "published addresses to configmap {}",
        args.deploy_addresses_config_map
    );

    // After the ids are published, not before. The sweep leaves the init authority unable
    // to pay for anything, so a run that swept and then failed to publish would be
    // unrepeatable: the next one would find no `vault-id`, roll a fresh one, and try to
    // build a second vault with an empty key.
    let swept = funding::sweep(
        &client,
        &init_authority,
        args.sweep_destination,
        protocol_setup::SEND_PARAMS,
    )?;
    println!(
        "init authority      swept {swept} lamports to {}",
        args.sweep_destination
    );

    // The deploy repoints the config at its lasting init authority, so the key that signed
    // this phase can no longer create a vault and the Secret holding it is of no use.
    cluster.delete_secret(Role::InitAuthority.secret())?;
    println!("deleted secret      {}", Role::InitAuthority.secret());

    // The rbac admin Secret is not used by the cluster
    cluster.delete_secret(Role::RbacAdmin.secret())?;
    println!("deleted secret      {}", Role::RbacAdmin.secret());

    if args.vtoken_mint_from_secret {
        cluster.delete_secret(Role::VtokenMint.secret())?;
        println!("deleted secret      {}", Role::VtokenMint.secret());
    }
    Ok(())
}

/// The vault's vToken mint, created here if the vault doesn't exist yet.
///
/// The vault's PDA holds both mint authorities, so the mint keypair signs only the transaction
/// that creates the mint. Unless the deploy supplies one, it is generated and thrown away. A
/// supplied keypair is the same on every run, so a mint left by a failed run is reused, and
/// `initialize_vault` rejects it if its authorities aren't this vault's.
fn ensure_vtoken_mint(
    client: &RpcClient,
    args: &Args,
    supplied: Option<Keypair>,
    vault_pda: Pubkey,
    payer: &Keypair,
) -> Result<(Pubkey, Pubkey)> {
    let recorded = vtoken_mint(client, vault_pda)?;
    if let (Some(recorded), Some(supplied)) = (recorded, &supplied) {
        if recorded != supplied.pubkey() {
            return Err(Error::precondition(format!(
                "the vault records vToken mint {recorded}, not the supplied {}",
                supplied.pubkey()
            )));
        }
    }
    let mint = supplied.unwrap_or_else(Keypair::new);

    let existing = match recorded {
        Some(recorded) => Some(recorded),
        None => account_exists(client, mint.pubkey())?.then(|| mint.pubkey()),
    };
    if let Some(existing) = existing {
        println!("vtoken_mint         {existing} (already created)");
        let vtoken_vault =
            token::ensure_associated_token_account(client, existing, vault_pda, payer)?;
        return Ok((existing, vtoken_vault));
    }

    let (name, symbol, uri) = (&args.vtoken_name, &args.vtoken_symbol, &args.vtoken_uri);
    let has_metadata = !name.is_empty() || !symbol.is_empty() || !uri.is_empty();
    if has_metadata && (name.is_empty() || symbol.is_empty()) {
        return Err(Error::precondition(
            "vtokenName and vtokenSymbol must either both be set or both be empty",
        ));
    }

    let metadata = has_metadata.then_some(token::Metadata {
        name,
        symbol,
        uri,
        update_authority: args.vtoken_metadata_update_authority,
    });
    let vtoken_vault =
        token::create_vtoken_mint_and_ata(client, &mint, payer, vault_pda, metadata, payer)?;
    if has_metadata {
        println!(
            "vtoken metadata     {}",
            token::metadata_address(mint.pubkey())
        );
    }
    println!("vtoken_mint         {}", mint.pubkey());
    Ok((mint.pubkey(), vtoken_vault))
}

/// The ceiling in the seconds the rbac instruction takes. Minutes everywhere up to
/// here, to match the per-signer windows in curator-backend that this bounds.
fn expiry_window_seconds(minutes: u32) -> u32 {
    // Saturating: a value this large is wrong either way, but wrapping would turn the
    // widest possible ceiling into a narrow one.
    minutes.saturating_mul(60)
}

fn check_grants(
    authority: &program_clients::rbac::accounts::VaultAuthority,
    proxied_ixs: &BTreeMap<String, u8>,
    grants: &BTreeMap<String, custody::Grantee>,
) -> Result<()> {
    for (name, discriminator) in proxied_ixs {
        let granted = authority.granted_authority(*discriminator);
        let grantee = grants.get(name);
        let expected = grantee.map_or_else(Pubkey::default, |grantee| grantee.address());
        if granted != expected {
            let whose = match grantee {
                Some(custody::Grantee::WhitelistSigner(_)) => {
                    format!("the whitelist signer {expected}")
                }
                Some(custody::Grantee::Custody(_)) => format!("its custody wallet {expected}"),
                Some(custody::Grantee::Squads(_)) => format!("its multisig's vault {expected}"),
                None => "nobody".to_owned(),
            };
            return Err(Error::precondition(format!(
                "`{name}` is granted to {granted}, not to {whose}"
            )));
        }
    }
    Ok(())
}

fn address(addresses: &BTreeMap<String, String>, role: Role) -> Result<Pubkey> {
    let key = role.address_key();
    let value = addresses.get(&key).ok_or_else(|| {
        Error::precondition(format!(
            "the key addresses configmap has no `{key}`; run the keygen phase first"
        ))
    })?;
    value
        .parse()
        .map_err(|e| Error::precondition(format!("`{key}` is not an address: {e}")))
}

/// An id is the run's own choice, so a re-run has to make the same one. What was
/// published wins; a caller asking for something else is contradicting a vault
/// that already exists.
fn resolve_id(
    published: &BTreeMap<String, String>,
    key: &str,
    requested: Option<u64>,
) -> Result<u64> {
    let published: Option<u64> =
        match published.get(key) {
            Some(value) => Some(value.parse().map_err(|e| {
                Error::precondition(format!("published `{key}` is not a number: {e}"))
            })?),
            None => None,
        };
    match (published, requested) {
        (Some(published), Some(requested)) if published != requested => Err(Error::precondition(
            format!("`{key}` is {published} in this namespace but {requested} was asked for; the deployment it belongs to already exists"),
        )),
        (Some(published), _) => Ok(published),
        (None, Some(requested)) => Ok(requested),
        (None, None) => Ok(rand::random_range(1..=u64::MAX)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn published(entries: &[(&str, &str)]) -> BTreeMap<String, String> {
        entries
            .iter()
            .map(|(key, value)| ((*key).to_owned(), (*value).to_owned()))
            .collect()
    }

    /// A 30-day ceiling could become a 30-minute one here, and a ceiling that wide is
    /// the point of the setting.
    #[test]
    fn the_expiry_window_converts_minutes_to_seconds() {
        assert_eq!(expiry_window_seconds(30 * 24 * 60), 30 * 24 * 60 * 60);
    }

    #[test]
    fn an_absurd_expiry_window_saturates_rather_than_wrapping() {
        assert_eq!(expiry_window_seconds(u32::MAX), u32::MAX);
    }

    /// The resume case: a deploy that died part way is run again, and the second
    /// pass has to rebuild the same vault rather than roll a new id and stand up
    /// an empty one beside it.
    #[test]
    fn a_published_id_is_adopted() {
        let published = published(&[("vault-id", "42")]);
        assert_eq!(resolve_id(&published, "vault-id", None).unwrap(), 42);
    }

    #[test]
    fn a_published_id_wins_over_an_equal_request() {
        let published = published(&[("vault-id", "42")]);
        assert_eq!(resolve_id(&published, "vault-id", Some(42)).unwrap(), 42);
    }

    /// Asking for a different id than the namespace already carries is a caller
    /// contradicting a vault that exists, not a second deployment.
    #[test]
    fn a_conflicting_request_is_refused() {
        let published = published(&[("vault-id", "42")]);
        let error = resolve_id(&published, "vault-id", Some(7))
            .unwrap_err()
            .to_string();
        assert!(error.contains("already exists"), "{error}");
    }

    #[test]
    fn a_requested_id_is_used_when_nothing_is_published() {
        assert_eq!(resolve_id(&published(&[]), "vault-id", Some(7)).unwrap(), 7);
    }

    /// The first deploy into a namespace, where the id is the run's own choice.
    #[test]
    fn an_unpublished_unrequested_id_is_generated_nonzero() {
        for _ in 0..100 {
            assert_ne!(resolve_id(&published(&[]), "vault-id", None).unwrap(), 0);
        }
    }

    /// An id above `i64::MAX` survives the round trip through the configmap, which is
    /// the range curator-backend's quoted `vault_id` and the gateway's ULong exist for.
    #[test]
    fn a_published_id_above_i64_max_is_adopted() {
        let big = u64::MAX - 1;
        let published = published(&[("vault-id", &big.to_string())]);
        assert_eq!(resolve_id(&published, "vault-id", None).unwrap(), big);
    }

    #[test]
    fn a_published_id_that_is_not_a_number_is_refused() {
        let published = published(&[("vault-id", "not-a-number")]);
        let error = resolve_id(&published, "vault-id", None)
            .unwrap_err()
            .to_string();
        assert!(error.contains("is not a number"), "{error}");
    }

    #[test]
    fn single_oracle_setup_for_local_mode() {
        let error = oracle_setup(
            &Oracle {
                mode: OracleMode::Local,
                staleness_threshold_seconds: 500,
                feed_id: None,
                source_account: Some(Pubkey::default().into()),
            },
            &None,
        )
        .unwrap_err()
        .to_string();
        assert!(
            error
                .contains("local mode derives the oracle source account as PDA, it cannot be set."),
            "{error}"
        );

        let error_feed = oracle_setup(
            &Oracle {
                mode: OracleMode::Local,
                staleness_threshold_seconds: 500,
                feed_id: Some([0; 32].into()),
                source_account: None,
            },
            &None,
        )
        .unwrap_err()
        .to_string();
        assert!(
            error_feed.contains("local mode does not take a price feed"),
            "{error_feed}"
        );

        let result_default = oracle_setup(
            &Oracle {
                mode: OracleMode::Local,
                staleness_threshold_seconds: 500,
                feed_id: None,
                source_account: None,
            },
            &None,
        )
        .unwrap();
        assert_eq!(
            result_default,
            OracleSetup::Local {
                price: 1_000_000,
                staleness_threshold: 500
            }
        );

        let result_custom = oracle_setup(
            &Oracle {
                mode: OracleMode::Local,
                staleness_threshold_seconds: 500,
                feed_id: None,
                source_account: None,
            },
            &Some(42),
        )
        .unwrap();
        assert_eq!(
            result_custom,
            OracleSetup::Local {
                price: 42,
                staleness_threshold: 500
            }
        );
    }

    #[test]
    fn single_oracle_setup_for_chainlink_cache() {
        let feed: FeedId = [0; 32].into();

        let result = oracle_setup(
            &Oracle {
                mode: OracleMode::ChainLinkCache,
                staleness_threshold_seconds: 500,
                feed_id: Some(feed),
                source_account: None,
            },
            &None,
        )
        .unwrap();
        assert_eq!(
            result,
            OracleSetup::ChainlinkPullCache {
                feed_id: feed,
                staleness_threshold: 500
            }
        );

        let error_missing_feed = oracle_setup(
            &Oracle {
                mode: OracleMode::ChainLinkCache,
                staleness_threshold_seconds: 500,
                feed_id: None,
                source_account: None,
            },
            &None,
        )
        .unwrap_err()
        .to_string();
        assert!(
            error_missing_feed.contains("chainlink cache mode requires a price feed"),
            "{error_missing_feed}"
        );

        let error_price_given = oracle_setup(
            &Oracle {
                mode: OracleMode::ChainLinkCache,
                staleness_threshold_seconds: 500,
                feed_id: Some(feed),
                source_account: None,
            },
            &Some(42),
        )
        .unwrap_err()
        .to_string();
        assert!(
            error_price_given.contains("chainlink cache mode does not take a price"),
            "{error_price_given}"
        );

        let error_account_given = oracle_setup(
            &Oracle {
                mode: OracleMode::ChainLinkCache,
                staleness_threshold_seconds: 500,
                feed_id: Some(feed),
                source_account: Some(Pubkey::default().into()),
            },
            &None,
        )
        .unwrap_err()
        .to_string();
        assert!(
            error_account_given.contains(
                "chainlink cache mode derives the oracle source account as PDA, it cannot be set."
            ),
            "{error_account_given}"
        );
    }

    #[test]
    fn single_oracle_setup_for_pyth() {
        let feed: FeedId = [0; 32].into();
        let key = Pubkey::default();

        let result = oracle_setup(
            &Oracle {
                mode: OracleMode::Pyth,
                staleness_threshold_seconds: 500,
                feed_id: Some(feed),
                source_account: Some(key.into()),
            },
            &None,
        )
        .unwrap();
        assert_eq!(
            result,
            OracleSetup::Pyth {
                feed_id: feed,
                account: key,
                staleness_threshold: 500,
            }
        );

        let error_price_given = oracle_setup(
            &Oracle {
                mode: OracleMode::Pyth,
                staleness_threshold_seconds: 500,
                feed_id: Some(feed),
                source_account: Some(key.into()),
            },
            &Some(42),
        )
        .unwrap_err()
        .to_string();
        assert!(
            error_price_given.contains("pyth mode does not take a price"),
            "{error_price_given}"
        );

        let error_feed_missing = oracle_setup(
            &Oracle {
                mode: OracleMode::Pyth,
                staleness_threshold_seconds: 500,
                feed_id: None,
                source_account: Some(key.into()),
            },
            &None,
        )
        .unwrap_err()
        .to_string();
        assert!(
            error_feed_missing.contains("pyth mode requires a price feed and a source account"),
            "{error_feed_missing}"
        );

        let error_account_missing = oracle_setup(
            &Oracle {
                mode: OracleMode::Pyth,
                staleness_threshold_seconds: 500,
                feed_id: Some(feed),
                source_account: None,
            },
            &None,
        )
        .unwrap_err()
        .to_string();
        assert!(
            error_account_missing.contains("pyth mode requires a price feed and a source account"),
            "{error_account_missing}"
        );
    }
}
