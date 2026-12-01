//! The initialize phase's settings, read from the file helm/protocol-init renders and
//! mounts into the Job.
//!
//! A document rather than flags because these are configuration, not a command line: an
//! environment's values belong in `helm/protocol-init/values-<environment>.yaml` next to
//! the Job that consumes them, and a typed field carries a list or a boolean without a
//! string having to be parsed at each end. What stays a flag is what only this run knows —
//! the namespace, the endpoint, the program ids it just deployed and the addresses it
//! resolved.

use crate::custody;
use crate::error::{Error, Result};
use custody::{CustodiedSigner, SquadsSigner};
use serde::Deserialize;
use solana_common::json::{self, Base58Pubkey, FeedId};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Settings {
    /// Who may call `initialize_vault` against these program ids once the deploy is done. The
    /// key the keygen phase generates holds the role only while the deploy runs.
    pub init_authority: Base58Pubkey,
    /// Who holds the three programs' upgrade authority once the deploy is done.
    pub upgrade_authority: Base58Pubkey,
    /// Where SOL the deploy did not spend goes back to.
    pub sweep_destination: Base58Pubkey,
    /// Ceiling on how far ahead a proxied call's `expires_at` may be set, in minutes.
    ///
    /// A backstop, not policy: the per-signer windows curator-backend is configured
    /// with are what an approval actually gets, and this only has to be wide enough to
    /// hold the widest of them. Too low and the proxy rejects the call at submit time,
    /// after a custodian has already approved it.
    pub expiry_window_minutes: u32,
    pub vault: Vault,
    /// The custody wallet each instruction is granted to, keyed by instruction name.
    #[serde(default)]
    pub custodied_signers: BTreeMap<String, CustodiedSigner>,
    /// The SquadsV4 multisig each instruction is proposed to, keyed by instruction name.
    /// No instruction may also appear in [`Self::custodied_signers`].
    #[serde(default)]
    pub squads_signers: BTreeMap<String, SquadsSigner>,
}

/// What the vault is created with. Every deployment setting is required, so a deployment cannot
/// inherit another's economics by leaving one out; the vToken identity is optional for
/// deployments that deliberately do not create Metaplex metadata.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Vault {
    /// The mint the vault takes deposits in, which must already exist.
    pub stablecoin_mint: Base58Pubkey,
    /// Optional human-readable identity for the vToken. When name and symbol are set on a fresh
    /// deployment, protocol-init creates the Metaplex metadata account for the legacy SPL mint;
    /// the URI may be empty.
    #[serde(default)]
    pub vtoken_name: String,
    #[serde(default)]
    pub vtoken_symbol: String,
    #[serde(default)]
    pub vtoken_uri: String,
    pub initial_config: InitialConfig,
}

/// Initial vault configuration which can be changed via `vault::update_vault_config` later.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct InitialConfig {
    pub entry_fee_bps: u16,
    pub exit_fee_bps: u16,
    pub price_tolerance_bps: u16,
    pub min_investment: u64,
    /// Owns the token account the vault's fees collect in.
    pub fee_recipient_owner: Base58Pubkey,
    /// Owns the token account redemptions leave the vault through.
    pub offramp_destination_owner: Base58Pubkey,
    pub vtoken_oracle: Oracle,
    pub stablecoin_oracle: Oracle,
}

#[derive(Debug, Deserialize, PartialEq, Eq, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum OracleMode {
    /// The test oracle: an admin sets the price directly, through an instruction only a
    /// `local-mode` build carries.
    Local,
    /// A Chainlink Data Streams pull cache, which holds no price until signed reports for
    /// its feed are pushed in.
    ChainLinkCache,
    /// A Pyth push oracle fed independently from a third party
    Pyth,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
