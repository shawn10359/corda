//! End-to-end harness for `solana-test-validator`-backed rbac tests.
//! Sets the workspace's vault + oracle + token infrastructure up to the
//! point where the caller can [`ValidatorSession::bind_vault`] and then
//! [`ValidatorSession::grant`] their preferred permission table.

use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::solana_program::system_program;
use anchor_lang::Discriminator;
use anchor_spl::associated_token::{
    get_associated_token_address,
    spl_associated_token_account::instruction::create_associated_token_account_idempotent,
};
use derive_more::{Deref, DerefMut};
use test_support::ValidatorRpc;
use vault_core::attestation::{AttestationAction, AttestationBuildRequest, AttestationWitness};

use super::*;

/// Fresh vault on the shared validator with a $1 local-mode oracle, ready
/// for `bind_vault`. The programs are assumed already deployed per
/// `Anchor.toml`. PDAs are derived on demand from `vault_id`; mint and
/// token-account addresses are read off the `Vault` account.
#[derive(Deref, DerefMut)]
pub struct ValidatorSession {
    #[deref]
    #[deref_mut]
    rpc: ValidatorRpc,
    /// Pre-bind vault authority. Used only during construction (to sign
    /// `initialize_vault` and the oracle setup) and by
    /// [`Self::bind_vault`] (to sign `bind_vault`).
    bootstrap: Keypair,
    /// Stored as `Vault::compliance_authority`. Signs every Ed25519
    /// compliance-attestation instruction in the test body.
    pub compliance_authority: Keypair,
    stablecoin_mint_authority: Keypair,
    vault_id: u64,
    vtoken_oracle_id: u64,
    stablecoin_oracle_id: u64,
}

impl ValidatorSession {
    /// `None` (with a `[skip]` line to stderr) when `ANCHOR_PROVIDER_URL`
    /// is unset, so the test reports passed rather than failing under a
    /// plain `cargo nextest run`. Otherwise sets up everything short of
    /// `bind_vault`; the caller runs that via [`Self::bind_vault`] and
    /// then layers on permissions via [`Self::grant`].
    pub fn try_new() -> Option<Self> {
        let session = Self {
            rpc: ValidatorRpc::try_from_env()?,
            bootstrap: Keypair::new(),
            compliance_authority: Keypair::new(),
            stablecoin_mint_authority: Keypair::new(),
            vault_id: rand::random(),
            vtoken_oracle_id: rand::random(),
            stablecoin_oracle_id: rand::random(),
        };

        // Fund bootstrap so it can sign `initialize_vault` / `bind_vault`.
        session.transfer_sol(&session.bootstrap.pubkey(), 1_000_000_000);
        // Fund compliance_authority so it can also submit whitelist txs
        // when a test grants it that RBAC permission.
        session.transfer_sol(&session.compliance_authority.pubkey(), 100_000_000);

        // Stablecoin mint under a throwaway authority retained on `session` so we can mint at will.
        let stablecoin_mint =
            session.create_mint(&session.stablecoin_mint_authority.pubkey(), None, 6);

        // vToken: created under a transient deployer key, then mint+freeze
        // authority handed off to the vault PDA. `initialize_vault` validates
        // the handoff downstream.
        let vtoken_deployer = session.fund_new_keypair(100_000_000);
        let vtoken_mint = Keypair::new();
        let vtoken_vault = protocol_setup::token::create_vtoken_mint_and_ata(
            &session.client,
            &vtoken_mint,
            &vtoken_deployer,
            session.vault(),
            None,
            &session.payer,
        )
        .expect("create vtoken mint under the vault");
        let vtoken_mint = vtoken_mint.pubkey();

        let vault = session.vault();
        let stablecoin_vault = session.create_token_account(stablecoin_mint, vault);
        let fee_treasury = Keypair::new();
        let offramp_treasury = Keypair::new();
        let fee_recipient = session.create_token_account(stablecoin_mint, fee_treasury.pubkey());
        let offramp_destination =
            session.create_token_account(stablecoin_mint, offramp_treasury.pubkey());

        // Seed both local-mode oracles at $1 so the share math succeeds in the
        // settle_* / create_redemption_proposal CPIs into `get_vtoken_price`.
        // Must precede `initialize_vault`, which validates that each oracle
        // config is a live `OracleWrapper` account owned by the oracle program.
        session.init_test_mode_oracle();

        session.run_initialize_vault(
            stablecoin_mint,
            vtoken_mint,
            stablecoin_vault,
            vtoken_vault,
            fee_recipient,
            offramp_destination,
        );

        Some(session)
    }

