// TODO: Move every test that isn't about parsing the raw JSON into a `#[cfg(test)]` module
//  beside the code it tests, building the structs directly. New tests here should only cover
//  how a config file parses.

use std::sync::OnceLock;

use anchor_lang::prelude::pubkey;
use rstest::rstest;
use solana_keypair::Signer;

use super::*;

/// The same id `config_without_payer` names, so a derived vault address can be
/// checked against it.
const VAULT_PROGRAM_ID: Pubkey = pubkey!("EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa");

/// For the tests about the payer itself; everything else wants [`minimal_config_json`].
fn config_without_payer() -> String {
    format!(
        r#"{{
        "indexer_base_url": "http://indexer:8080",
        "vault_base_url": "http://vault:8080",
        "vault_program_id": "EMDZftqHQgUkj2WB5zGDsGdShWu2GKG8qkhq8AwwSGxa",
        "rbac_program_id": "4nuAcGWtRWa6gTN1kc9jEX5u3HmbbnnZZ9u8wW8FKJPs",
        "oracle_wrapper_program_id": "HExrWEj2rBHut6KJjsRSmP1WxWA1BtVRmSf3FmPcJcob",
        "nonce_authority_keypair_path": "{}",
        "vtoken_whitelist_keypair_path": "{}",
        "vaults": [{{ "vault_id": 1 }}]
    }}"#,
        shared_nonce_authority().0,
        shared_signer().0
    )
}

fn minimal_config_json() -> String {
    with_payer(&config_without_payer())
}

fn with_payer(json: &str) -> String {
    json.replacen(
        '{',
        &format!("{{ \"payer_keypair_path\": \"{}\",", shared_payer().0),
        1,
    )
}

type SharedKeypair = OnceLock<(tempfile::TempDir, (String, Pubkey))>;

fn shared_keypair(cell: &'static SharedKeypair, name: &str) -> &'static (String, Pubkey) {
    &cell
        .get_or_init(|| {
            let dir = tempfile::tempdir().expect("tempdir");
            let keypair = write_keypair(dir.path(), name);
            // Held in the cell, because dropping the `TempDir` deletes the file.
            (dir, keypair)
        })
        .1
}

pub(super) fn shared_payer() -> &'static (String, Pubkey) {
    static PAYER: SharedKeypair = OnceLock::new();
    shared_keypair(&PAYER, "payer.json")
}

pub(super) fn shared_signer() -> &'static (String, Pubkey) {
    static SIGNER: SharedKeypair = OnceLock::new();
    shared_keypair(&SIGNER, "signer.json")
}

pub(super) fn shared_nonce_authority() -> &'static (String, Pubkey) {
    static AUTHORITY: SharedKeypair = OnceLock::new();
    shared_keypair(&AUTHORITY, "nonce-authority.json")
}

fn parse(json: &str) -> Result<CuratorBackendSettings, String> {
    // Both stay env-based; same value everywhere, so no race across parallel tests.
    std::env::set_var("CURATOR_SCREENING_GATEWAY_URL", "https://gateway.test");
    std::env::set_var("SOLANA_RPC_URL", "http://validator:8899");
    std::env::set_var("INVESTOR_RECORDS_DATABASE_HOST", "test-postgres");
    std::env::set_var("INVESTOR_RECORDS_DATABASE_USER", "records_curator");
    std::env::set_var("INVESTOR_RECORDS_DATABASE_PASSWORD", "test");
    std::env::set_var("INVESTOR_RECORDS_DATABASE_SSLMODE", "disable");
    let raw = json::from_str(json).map_err(|error| error.to_string())?;
    CuratorBackendSettings::from_raw(raw)
}

/// Writes a throwaway keypair file and returns its path plus pubkey, so the signing
/// tests exercise the real keypair-reading path.
fn write_keypair(dir: &std::path::Path, name: &str) -> (String, Pubkey) {
    let keypair = Keypair::new();
    let path = dir.join(name);
    solana_keypair::write_keypair_file(&keypair, &path).expect("write keypair");
    (path.to_string_lossy().into_owned(), keypair.pubkey())
}

// ── Validity windows ─────────────────────────────────────────────────────────

#[test]
fn the_window_comes_from_the_signer() {
    let mut settings = CuratorContractSettings::for_tests();
    assert_eq!(
        settings.proxy_ttl_seconds(),
        ttl_minutes_to_seconds(BLOCKHASH_BOUNDED_TTL_MINUTES),
        "no signer resolved: a locally signed proxy is bounded by its blockhash"
    );

    settings.signer_ttl_minutes = Some(90);
    assert_eq!(settings.proxy_ttl_seconds(), 90 * 60);
}

