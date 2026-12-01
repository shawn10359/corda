//! Who signs each rbac-proxied instruction, and what bounds how long a signed
//! transaction stays landable.
//!
//! The signer follows from the instruction's grant in the vault authority's `permissions`
//! table, read when the transaction is prepared; see
//! [`BackendSigningSettings::instruction_signer`]. The config only lists the keys, wallets and
//! multisigs a grant may name.
//!
//! Two mechanisms drive most of what follows. The rbac program takes an `expires_at`
//! on every proxy and has no "no expiry" value: 0 reads as already expired, and
//! anything past the vault authority's `expiry_window_seconds` is rejected, so every
//! transaction needs a deadline whether or not one matters. For most it does not,
//! because a recent blockhash expires after ~150 slots (~30s at 200ms slots) and
//! bounds them first. A durable-nonce transaction has no blockhash to expire, which
//! is the one case where the configured deadline is the real bound — and so also the
//! stale-approval window, since an approved-but-unlanded transaction stays landable
//! for exactly that long.

use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

use anchor_lang::prelude::Pubkey;
use serde::Deserialize;
use solana_common::json::Base58Pubkey;
use solana_keypair::{Keypair, Signer};

use super::{read_keypair, require_non_empty};
use crate::instructions::{Custodiable, VaultInstruction};

/// Placeholder `expires_at` TTL for a proxy that is **not** on a durable nonce, where
/// the blockhash is the real bound.
pub const BLOCKHASH_BOUNDED_TTL_MINUTES: u64 = 5;

/// What bounds how long a transaction stays landable, and so what its signed
/// `expires_at` has to say.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SignerWindow {
    /// The deadline itself, this many minutes ahead.
    Deadline(u64),
    /// The blockhash — see [`BLOCKHASH_BOUNDED_TTL_MINUTES`].
    Blockhash,
    /// The longest the vault authority allows. A Squads deadline is checked when the
    /// proposal executes, after every approval, so anything shorter only risks
    /// failing there.
    AuthorityCeiling,
}

/// Minutes in the config and everywhere in this backend; seconds only in the
/// instruction argument, which is what this is for.
pub fn ttl_minutes_to_seconds(minutes: u64) -> i64 {
    // Saturating: a config large enough to overflow would otherwise wrap to a
    // deadline in the past, which reads as "already expired" rather than as the
    // misconfiguration it is.
    i64::try_from(minutes.saturating_mul(60)).unwrap_or(i64::MAX)
}

/// How the backend obtains a signature for one RBAC instruction.
///
/// `Arc` because these settings live in `AppState`, which axum clones per request:
/// `Keypair` is neither `Clone` nor worth duplicating per instruction.
#[derive(Debug, Clone)]
pub enum InstructionSigner {
    /// The backend signs locally with a mounted keypair and submits.
    Local(Arc<Keypair>),
    /// The backend never signs the proxy: it builds the transaction for `address` to
    /// sign, against a durable nonce.
    Custody {
        address: Pubkey,
        nonce_authority: Arc<Keypair>,
    },
    /// The backend builds a SquadsV4 proposal instead of the proxy. The instruction
    /// runs later, under the multisig's vault PDA, once members approve and execute it.
    ///
    /// The route's proposer signs the proposal, built against a durable nonce, and needs
    /// `Initiate` permission in the multisig. It is not the address rbac grants to; see
    /// [`SquadsRoute::vault`].
    Squads {
        route: SquadsRoute,
        nonce_authority: Arc<Keypair>,
    },
}

impl InstructionSigner {
    pub fn nonce_authority(&self) -> Option<&Arc<Keypair>> {
        match self {
            Self::Local(_) => None,
            Self::Custody {
                nonce_authority, ..
            }
            | Self::Squads {
                nonce_authority, ..
            } => Some(nonce_authority),
        }
    }

    /// Where a `Squads` signer's proposals go, or `None` for any other signer.
    pub fn squads_route(&self) -> Option<SquadsRoute> {
        match self {
            Self::Squads { route, .. } => Some(*route),
            Self::Local(_) | Self::Custody { .. } => None,
        }
    }
}