    pub fn vault(&self) -> Pubkey {
        vault_pda(self.vault_id).0
    }

    pub fn vault_authority(&self) -> Pubkey {
        vault_authority_pda(self.vault())
    }

    fn oracle_ids(&self) -> protocol_setup::OracleIds {
        protocol_setup::OracleIds {
            vtoken: self.vtoken_oracle_id,
            stablecoin: self.stablecoin_oracle_id,
        }
    }

    fn oracle_config(&self) -> Pubkey {
        oracle_wrapper_pda(self.vtoken_oracle_id)
    }

    fn stablecoin_oracle_config(&self) -> Pubkey {
        oracle_wrapper_pda(self.stablecoin_oracle_id)
    }

    fn vtoken_feed(&self) -> Pubkey {
        price_feed_pda(self.vtoken_oracle_id)
    }

    fn stablecoin_feed(&self) -> Pubkey {
        price_feed_pda(self.stablecoin_oracle_id)
    }

    /// Mint and fund a fresh `rbac_admin` keypair, then run `bind_vault`
    /// to transfer authority to it. On success returns the keypair; the
    /// caller passes it back into [`Self::grant`] to lay out the
    /// permission table.
    ///
    /// Rent comes back to `payer`, mirroring a deployment where the key that
    /// funds the accounts is the key reclaimed rent goes to.
    pub fn bind_vault(&self) -> Result<Keypair, String> {
        let rbac_admin = self.fund_new_keypair(100_000_000);
        protocol_setup::rbac::ensure_bound(
            &self.client,
            &PROGRAM_IDS,
            self.vault(),
            &self.payer,
            &self.bootstrap,
            &rbac_admin,
            protocol_setup::rbac::BindSettings {
                // Uncapped: tests that care about the expiry ceiling set it explicitly.
                expiry_window_seconds: 0,
                rent_destination: self.payer.pubkey(),
            },
        )
        .map_err(|e| e.to_string())?;
        Ok(rbac_admin)
    }

    /// Grant `authority` permission to invoke each vault instruction in
    /// `discriminators`. The vault must already be bound; the rbac admin signs.
    pub fn grant(
        &self,
        rbac_admin: &Keypair,
        discriminators: &[&[u8]],
        authority: Pubkey,
    ) -> Result<(), String> {
        let bytes: Vec<u8> = discriminators
            .iter()
            .map(|discriminator| {
                // Sanity check: vault instructions have single-byte discriminators
                assert_eq!(discriminator.len(), 1);
                discriminator[0]
            })
            .collect();
        protocol_setup::rbac::grant(
            &self.client,
            &PROGRAM_IDS,
            self.vault_authority(),
            &self.payer,
            rbac_admin,
            &bytes,
            authority,
        )
        .map_err(|e| e.to_string())
    }

    /// Idempotently create the stablecoin associated token account for `owner`
    /// and mint `amount` into it. Returns the ATA pubkey.
    /// `stablecoin_mint_authority` has no SOL — `payer` covers the fee and
    /// `stablecoin_mint_authority` only co-signs to authorise the mint.
    pub fn mint_stablecoin(&self, owner: Pubkey, amount: u64) -> Pubkey {
        let stablecoin_mint = self.read_vault().stablecoin_mint;
        let token_account = get_associated_token_address(&owner, &stablecoin_mint);
        let create_ata_ix = create_associated_token_account_idempotent(
            &self.payer.pubkey(),
            &owner,
            &stablecoin_mint,
            &spl_token::ID,
        );
        let mint_ix = spl_token::instruction::mint_to(
            &spl_token::ID,
            &stablecoin_mint,
            &token_account,
            &self.stablecoin_mint_authority.pubkey(),
            &[],
            amount,
        )
        .unwrap();
        self.send_and_confirm(
            &[create_ata_ix, mint_ix],
            &[&self.payer, &self.stablecoin_mint_authority],
        );
        token_account
    }

    /// Derive (but don't create) the associated token account that holds
    /// the vault's stablecoin for `owner`. The account is created on demand
    /// inside [`Self::mint_stablecoin`].
    pub fn stablecoin_account(&self, owner: Pubkey) -> Pubkey {
        let stablecoin_mint = self.read_vault().stablecoin_mint;
        get_associated_token_address(&owner, &stablecoin_mint)
    }