#[test]
fn minutes_become_seconds_without_overflowing() {
    assert_eq!(ttl_minutes_to_seconds(90), 5_400);
    assert_eq!(ttl_minutes_to_seconds(24 * 60), 24 * 60 * 60);
    // Saturating keeps a misconfigured value in the future rather than wrapping it
    // into the past, where it would read as "expired".
    assert_eq!(ttl_minutes_to_seconds(u64::MAX), i64::MAX);
}

// ── Top-level config ─────────────────────────────────────────────────────────

#[test]
fn from_raw_parses_minimal_config() {
    let settings = parse(&minimal_config_json()).expect("settings");
    assert_eq!(settings.indexer_base_url, "http://indexer:8080");
    assert_eq!(settings.contract.vault_id, 1);
    assert_eq!(
        settings.contract.vault_address,
        vault::vault_pda(VAULT_PROGRAM_ID, 1)
    );
    assert_eq!(settings.bind_addr.port(), 8281);
    assert!(matches!(settings.allowed_origins, CorsAllowedOrigins::Any));
}

#[test]
fn from_raw_parses_vault_id_as_string_above_i64_max() {
    // Helm renders vault_id as a quoted string to dodge int64 overflow, so a value
    // above i64::MAX must survive.
    let big: u64 = 15119450419226541268;
    let json =
        minimal_config_json().replace("\"vault_id\": 1", &format!("\"vault_id\": \"{big}\""));
    let settings = parse(&json).expect("settings");
    assert_eq!(settings.contract.vault_id, big);
    assert_eq!(
        settings.contract.vault_address,
        vault::vault_pda(VAULT_PROGRAM_ID, big)
    );
}

#[rstest]
#[case::none("[]", "exactly one vault")]
#[case::two("[{ \"vault_id\": 1 }, { \"vault_id\": 2 }]", "multi-vault")]
fn from_raw_rejects_anything_but_one_vault(#[case] vaults: &str, #[case] mentions: &str) {
    // The vaults list is checked before anything in it, so the bare config is enough.
    let json = with_payer(&config_without_payer()).replace("[{ \"vault_id\": 1 }]", vaults);
    let err = parse(&json).expect_err("error");
    assert!(err.contains(mentions), "{err}");
}

#[rstest]
#[case::indexer("indexer_base_url", "http://indexer:8080")]
#[case::vault("vault_base_url", "http://vault:8080")]
fn from_raw_rejects_an_empty_required_url(#[case] field: &str, #[case] value: &str) {
    // An unset Helm value renders as `""`.
    let json = minimal_config_json().replace(
        &format!("\"{field}\": \"{value}\""),
        &format!("\"{field}\": \"\""),
    );
    let err = parse(&json).expect_err("empty value must be rejected");
    assert_eq!(err, format!("config `{field}` must not be empty"));
}

#[test]
fn from_raw_rejects_unknown_field() {
    let json = minimal_config_json().replace(
        "\"vault_base_url\": \"http://vault:8080\",",
        "\"vault_base_url\": \"http://vault:8080\", \"bogus\": 1,",
    );
    let err = parse(&json).expect_err("error");
    assert!(err.contains("bogus"), "{err}");
}

#[test]
fn payer_keypair_is_required_and_reaches_the_contract_settings() {
    let (path, address) = shared_payer();
    let settings = parse(&minimal_config_json()).expect("settings");
    assert_eq!(settings.backend_signing.payer_address(), *address);
    assert_eq!(settings.contract.payer, *address);

    let err = parse(&config_without_payer()).expect_err("a missing payer must be rejected");
    assert!(err.contains("payer_keypair_path"), "{err}");

    let empty = minimal_config_json().replace(path.as_str(), "");
    let err = parse(&empty).expect_err("an empty payer path must be rejected");
    assert_eq!(err, "config `payer_keypair_path` must not be empty");

    let missing = minimal_config_json().replace(path.as_str(), "/nonexistent/payer.json");
    let err = parse(&missing).expect_err("an unreadable payer file must be rejected");
    assert!(err.contains("payer_keypair_path"), "{err}");
}