/// Where one instruction's proposal goes, and who opens it. `vault_index` picks which
/// of the multisig's vaults executes it, which is what makes [`Self::vault`]
/// derivable.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SquadsRoute {
    pub multisig: Pubkey,
    pub vault_index: u8,
    pub proposer: Pubkey,
}

impl SquadsRoute {
    /// The address rbac grants the instruction to, which is what executes it.
    pub fn vault(&self) -> Pubkey {
        program_clients::squads::vault_pda(self.multisig, self.vault_index)
    }
}

/// One entry of the top-level `custody_wallets` list.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RawCustodyWallet {
    address: Base58Pubkey,
    /// Minutes a transaction stays landable once this wallet signs it.
    durable_nonce_ttl_minutes: u64,
}

#[cfg(test)]
impl RawCustodyWallet {
    pub(super) fn new(address: Pubkey, durable_nonce_ttl_minutes: u64) -> Self {
        Self {
            address: address.into(),
            durable_nonce_ttl_minutes,
        }
    }
}

/// One entry of the top-level `squads` list: which of a multisig's vaults holds the
/// grants proposed to it, and who proposes them.
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RawSquad {
    multisig: Base58Pubkey,
    /// The vault that holds the rbac grants.
    vault_index: u8,
    /// The wallet that signs the proposal transaction. It needs `Initiate` permission
    /// in the multisig.
    proposer: Base58Pubkey,
}

impl From<&RawSquad> for SquadsRoute {
    fn from(squad: &RawSquad) -> Self {
        Self {
            multisig: *squad.multisig,
            vault_index: squad.vault_index,
            proposer: *squad.proposer,
        }
    }
}