    /// Derive (but don't create) the associated token account that holds
    /// the vault's vTokens for `owner`. The account is created on demand
    /// inside [`Self::settle_investment`].
    pub fn vtoken_account(&self, owner: Pubkey) -> Pubkey {
        let vtoken_mint = self.read_vault().vtoken_mint;
        get_associated_token_address(&owner, &vtoken_mint)
    }

    /// vToken balance held by `owner`'s ATA. Panics if the ATA hasn't
    /// been created yet.
    pub fn vtoken_balance(&self, owner: Pubkey) -> u64 {
        self.get_spl_account(self.vtoken_account(owner)).amount
    }

    /// stablecoin balance held by `owner`'s ATA. Panics if the ATA hasn't been
    /// created yet.
    pub fn stablecoin_balance(&self, owner: Pubkey) -> u64 {
        self.get_spl_account(self.stablecoin_account(owner)).amount
    }

    pub fn build_attestation(
        &self,
        investor: Pubkey,
        action: AttestationAction,
        amount: u64,
        request_id: u64,
        expires_at: i64,
    ) -> (Instruction, AttestationWitness) {
        vault_core::attestation::build_attestation(AttestationBuildRequest {
            compliance_authority: &self.compliance_authority,
            vault_program_id: vault::ID,
            vault: self.vault(),
            investor,
            action,
            amount,
            request_id,
            expires_at,
        })
    }

    /// Whitelist `investor` via rbac's `AddToVtokenWhitelist`. `authority`
    /// must already hold the matching rbac permission. On success returns
    /// the `whitelist_entry` PDA for use in subsequent proposal
    /// instructions.
    pub fn whitelist_investor(
        &self,
        authority: &Keypair,
        investor: Pubkey,
    ) -> Result<Pubkey, String> {
        let vtoken_mint = self.read_vault().vtoken_mint;
        let ix = add_to_vtoken_whitelist_ix(
            self.vault_authority(),
            self.vault(),
            authority.pubkey(),
            authority.pubkey(),
            vtoken_mint,
            investor,
        );
        self.try_send_and_confirm(&[ix], &[authority])?;
        Ok(whitelist_entry_pda(vtoken_mint, investor).0)
    }

    /// Submit a `CreateInvestmentProposal` (with its Ed25519 attestation
    /// pre-instruction) signed by `investor`. A fresh random
    /// `proposal_id` is allocated internally; on success returns
    /// `(proposal_pda, proposal_id)`. The `whitelist_entry` PDA and the
    /// investor's stablecoin ATA are both derived; the investor must already be
    /// whitelisted via [`Self::whitelist_investor`] and the stablecoin ATA must
    /// be funded (via [`Self::mint_stablecoin`]).
    pub fn create_investment_proposal(
        &self,
        investor: &Keypair,
        stablecoin_amount: u64,
        attestation_expires_at: i64,
    ) -> Result<(Pubkey, u64), String> {
        let proposal_id: u64 = rand::random();
        let (ed25519_ix, witness) = self.build_attestation(
            investor.pubkey(),
            AttestationAction::Investment,
            stablecoin_amount,
            proposal_id,
            attestation_expires_at,
        );
        let (proposal, _) = investment_proposal_pda(self.vault(), investor.pubkey(), proposal_id);
        let vault_state = self.read_vault();
        let (whitelist_entry, _) = whitelist_entry_pda(vault_state.vtoken_mint, investor.pubkey());
        let investor_stablecoin =
            get_associated_token_address(&investor.pubkey(), &vault_state.stablecoin_mint);
        let create_ix = self.build_ix(
            vault::ID,
            vault::client::accounts::CreateInvestmentProposal {
                vault: self.vault(),
                proposal,
                payer: investor.pubkey(),
                investor: investor.pubkey(),
                investor_stablecoin,
                stablecoin_vault: vault_state.stablecoin_vault,
                fee_escrow: fee_escrow_pda(self.vault()).0,
                stablecoin_mint: vault_state.stablecoin_mint,
                vtoken_mint: vault_state.vtoken_mint,
                whitelist_entry,
                instructions_sysvar: solana_instructions_sysvar::ID,
                token_program: spl_token::ID,
                system_program: system_program::ID,
            },
            vault::client::args::CreateInvestmentProposal {
                params: vault::types::CreateProposalParams {
                    stablecoin_amount,
                    proposal_id,
                    attestation_witness: vault::attestation_witness(witness),
                },
            },
        );
        self.try_send_and_confirm(&[ed25519_ix, create_ix], &[investor])?;
        Ok((proposal, proposal_id))
    }