#[test]
fn contract_settings_debug_redacts_the_rpc_url() {
    let settings = CuratorBackendSettings::for_tests();
    let rendered = format!("{:?}", settings.contract);

    assert!(rendered.contains("<redacted>"), "{rendered}");
    assert!(
        !rendered.contains(settings.contract.internal_rpc_url.reveal()),
        "the endpoint the backend uses leaked into Debug: {rendered}"
    );
    assert!(
        rendered.contains(&settings.contract.public_rpc_url),
        "{rendered}"
    );
}

#[test]
fn config_example_json_matches_the_parser() {
    let example = include_str!("../../config.example.json");
    let raw: RawConfig =
        serde_json::from_str(example).expect("config.example.json must parse as RawConfig");
    let entra = raw.entra.expect("example documents the entra block");
    assert!(
        entra.redirect_uri.contains("/api/"),
        "the redirect must sit under /api, which the ingress routes to this backend: {}",
        entra.redirect_uri
    );
    // Every capability named in the example is a real one — guaranteed by RawEntra
    // typing roles on Capability, so this only has to reach the parse.
    assert!(entra.roles.contains_key("Curator"));
}

// ── CORS ─────────────────────────────────────────────────────────────────────

#[test]
fn parse_allowed_origins_accepts_a_wildcard_or_a_list() {
    assert!(matches!(
        parse_allowed_origins("*").expect("origins"),
        CorsAllowedOrigins::Any
    ));

    let CorsAllowedOrigins::List(origins) =
        parse_allowed_origins("https://curator.example.com, http://localhost:5173")
            .expect("origins")
    else {
        panic!("expected explicit origins");
    };
    assert_eq!(
        origins,
        [
            HeaderValue::from_static("https://curator.example.com"),
            HeaderValue::from_static("http://localhost:5173"),
        ]
    );
}

#[rstest]
#[case::mixed_wildcard("*, https://curator.example.com", "not both")]
#[case::empty(" , ", "comma-separated origin list")]
fn parse_allowed_origins_rejects(#[case] raw: &str, #[case] mentions: &str) {
    let err = parse_allowed_origins(raw).expect_err("error");
    assert!(err.contains(mentions), "{err}");
}

// ── Chainlink Data Streams ───────────────────────────────────────────────────

fn raw_chainlink() -> RawChainlink {
    serde_json::from_str(
        r#"{
            "rest_url": "https://api.testnet-dataengine.chain.link/",
            "access_controller": "2k3DsgwBoqrnvXKVvd7jX7aptNxdcRBdcd5HkYsGgbrb"
        }"#,
    )
    .expect("valid raw chainlink")
}

fn api_key() -> Option<String> {
    Some("api-key".to_string())
}

fn api_secret() -> Option<String> {
    Some("api-secret".to_string())
}

#[test]
fn chainlink_absent_leaves_the_refresh_disabled() {
    assert!(parse_chainlink(None, None, None).expect("ok").is_none());
}

#[test]
fn chainlink_parses_and_trims_the_rest_url() {
    let chainlink = parse_chainlink(Some(&raw_chainlink()), api_key(), api_secret())
        .expect("settings")
        .expect("configured");
    assert_eq!(
        chainlink.settings.rest_url,
        "https://api.testnet-dataengine.chain.link"
    );
}

#[rstest]
#[case::missing_secret(Some(raw_chainlink()), api_key(), None, "CHAINLINK_API_SECRET")]
#[case::missing_block(None, api_key(), api_secret(), "chainlink")]
fn chainlink_requires_every_half(
    #[case] block: Option<RawChainlink>,
    #[case] key: Option<String>,
    #[case] secret: Option<String>,
    #[case] mentions: &str,
) {
    let err = parse_chainlink(block.as_ref(), key, secret).expect_err("error");
    assert!(err.contains(mentions), "{err}");
}

#[rstest]
#[case::empty_rest_url(
    |block: &mut RawChainlink| block.rest_url = String::new(),
    "chainlink.rest_url"
)]
#[case::malformed_access_controller(
    |block: &mut RawChainlink| block.access_controller = "not-a-pubkey".into(),
    "chainlink.access_controller"
)]
fn chainlink_rejects_a_bad_field(#[case] edit: fn(&mut RawChainlink), #[case] mentions: &str) {
    let mut block = raw_chainlink();
    edit(&mut block);
    let err = parse_chainlink(Some(&block), api_key(), api_secret()).expect_err("rejected");
    assert!(err.contains(mentions), "{err}");
}
