use super::{rbac, vault, vault_authority_pda};
use anchor_lang::solana_program::program_pack::Pack;
use anchor_lang::solana_program::system_program;
use anchor_lang::{Discriminator, InstructionData, ToAccountMetas};
use derive_more::{Deref, DerefMut};
use litesvm_token::{spl_token, CreateAccount};
use rstest::fixture;
use test_support::oracle_wrapper;
use test_support::svm::{AnchorContext, Keypair, Program, Pubkey, Signer, TransactionResult};
use vault_core::state::Vault;

static RBAC_SO: &[u8] = test_support::include_so!("rbac");
static VAULT_SO: &[u8] = test_support::include_so!("vault");
static ORACLE_WRAPPER_SO: &[u8] = test_support::include_so!("oracle_wrapper");

#[derive(Deref, DerefMut)]
pub struct RbacTestContext(AnchorContext);

impl RbacTestContext {
    /// Read back a vault account.
    pub fn read_vault(&self, vault_pubkey: Pubkey) -> Vault {
        let account = self
            .svm
            .get_account(&vault_pubkey)
            .expect("vault account exists");
        let body = &account.data[Vault::DISCRIMINATOR.len()..];
        *bytemuck::from_bytes::<Vault>(body)
    }

    /// Mint a fresh keypair funded with 1 SOL.
    pub fn new_funded_keypair(&mut self) -> Keypair {
        self.funded_keypair(1_000_000_000)
    }

    /// Create an SPL token account for `mint`, owned and funded by `payer`.
    pub fn new_token_account(&mut self, payer: &Keypair, mint: &Pubkey) -> Pubkey {
        self.new_token_account_for(payer, mint, &payer.pubkey())
    }

    /// Variant of [`Self::new_token_account`] where `owner` is distinct from `payer`.
    pub fn new_token_account_for(
        &mut self,
        payer: &Keypair,
        mint: &Pubkey,
        owner: &Pubkey,
    ) -> Pubkey {
        CreateAccount::new(&mut self.svm, payer, mint)
            .owner(owner)
            .send()
            .unwrap()
    }

    pub fn get_spl_account(&self, account: Pubkey) -> spl_token::state::Account {
        let raw = self
            .svm
            .get_account(&account)
            .expect("token account exists");
        spl_token::state::Account::unpack(&raw.data).expect("valid spl-token account")
    }

    /// Build and execute an rbac instruction. Returns the raw transaction
    /// result.
    #[must_use]
    pub fn execute_rbac_ix<A, I>(
        &mut self,
        accounts: A,
        args: I,
        signers: &[&Keypair],
    ) -> TransactionResult
    where
        A: ToAccountMetas,
        I: InstructionData,
    {
        let ix = Program::new(rbac::ID)
            .accounts(accounts)
            .args(args)
            .instruction();
        self.0.execute_instruction(ix, signers)
    }

    /// Run `rbac::bind_vault` for `vault`. Returns the `VaultAuthority` PDA.
    /// Asserts success; for failure-mode coverage, call the bind ix directly.
    pub fn bind_vault(&mut self, vault: Pubkey, bootstrap: &Keypair, admin: &Keypair) -> Pubkey {
        let vault_authority = vault_authority_pda(vault);
        self.execute_rbac_ix(
            rbac::client::accounts::BindVault {
                vault_authority,
                vault,
                payer: bootstrap.pubkey(),
                bootstrap_authority: bootstrap.pubkey(),
                admin: admin.pubkey(),
                vault_program: vault::ID,
                system_program: system_program::ID,
            },
            // Uncapped: tests that care about the expiry ceiling set it explicitly.
            rbac::client::args::BindVault {
                expiry_window_seconds: 0,
            },
            &[bootstrap, admin],
        )
        .assert_success();
        vault_authority
    }
}

#[fixture]
pub fn ctx() -> RbacTestContext {
    RbacTestContext(AnchorContext::new(&[
        (rbac::ID, RBAC_SO),
        (vault::ID, VAULT_SO),
        (oracle_wrapper::ID, ORACLE_WRAPPER_SO),
    ]))
}