    /// Submit a `CreateRedemptionProposal` (with its Ed25519 attestation
    /// pre-instruction) signed by `investor`. A fresh random
    /// `proposal_id` is allocated internally; on success returns
    /// `(proposal_pda, proposal_id)`. The `whitelist_entry` PDA and the
    /// investor's vToken ATA are both derived; the investor must already
    /// be whitelisted via [`Self::whitelist_investor`] and hold vTokens
    /// from a prior [`Self::settle_investment`].
    pub fn create_redemption_proposal(
        &self,
        investor: &Keypair,
        vtoken_amount: u64,
        attestation_expires_at: i64,
    ) -> Result<(Pubkey, u64), String> {
        let proposal_id: u64 = rand::random();
        let (ed25519_ix, witness) = self.build_attestation(
            investor.pubkey(),
            AttestationAction::Redemption,
            vtoken_amount,
            proposal_id,
            attestation_expires_at,
        );
        let (proposal, _) = redemption_proposal_pda(self.vault(), investor.pubkey(), proposal_id);
        let vault_state = self.read_vault();
        let (whitelist_entry, _) = whitelist_entry_pda(vault_state.vtoken_mint, investor.pubkey());
        let investor_vtoken =
            get_associated_token_address(&investor.pubkey(), &vault_state.vtoken_mint);
        let mut create_ix = self.build_ix(
            vault::ID,
            vault::client::accounts::CreateRedemptionProposal {
                vault: self.vault(),
                proposal,
                payer: investor.pubkey(),
                investor: investor.pubkey(),
                vtoken_mint: vault_state.vtoken_mint,
                investor_vtoken,
                vtoken_vault: vault_state.vtoken_vault,
                stablecoin_vault: vault_state.stablecoin_vault,
                whitelist_entry,
                instructions_sysvar: solana_instructions_sysvar::ID,
                token_program: spl_token::ID,
                system_program: system_program::ID,
            },
            vault::client::args::CreateRedemptionProposal {
                params: vault::types::CreateRedemptionParams {
                    vtoken_amount,
                    proposal_id,
                    attestation_witness: vault::attestation_witness(witness),
                },
            },
        );
        // CreateRedemptionProposal locks in the share price at request time.
        create_ix.accounts.extend(self.oracle_remaining_accounts());
        self.try_send_and_confirm(&[ed25519_ix, create_ix], &[investor])?;
        Ok((proposal, proposal_id))
    }

    /// Settle the matching `CreateRedemptionProposal` via rbac's
    /// `SettleRedemption`. `authority` must already hold the matching
    /// rbac permission. The investor's stablecoin ATA is derived and created
    /// idempotently (paid by `authority`) before the settle runs; a
    /// `ReclaimRent` instruction is bundled into the same transaction so
    /// the proposal account's rent flows to the configured destination
    /// atomically with the close.
    pub fn settle_redemption(
        &self,
        authority: &Keypair,
        proposal: Pubkey,
        investor: Pubkey,
        gross_stablecoin: u64,
    ) -> Result<(), String> {
        let vault_state = self.read_vault();
        let rent_destination = self.read_vault_authority().rent_destination;
        let investor_stablecoin =
            get_associated_token_address(&investor, &vault_state.stablecoin_mint);
        let create_ata_ix = create_associated_token_account_idempotent(
            &authority.pubkey(),
            &investor,
            &vault_state.stablecoin_mint,
            &spl_token::ID,
        );
        let mut settle_ix = self.build_ix(
            rbac::ID,
            rbac::client::accounts::SettleRedemption {
                vault_authority: self.vault_authority(),
                vault: self.vault(),
                signer: authority.pubkey(),
                vault_program: vault::ID,
                proposal,
                investor,
                investor_stablecoin,
                stablecoin_vault: vault_state.stablecoin_vault,
                stablecoin_mint: vault_state.stablecoin_mint,
                vtoken_vault: vault_state.vtoken_vault,
                vtoken_mint: vault_state.vtoken_mint,
                fee_recipient: vault_state.fee_recipient,
                token_program: spl_token::ID,
                redemption_snapshot: None,
            },
            rbac::client::args::SettleRedemption {
                gross_stablecoin,
                expires_at: NEVER_EXPIRES,
            },
        );
        settle_ix.accounts.extend(self.oracle_remaining_accounts());
        let reclaim_ix = reclaim_rent_ix(self.vault_authority(), rent_destination);
        self.try_send_and_confirm(&[create_ata_ix, settle_ix, reclaim_ix], &[authority])
    }