pub struct Oracle {
    pub mode: OracleMode,
    /// How old a price may be before deposits and redemptions are refused.
    pub staleness_threshold_seconds: u32,
    /// The feed each wrapper caches. Required in production mode and refused in local mode,
    /// which the initialize phase enforces.
    #[serde(default)]
    pub feed_id: Option<FeedId>,
    /// The pyth oracle needs to be configured to read from a specified on-chain account
    #[serde(default)]
    pub source_account: Option<Base58Pubkey>,
}

impl Settings {
    pub fn read(path: &Path) -> Result<Self> {
        let text = fs::read_to_string(path)
            .map_err(|e| Error::precondition(format!("cannot read {}: {e}", path.display())))?;
        json::from_str(&text).map_err(|e| {
            Error::precondition(format!("{} is not valid settings: {e}", path.display()))
        })
    }

    /// The pair the two wrappers are initialized against, refused when both name one feed,
    /// because two wrappers pricing different assets cannot read one stream. Whether a feed is
    /// required or refused belongs to the mode, which the initialize phase enforces.
    pub fn check_feed_ids(&self) -> Result<()> {
        let (vtoken_oracle, stablecoin_oracle) = (
            &self.vault.initial_config.vtoken_oracle,
            &self.vault.initial_config.stablecoin_oracle,
        );
        if let (Some(vtoken), Some(stablecoin)) = (vtoken_oracle.feed_id, stablecoin_oracle.feed_id)
        {
            if vtoken_oracle.mode == stablecoin_oracle.mode && vtoken == stablecoin {
                return Err(Error::precondition(format!(
                    "initialConfig.vtokenOracle.feedId and initialConfig.stablecoinOracle.feedId \
                     are both {vtoken} — the two wrappers price different assets"
                )));
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    // The happy path is covered by the CI smoke test (helm/protocol-init/values-ci.yaml).
    use super::*;
    use anchor_lang::prelude::Pubkey;
    use rstest::rstest;

    const MINT: &str = "EQMKaXL8b2vyh8j7pngEgXv4JxcScJAF4TH4xR6cxgSf";
    const FEE_RECIPIENT: &str = "2fFVWof7Venf3F9CTaM32kRxLpKb8npU7wNzUzSRpmCz";
    const OFFRAMP: &str = "643TNoBZTMQqXAuXKiX4vgMYeERJpsUugQXexiZ2LsSS";
    const INIT_AUTHORITY: &str = "AokSwM7z3koatviZ1AxRU8mGT95WE25AqvUz4gnhQ9K3";
    const UPGRADE_AUTHORITY: &str = "EsDPSVasEFARzybzvxiS8SrgdNDjZrDG4ZDYZ2Q5PJEF";
    const SWEEP_DESTINATION: &str = "37QpKsSQponzRz77A4pLNFSB1siUc1NrMoiqRqPVquXU";
    const SOURCE_ACCOUNT: &str = "HExrWEj2rBHut6KJjsRSmP1WxWA1BtVRmSf3FmPcJcob";
    const LOCAL_ORACLE: &str = r#""mode":"local""#;

    /// A complete document, so a test names only what it is about.
    fn document(custodied: &str, vtoken_oracle: &str, stablecoin_oracle: &str) -> String {
        format!(
            r#"{{
              "initAuthority": "{INIT_AUTHORITY}",
              "upgradeAuthority": "{UPGRADE_AUTHORITY}",
              "sweepDestination": "{SWEEP_DESTINATION}",
              "expiryWindowMinutes": 43200,
              "vault": {{
                "stablecoinMint": "{MINT}",
                "initialConfig": {{
                  "entryFeeBps": 50,
                  "exitFeeBps": 50,
                  "priceToleranceBps": 100,
                  "minInvestment": 1000000,
                  "feeRecipientOwner": "{FEE_RECIPIENT}",
                  "offrampDestinationOwner": "{OFFRAMP}",
                  "vtokenOracle": {{
                    "stalenessThresholdSeconds": 5529600,
                    {vtoken_oracle} }},
                  "stablecoinOracle": {{
                    "stalenessThresholdSeconds": 5529600,
                    {stablecoin_oracle} }}
                }}
              }},
              "custodiedSigners": {{{custodied}}}
            }}"#
        )
    }

    fn minimal_document() -> String {
        document("", LOCAL_ORACLE, LOCAL_ORACLE)
    }

    fn with_oracles(vtoken: &str, stablecoin: &str) -> Settings {
        json::from_str::<Settings>(&document("", vtoken, stablecoin)).expect("parses")
    }

    fn chainlink(feed_id: &str) -> String {
        format!(r#""mode":"chainlinkcache","feedId":"{feed_id}""#)
    }

    fn feed(last_byte: u8) -> String {
        format!("{}{last_byte:02x}", "00".repeat(31))
    }

    #[test]
    fn reads_the_optional_vtoken_identity() {
        let document = minimal_document().replace(
            &format!(r#""stablecoinMint": "{MINT}""#),
            &format!(
                r#""stablecoinMint": "{MINT}", "vtokenName": "EPIC", "vtokenSymbol": "vEPIC",
                "vtokenUri": "https://example.com/vtoken.json""#
            ),
        );
        let vault = json::from_str::<Settings>(&document).expect("parses").vault;
        assert_eq!(vault.vtoken_name, "EPIC");
        assert_eq!(vault.vtoken_symbol, "vEPIC");
        assert_eq!(vault.vtoken_uri, "https://example.com/vtoken.json");
    }

    #[test]
    fn rejects_a_missing_initial_config_setting() {
        let error =
            json::from_str::<Settings>(&minimal_document().replace(r#""entryFeeBps": 50,"#, ""))
                .expect_err("rejected");
        assert!(error.to_string().contains("entryFeeBps"), "{error}");
    }

    #[rstest]
    #[case::stablecoin_mint(minimal_document().replace(MINT, "nope"))]
    #[case::custodied_signer(document(
        r#""pause":{"address":"nope"}"#,
        LOCAL_ORACLE,
        LOCAL_ORACLE
    ))]
    fn rejects_a_malformed_address(#[case] document: String) {
        json::from_str::<Settings>(&document).expect_err("rejected");
    }

    #[test]
    fn rejects_an_unknown_key() {
        let error = json::from_str::<Settings>(
            &minimal_document().replace("\"minInvestment\"", "\"minInvestments\""),
        )
        .expect_err("rejected");
        assert!(error.to_string().contains("minInvestments"), "{error}");
    }

    #[test]
    fn can_read_pyth_oracle_config() {
        with_oracles(
            &format!(
                r#""mode":"pyth","feedId":"0x{}","sourceAccount":"{SOURCE_ACCOUNT}""#,
                feed(1)
            ),
            LOCAL_ORACLE,
        );
    }

    #[test]
    fn reads_a_feed_id_with_or_without_the_hex_prefix() {
        with_oracles(&chainlink(&format!("0x{}", feed(1))), &chainlink(&feed(2)))
            .check_feed_ids()
            .expect("distinct feeds");
    }

    #[rstest]
    #[case::spelled_the_same(format!("0x{}", feed(1)), format!("0x{}", feed(1)))]
    #[case::with_and_without_prefix(format!("0x{}", feed(1)), feed(1))]
    fn rejects_one_feed_id_for_both_wrappers(#[case] vtoken: String, #[case] stablecoin: String) {
        let error = with_oracles(&chainlink(&vtoken), &chainlink(&stablecoin))
            .check_feed_ids()
            .expect_err("rejected");
        assert!(
            error.to_string().contains("price different assets"),
            "{error}"
        );
    }

    #[test]
    fn accepts_one_feed_id_for_both_wrappers_if_different_oracles() {
        let feed_id = format!("0x{}", feed(1));
        let pyth = format!(
            r#""mode":"pyth","feedId":"{feed_id}","sourceAccount":"{}""#,
            Pubkey::default()
        );
        assert!(with_oracles(&chainlink(&feed_id), &pyth)
            .check_feed_ids()
            .is_ok());
    }
}