#[cfg(test)]
impl RawSquad {
    pub(super) fn new(multisig: Pubkey, vault_index: u8, proposer: Pubkey) -> Self {
        Self {
            multisig: multisig.into(),
            vault_index,
            proposer: proposer.into(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct BackendSigningSettings {
    /// Signs the two vToken whitelist instructions, which the KYC webhook submits.
    vtoken_whitelist: Arc<Keypair>,
    /// Signs every transaction this backend builds, whoever authorizes the operation,
    /// so no operator or custody wallet has to hold SOL.
    payer: Arc<Keypair>,
    /// The authority on every nonce account this backend uses.
    nonce_authority: Arc<Keypair>,
    /// Minutes a transaction stays landable once a custody wallet signs it, keyed by the
    /// wallet.
    custody_ttl_minutes: BTreeMap<Pubkey, u64>,
    /// The top-level `squads` list, keyed by the vault PDA that holds each multisig's grants.
    squads: BTreeMap<Pubkey, SquadsRoute>,
}

impl BackendSigningSettings {
    pub(super) fn from_raw(
        nonce_authority_keypair_path: &str,
        payer_keypair_path: &str,
        vtoken_whitelist_keypair_path: &str,
        custody_wallets: &[RawCustodyWallet],
        squads: &[RawSquad],
    ) -> Result<Self, String> {
        // Loaded here rather than per request, so an unreadable file fails at startup
        // instead of when an operator first runs that operation.
        let payer = read_signing_keypair("payer_keypair_path", payer_keypair_path)?;
        let nonce_authority =
            read_signing_keypair("nonce_authority_keypair_path", nonce_authority_keypair_path)?;
        let vtoken_whitelist = read_signing_keypair(
            "vtoken_whitelist_keypair_path",
            vtoken_whitelist_keypair_path,
        )?;
        let custody_ttl_minutes = custody_ttl_minutes_by_address(custody_wallets)?;
        // The backend holds these keys, so neither may also be a wallet that authorizes an
        // operation.
        reject_backend_key_as_wallet(custody_wallets, squads, "payer", payer.pubkey())?;
        reject_backend_key_as_wallet(
            custody_wallets,
            squads,
            "nonce authority",
            nonce_authority.pubkey(),
        )?;

        Ok(Self {
            vtoken_whitelist,
            payer,
            nonce_authority,
            custody_ttl_minutes,
            squads: squads_by_vault(squads)?,
        })
    }

    /// Returns the signer for `instruction` when it is granted to `grant`:
    ///
    /// - `None` for a grant to nobody
    /// - a local signer for a whitelist instruction granted to the vToken whitelist key
    /// - a custody signer for a wallet in `custody_wallets`
    /// - a Squads signer for the vault of a multisig in `squads`
    ///
    /// Errs on any other grant, on a whitelist instruction granted to anything but the
    /// whitelist key, and on any other instruction granted to the whitelist key.
    pub fn instruction_signer(
        &self,
        instruction: VaultInstruction,
        grant: Pubkey,
    ) -> Result<Option<InstructionSigner>, String> {
        if grant == Pubkey::default() {
            return Ok(None);
        }
        if let Some(whitelist_signer) = self.check_whitelist_signer(instruction, grant)? {
            return Ok(Some(whitelist_signer));
        }
        let nonce_authority = Arc::clone(&self.nonce_authority);
        if grant.is_on_curve() {
            if !self.custody_ttl_minutes.contains_key(&grant) {
                return Err(format!(
                    "granted to wallet {grant}, which has no entry in `custody_wallets`, so \
                     nothing names its window"
                ));
            }
            return Ok(Some(InstructionSigner::Custody {
                address: grant,
                nonce_authority,
            }));
        }
        let route = self.squads.get(&grant).ok_or_else(|| {
            format!("granted to {grant}, which is the vault of no multisig in `squads`")
        })?;
        Ok(Some(InstructionSigner::Squads {
            route: *route,
            nonce_authority,
        }))
    }

    fn check_whitelist_signer(
        &self,
        instruction: VaultInstruction,
        grant: Pubkey,
    ) -> Result<Option<InstructionSigner>, String> {
        let whitelist_signer = self.vtoken_whitelist.pubkey();
        match (instruction.custodiable(), grant == whitelist_signer) {
            (Custodiable::LocalOnly, true) => Ok(Some(InstructionSigner::Local(Arc::clone(
                &self.vtoken_whitelist,
            )))),
            (Custodiable::LocalOnly, false) => Err(format!(
                "granted to {grant}, but the KYC webhook signs it with the vToken whitelist key \
                 {whitelist_signer}"
            )),
            (Custodiable::Yes, true) => Err(format!(
                "granted to the backend-only vToken whitelist key {whitelist_signer}"
            )),
            (Custodiable::Yes, false) => Ok(None),
        }
    }

    /// Address the KYC webhook whitelists with, which `/api/curator/config` reports.
    pub fn whitelist_signer_address(&self) -> Pubkey {
        self.vtoken_whitelist.pubkey()
    }

    pub fn vtoken_whitelist(&self) -> &Keypair {
        &self.vtoken_whitelist
    }

    /// Reported by `/api/curator/config`, so the balance the deployment depends on is
    /// discoverable from a running instance rather than the deploy that made it.
    pub fn payer_address(&self) -> Pubkey {
        self.payer.pubkey()
    }

    pub fn payer(&self) -> &Keypair {
        &self.payer
    }

    /// What bounds a transaction `signer` authorizes.
    pub fn window(&self, signer: &InstructionSigner) -> SignerWindow {
        match signer {
            InstructionSigner::Custody { address, .. } => SignerWindow::Deadline(
                *self
                    .custody_ttl_minutes
                    .get(address)
                    .expect("instruction_signer only names a listed custody wallet"),
            ),
            InstructionSigner::Local(_) => SignerWindow::Blockhash,
            InstructionSigner::Squads { .. } => SignerWindow::AuthorityCeiling,
        }
    }

    #[cfg(test)]
    pub(crate) fn nonce_authority_address(&self) -> Pubkey {
        self.nonce_authority.pubkey()
    }

    /// Settings with `whitelist` as the whitelist key, `custody_wallet` as the one custody
    /// wallet, and no multisigs.
    #[cfg(test)]
    pub(super) fn for_tests(whitelist: Keypair, custody_wallet: Pubkey) -> Self {
        Self {
            vtoken_whitelist: Arc::new(whitelist),
            payer: Arc::new(Keypair::new()),
            nonce_authority: Arc::new(Keypair::new()),
            custody_ttl_minutes: BTreeMap::from([(custody_wallet, 60)]),
            squads: BTreeMap::new(),
        }
    }
}

fn read_signing_keypair(field: &str, path: &str) -> Result<Arc<Keypair>, String> {
    require_non_empty(field, path)?;
    read_keypair(path)
        .map(Arc::new)
        .map_err(|error| format!("`{field}`: {error}"))
}

/// Indexes the top-level `custody_wallets` list by address, refusing a wallet listed
/// twice or with a zero window.
fn custody_ttl_minutes_by_address(
    custody_wallets: &[RawCustodyWallet],
) -> Result<BTreeMap<Pubkey, u64>, String> {
    let mut by_address = BTreeMap::new();
    for (index, wallet) in custody_wallets.iter().enumerate() {
        if wallet.durable_nonce_ttl_minutes == 0 {
            return Err(format!(
                "`custody_wallets[{index}]`: `durable_nonce_ttl_minutes` must be greater than 0"
            ));
        }
        if by_address
            .insert(*wallet.address, wallet.durable_nonce_ttl_minutes)
            .is_some()
        {
            return Err(format!(
                "`custody_wallets[{index}]`: {} is listed more than once",
                wallet.address
            ));
        }
    }
    Ok(by_address)
}

fn reject_backend_key_as_wallet(
    custody_wallets: &[RawCustodyWallet],
    squads: &[RawSquad],
    key_name: &str,
    key: Pubkey,
) -> Result<(), String> {
    let is_signing_wallet = custody_wallets.iter().any(|wallet| *wallet.address == key)
        || squads.iter().any(|squad| *squad.proposer == key);
    if is_signing_wallet {
        Err(format!(
            "the {key_name} {key} must not be a custody wallet or proposer"
        ))
    } else {
        Ok(())
    }
}

/// Indexes the top-level `squads` list by the vault PDA each multisig's grants are held
/// by, refusing a multisig listed twice or one whose proposer is its own vault.
fn squads_by_vault(squads: &[RawSquad]) -> Result<BTreeMap<Pubkey, SquadsRoute>, String> {
    let mut by_vault = BTreeMap::new();
    let mut multisigs = BTreeSet::new();
    for (index, squad) in squads.iter().enumerate() {
        let route = SquadsRoute::from(squad);
        // One being the other would mean the proposing wallet also holds the vault's
        // permission.
        let vault = route.vault();
        if route.proposer == vault {
            return Err(format!(
                "`squads[{index}]`: proposer is the multisig's own vault {vault}"
            ));
        }
        if !multisigs.insert(route.multisig) {
            return Err(format!(
                "`squads[{index}]`: multisig {} is listed more than once",
                route.multisig
            ));
        }
        by_vault.insert(vault, route);
    }
    Ok(by_vault)
}

#[cfg(test)]
mod from_raw {
    use rstest::rstest;

    use super::super::tests::{shared_nonce_authority, shared_payer, shared_signer};
    use super::*;

    const MULTISIG: Pubkey = Pubkey::new_from_array([1; 32]);
    const WALLET: Pubkey = Pubkey::new_from_array([2; 32]);

    #[rstest]
    fn every_signing_keypair_path_is_required_and_read(
        #[values("nonce_authority_keypair_path", "vtoken_whitelist_keypair_path")] field: &str,
    ) {
        let with = |path: &str| {
            let (nonce_authority, whitelist) = match field {
                "nonce_authority_keypair_path" => (path, shared_signer().0.as_str()),
                _ => (shared_nonce_authority().0.as_str(), path),
            };
            BackendSigningSettings::from_raw(
                nonce_authority,
                &shared_payer().0,
                whitelist,
                &[],
                &[],
            )
        };

        let error = with("").expect_err("an empty path is refused");
        assert_eq!(error, format!("config `{field}` must not be empty"));

        let error = with("/nonexistent/key.json").expect_err("an unreadable file is refused");
        assert!(error.contains(field), "{error}");
    }

    #[test]
    fn a_proposer_that_is_its_multisigs_own_vault_is_refused() {
        let vault = program_clients::squads::vault_pda(MULTISIG, 0);
        let error = settings(&[], &[RawSquad::new(MULTISIG, 0, vault)]).expect_err("refused");
        assert!(error.contains("`squads[0]`"), "{error}");
        assert!(error.contains("own vault"), "{error}");
    }

    #[test]
    fn a_multisig_listed_twice_is_refused() {
        let error = settings(
            &[],
            &[
                RawSquad::new(MULTISIG, 0, Pubkey::new_unique()),
                RawSquad::new(MULTISIG, 1, Pubkey::new_unique()),
            ],
        )
        .expect_err("refused");
        assert!(error.contains("`squads[1]`"), "{error}");
    }

    #[rstest]
    #[case::nonce_authority_as_custody_wallet(
        vec![RawCustodyWallet::new(shared_nonce_authority().1, 60)],
        vec![],
        "nonce authority",
        shared_nonce_authority().1
    )]
    #[case::nonce_authority_as_proposer(
        vec![],
        vec![RawSquad::new(MULTISIG, 0, shared_nonce_authority().1)],
        "nonce authority",
        shared_nonce_authority().1
    )]
    #[case::payer_as_custody_wallet(
        vec![RawCustodyWallet::new(shared_payer().1, 60)],
        vec![],
        "payer",
        shared_payer().1
    )]
    #[case::payer_as_proposer(
        vec![],
        vec![RawSquad::new(MULTISIG, 0, shared_payer().1)],
        "payer",
        shared_payer().1
    )]
    fn a_signing_wallet_may_not_be_a_backend_key(
        #[case] custody_wallets: Vec<RawCustodyWallet>,
        #[case] squads: Vec<RawSquad>,
        #[case] key_name: &str,
        #[case] key: Pubkey,
    ) {
        let error = settings(&custody_wallets, &squads).expect_err("refused");
        assert!(
            error.contains(&format!("the {key_name} {key} must not be")),
            "{error}"
        );
    }

    #[rstest]
    #[case::zero_window(RawCustodyWallet::new(Pubkey::new_unique(), 0), "greater than 0")]
    #[case::listed_twice(RawCustodyWallet::new(WALLET, 240), "more than once")]
    fn a_misconfigured_custody_wallet_is_refused(
        #[case] second: RawCustodyWallet,
        #[case] mentions: &str,
    ) {
        let error =
            settings(&[RawCustodyWallet::new(WALLET, 60), second], &[]).expect_err("refused");
        assert!(error.contains("`custody_wallets[1]`"), "{error}");
        assert!(error.contains(mentions), "{error}");
    }

    fn settings(
        custody_wallets: &[RawCustodyWallet],
        squads: &[RawSquad],
    ) -> Result<BackendSigningSettings, String> {
        BackendSigningSettings::from_raw(
            &shared_nonce_authority().0,
            &shared_payer().0,
            &shared_signer().0,
            custody_wallets,
            squads,
        )
    }
}