    /// Update vault config via rbac's `UpdateVaultConfig`. `authority`
    /// must already hold the matching rbac permission.
    pub fn update_vault_config(
        &self,
        authority: &Keypair,
        params: rbac::types::UpdateVaultConfigParams,
        fee_recipient: Option<Pubkey>,
        offramp_destination: Option<Pubkey>,
        oracle_wrapper_config: Option<Pubkey>,
    ) -> Result<(), String> {
        // New fee_recipient / offramp_destination ride as optional accounts on
        // the proxy, which forwards them to the vault CPI for validation.
        let ix = self.build_ix(
            rbac::ID,
            rbac::client::accounts::UpdateVaultConfig {
                vault_authority: self.vault_authority(),
                vault: self.vault(),
                signer: authority.pubkey(),
                vault_program: vault::ID,
                fee_recipient,
                offramp_destination,
                oracle_wrapper_config,
            },
            rbac::client::args::UpdateVaultConfig {
                params,
                expires_at: NEVER_EXPIRES,
            },
        );
        self.try_send_and_confirm(&[ix], &[authority])
    }

    /// Engage the vault's emergency stop. `authority` must already hold
    /// the matching rbac permission.
    pub fn engage_emergency_stop(&self, authority: &Keypair) -> Result<(), String> {
        let ix = self.build_ix(
            rbac::ID,
            rbac::client::accounts::EngageEmergencyStop {
                vault_authority: self.vault_authority(),
                vault: self.vault(),
                signer: authority.pubkey(),
                vault_program: vault::ID,
            },
            rbac::client::args::EngageEmergencyStop {
                expires_at: NEVER_EXPIRES,
            },
        );
        self.try_send_and_confirm(&[ix], &[authority])
    }

    /// Open the vault via rbac's `Resume`, clearing the pause flags
    /// `initialize_vault` set. `authority` must already hold the matching rbac permission.
    pub fn resume_vault(&self, authority: &Keypair) -> Result<(), String> {
        let ix = self.build_ix(
            rbac::ID,
            rbac::client::accounts::Resume {
                vault_authority: self.vault_authority(),
                vault: self.vault(),
                signer: authority.pubkey(),
                vault_program: vault::ID,
            },
            rbac::client::args::Resume {
                params: rbac::types::ResumeParams {
                    deposits: true,
                    redemptions: true,
                },
                expires_at: NEVER_EXPIRES,
            },
        );
        self.try_send_and_confirm(&[ix], &[authority])
    }

    /// Lift the vault's emergency stop. `authority` must already hold the
    /// matching rbac permission.
    pub fn lift_emergency_stop(&self, authority: &Keypair) -> Result<(), String> {
        let ix = self.build_ix(
            rbac::ID,
            rbac::client::accounts::LiftEmergencyStop {
                vault_authority: self.vault_authority(),
                vault: self.vault(),
                signer: authority.pubkey(),
                vault_program: vault::ID,
            },
            rbac::client::args::LiftEmergencyStop {
                expires_at: NEVER_EXPIRES,
            },
        );
        self.try_send_and_confirm(&[ix], &[authority])
    }

    /// Settle the matching `CreateInvestmentProposal` via rbac's
    /// `SettleInvestment`. `authority` must already hold the matching
    /// rbac permission. The investor's vToken ATA is derived and created
    /// idempotently (paid by `authority`) before the settle runs, so
    /// callers don't need to set it up beforehand.
    pub fn settle_investment(
        &self,
        authority: &Keypair,
        proposal: Pubkey,
        investor: Pubkey,
        investor_vtokens: u64,
    ) -> Result<(), String> {
        let vault_state = self.read_vault();
        let investor_vtoken = get_associated_token_address(&investor, &vault_state.vtoken_mint);
        let create_ata_ix = create_associated_token_account_idempotent(
            &authority.pubkey(),
            &investor,
            &vault_state.vtoken_mint,
            &spl_token::ID,
        );
        let mut settle_ix = self.build_ix(
            rbac::ID,
            rbac::client::accounts::SettleInvestment {
                vault_authority: self.vault_authority(),
                vault: self.vault(),
                signer: authority.pubkey(),
                vault_program: vault::ID,
                proposal,
                investor,
                investor_vtoken,
                stablecoin_vault: vault_state.stablecoin_vault,
                stablecoin_mint: vault_state.stablecoin_mint,
                vtoken_mint: vault_state.vtoken_mint,
                fee_recipient: vault_state.fee_recipient,
                fee_escrow: fee_escrow_pda(self.vault()).0,
                token_program: spl_token::ID,
                deposit_snapshot: None,
            },
            rbac::client::args::SettleInvestment {
                investor_vtokens,
                expires_at: NEVER_EXPIRES,
            },
        );
        settle_ix.accounts.extend(self.oracle_remaining_accounts());
        self.try_send_and_confirm(&[create_ata_ix, settle_ix], &[authority])
    }

    /// Read the vault account (zerocopy via bytemuck).
    pub fn read_vault(&self) -> Vault {
        let raw = self
            .client
            .get_account(&self.vault())
            .expect("vault account exists");
        let body = &raw.data[Vault::DISCRIMINATOR.len()..];
        *bytemuck::from_bytes::<Vault>(body)
    }

    pub fn read_vault_authority(&self) -> rbac::accounts::VaultAuthority {
        self.get_anchor_account(self.vault_authority())
    }

    /// Accounts the vault expects in `remaining_accounts` for the price-oracle CPI.
    fn oracle_remaining_accounts(&self) -> Vec<AccountMeta> {
        vec![
            AccountMeta::new_readonly(oracle_wrapper::ID, false),
            AccountMeta::new_readonly(self.oracle_config(), false),
            AccountMeta::new_readonly(self.vtoken_feed(), false),
            AccountMeta::new_readonly(self.stablecoin_oracle_config(), false),
            AccountMeta::new_readonly(self.stablecoin_feed(), false),
        ]
    }

    /// Bootstrap the protocol config, initialize the vault and its fee escrow,
    /// then rotate the vault authority to `bootstrap` for the rest of setup. The
    /// payer is both the program upgrade authority and the init authority it
    /// records, so it signs the bootstrap and the initialization.
    ///
    /// The vault comes out of this closed to investors, as `initialize_vault`
    /// leaves it: opening it is [`Self::resume_vault`], after the bind and a
    /// grant.
    fn run_initialize_vault(
        &self,
        stablecoin_mint: Pubkey,
        vtoken_mint: Pubkey,
        stablecoin_vault: Pubkey,
        vtoken_vault: Pubkey,
        fee_recipient: Pubkey,
        offramp_destination: Pubkey,
    ) {
        protocol_setup::protocol_config::ensure_protocol_config(
            &self.client,
            &PROGRAM_IDS,
            &self.payer,
            &self.payer,
            self.payer.pubkey(),
        )
        .expect("bootstrap protocol config");

        protocol_setup::vault::ensure_vault(
            &self.client,
            &PROGRAM_IDS,
            &self.vault_params(),
            &protocol_setup::vault::VaultTokenAccounts {
                stablecoin_mint,
                vtoken_mint,
                stablecoin_vault,
                vtoken_vault,
                fee_recipient,
                offramp_destination,
            },
            &self.payer,
            &self.payer,
            PROGRAM_IDS.oracle_pdas(self.vtoken_oracle_id).feed,
            PROGRAM_IDS.oracle_pdas(self.stablecoin_oracle_id).feed,
        )
        .expect("initialize vault");

        protocol_setup::vault::set_vault_authority(
            &self.client,
            &PROGRAM_IDS,
            self.vault(),
            &self.payer,
            &self.bootstrap,
        )
        .expect("rotate vault authority to bootstrap");
    }

    /// Wide tolerance and no fees: these tests exercise the rbac gate, not the
    /// fee or price maths.
    fn vault_params(&self) -> protocol_setup::vault::VaultParams {
        protocol_setup::vault::VaultParams {
            vault_id: self.vault_id,
            oracle_ids: self.oracle_ids(),
            compliance_authority: self.compliance_authority.pubkey(),
            min_investment: 1_000_000, // 1 stablecoin
            entry_fee_bps: 0,
            exit_fee_bps: 0,
            price_tolerance_bps: 1_000, // 10%, the protocol max
        }
    }

    /// Test-mode oracles: admin-driven price, seeded at $1. The payer is the
    /// instance admin, so it is also the key that can move the price later.
    fn init_test_mode_oracle(&self) {
        for oracle_id in [self.vtoken_oracle_id, self.stablecoin_oracle_id] {
            protocol_setup::oracle::ensure_local_mode_oracle(
                &self.client,
                &PROGRAM_IDS,
                oracle_id,
                &self.payer,
                &self.payer,
                3600,
                1_000_000,
            )
            .expect("initialize local-mode oracle");
        }
    }
}