#[cfg(test)]
mod instruction_signer {
    use rstest::rstest;

    use super::super::tests::{shared_nonce_authority, shared_payer, shared_signer};
    use super::*;

    const MULTISIG: Pubkey = Pubkey::new_from_array([1; 32]);

    #[test]
    fn the_default_key_means_closed() {
        let settings = settings_with(&[], &[]);
        assert!(settings
            .instruction_signer(VaultInstruction::Pause, Pubkey::default())
            .expect("closed is not an error")
            .is_none());
    }

    #[rstest]
    fn the_whitelist_key_signs_the_whitelist_instructions_locally(
        #[values(
            VaultInstruction::AddToVtokenWhitelist,
            VaultInstruction::RemoveFromVtokenWhitelist
        )]
        instruction: VaultInstruction,
    ) {
        let settings = settings_with(&[], &[]);
        let signer = settings
            .instruction_signer(instruction, shared_signer().1)
            .expect("signable")
            .expect("granted");
        assert!(matches!(signer, InstructionSigner::Local(_)));
        assert_eq!(settings.window(&signer), SignerWindow::Blockhash);
    }

    #[test]
    fn a_listed_wallet_is_a_custody_signer_with_its_own_window() {
        let (curators, guardians) = (wallet(), wallet());
        let settings = settings_with(&[(curators, 30), (guardians, 240)], &[]);
        let window = |grant| {
            let signer = settings
                .instruction_signer(VaultInstruction::Pause, grant)
                .expect("signable")
                .expect("granted");
            assert!(signer.nonce_authority().is_some());
            settings.window(&signer)
        };
        assert_eq!(window(curators), SignerWindow::Deadline(30));
        assert_eq!(window(guardians), SignerWindow::Deadline(240));
    }

    #[test]
    fn a_listed_multisigs_vault_routes_through_its_entry() {
        let proposer = wallet();
        let settings = settings_with(&[], &[RawSquad::new(MULTISIG, 3, proposer)]);
        let signer = settings
            .instruction_signer(
                VaultInstruction::Pause,
                program_clients::squads::vault_pda(MULTISIG, 3),
            )
            .expect("signable")
            .expect("granted");
        assert_eq!(
            signer.squads_route(),
            Some(SquadsRoute {
                multisig: MULTISIG,
                vault_index: 3,
                proposer,
            })
        );
        assert_eq!(settings.window(&signer), SignerWindow::AuthorityCeiling);
    }

    #[rstest]
    #[case::unlisted_wallet(wallet(), "no entry in `custody_wallets`")]
    #[case::unlisted_multisig_vault(
        program_clients::squads::vault_pda(MULTISIG, 1),
        "vault of no multisig"
    )]
    fn an_unsignable_grant_is_refused_naming_it(#[case] grant: Pubkey, #[case] mentions: &str) {
        let settings = settings_with(&[], &[RawSquad::new(MULTISIG, 0, wallet())]);
        let error = settings
            .instruction_signer(VaultInstruction::Pause, grant)
            .expect_err("refused");
        assert!(error.contains(&grant.to_string()), "{error}");
        assert!(error.contains(mentions), "{error}");
    }

    #[rstest]
    fn a_whitelist_instruction_takes_only_the_whitelist_key(
        #[values(
            VaultInstruction::AddToVtokenWhitelist,
            VaultInstruction::RemoveFromVtokenWhitelist
        )]
        instruction: VaultInstruction,
    ) {
        let custody_wallet = wallet();
        let settings = settings_with(&[(custody_wallet, 60)], &[]);
        let error = settings
            .instruction_signer(instruction, custody_wallet)
            .expect_err("refused");
        assert!(error.contains("vToken whitelist key"), "{error}");
    }

    #[test]
    fn any_other_instruction_granted_to_the_whitelist_key_is_refused() {
        let settings = settings_with(&[], &[]);
        let error = settings
            .instruction_signer(VaultInstruction::Pause, shared_signer().1)
            .expect_err("refused");
        assert!(error.contains(&shared_signer().1.to_string()), "{error}");
    }

    fn wallet() -> Pubkey {
        Keypair::new().pubkey()
    }

    fn settings_with(
        custody_wallets: &[(Pubkey, u64)],
        squads: &[RawSquad],
    ) -> BackendSigningSettings {
        let custody_wallets: Vec<RawCustodyWallet> = custody_wallets
            .iter()
            .map(|&(address, minutes)| RawCustodyWallet::new(address, minutes))
            .collect();
        BackendSigningSettings::from_raw(
            &shared_nonce_authority().0,
            &shared_payer().0,
            &shared_signer().0,
            &custody_wallets,
            squads,
        )
        .expect("settings")
    }
}
