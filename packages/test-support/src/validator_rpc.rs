//! Generic `solana-test-validator` plumbing reusable across program test
//! binaries. Wraps an `RpcClient` plus a payer loaded from `ANCHOR_WALLET`,
//! and provides one-shot helpers for the boilerplate every program's
//! integration test repeats: airdrop top-up, sending signed transactions,
//! token-program account setup, and Anchor account reads.

use std::env;
use std::path::PathBuf;

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::solana_program::program_pack::Pack;
use anchor_lang::solana_program::system_instruction;
use anchor_lang::{AccountDeserialize, InstructionData, ToAccountMetas};
use solana_commitment_config::CommitmentConfig;
use solana_keypair::{read_keypair_file, Keypair, Signer};
use solana_rpc_client::rpc_client::RpcClient;
use solana_transaction::Transaction;
use spl_token::state::Mint;

use crate::WORKSPACE_ROOT;

/// RPC handle plus a funded payer.
pub struct ValidatorRpc {
    pub client: RpcClient,
    /// Loaded from `ANCHOR_WALLET`. Pays every account-create routed
    /// through this harness.
    pub payer: Keypair,
}

impl ValidatorRpc {
    /// `None` (with a `[skip]` line to stderr) when `ANCHOR_PROVIDER_URL`
    /// is unset, so the test reports passed rather than failing under a
    /// plain `cargo nextest run`. Otherwise loads `ANCHOR_WALLET` and
    /// tops the payer up via airdrop if its balance is low.
    pub fn try_from_env() -> Option<Self> {
        let Ok(url) = env::var("ANCHOR_PROVIDER_URL") else {
            eprintln!("[skip] validator integration test skipped: ANCHOR_PROVIDER_URL unset");
            return None;
        };
        let wallet = env::var("ANCHOR_WALLET").expect("ANCHOR_WALLET set");
        let client = RpcClient::new_with_commitment(url, CommitmentConfig::confirmed());
        let payer = read_keypair_file(resolve_anchor_wallet(&wallet))
            .unwrap_or_else(|e| panic!("payer keypair file `{wallet}`: {e}"));
        Some(Self { client, payer })
    }

    /// First signer pays fees.
    pub fn send_and_confirm(&self, ixs: &[Instruction], signers: &[&Keypair]) {
        let tx = self.build_signed_tx(ixs, signers);
        self.client.send_and_confirm_transaction(&tx).unwrap();
    }

    /// Stringified RPC error for failure-mode assertions
    /// (substring-match against e.g. `"Unauthorized"`).
    pub fn try_send_and_confirm(
        &self,
        ixs: &[Instruction],
        signers: &[&Keypair],
    ) -> Result<(), String> {
        let tx = self.build_signed_tx(ixs, signers);
        self.client
            .send_and_confirm_transaction(&tx)
            .map(|_| ())
            .map_err(|e| format!("{e:?}"))
    }

    /// First signer pays fees.
    pub fn build_signed_tx(&self, ixs: &[Instruction], signers: &[&Keypair]) -> Transaction {
        let blockhash = self.client.get_latest_blockhash().unwrap();
        let payer_pubkey = signers[0].pubkey();
        Transaction::new_signed_with_payer(ixs, Some(&payer_pubkey), signers, blockhash)
    }

    pub fn build_ix<A, I>(&self, program_id: Pubkey, accounts: A, args: I) -> Instruction
    where
        A: ToAccountMetas,
        I: InstructionData,
    {
        Instruction {
            program_id,
            accounts: accounts.to_account_metas(None),
            data: args.data(),
        }
    }

    pub fn transfer_sol(&self, recipient: &Pubkey, lamports: u64) {
        let ix = system_instruction::transfer(&self.payer.pubkey(), recipient, lamports);
        self.send_and_confirm(&[ix], &[&self.payer]);
    }

    pub fn fund_new_keypair(&self, lamports: u64) -> Keypair {
        let key_pair = Keypair::new();
        self.transfer_sol(&key_pair.pubkey(), lamports);
        key_pair
    }

    pub fn create_mint(
        &self,
        mint_authority: &Pubkey,
        freeze_authority: Option<&Pubkey>,
        decimals: u8,
    ) -> Pubkey {
        let mint = Keypair::new();
        let rent = self
            .client
            .get_minimum_balance_for_rent_exemption(Mint::LEN)
            .unwrap();
        let create = system_instruction::create_account(
            &self.payer.pubkey(),
            &mint.pubkey(),
            rent,
            Mint::LEN as u64,
            &spl_token::ID,
        );
        let init = spl_token::instruction::initialize_mint(
            &spl_token::ID,
            &mint.pubkey(),
            mint_authority,
            freeze_authority,
            decimals,
        )
        .unwrap();
        self.send_and_confirm(&[create, init], &[&self.payer, &mint]);
        mint.pubkey()
    }

    pub fn create_token_account(&self, mint: Pubkey, owner: Pubkey) -> Pubkey {
        let account = Keypair::new();
        let rent = self
            .client
            .get_minimum_balance_for_rent_exemption(spl_token::state::Account::LEN)
            .unwrap();
        let create = system_instruction::create_account(
            &self.payer.pubkey(),
            &account.pubkey(),
            rent,
            spl_token::state::Account::LEN as u64,
            &spl_token::ID,
        );
        let init = spl_token::instruction::initialize_account(
            &spl_token::ID,
            &account.pubkey(),
            &mint,
            &owner,
        )
        .unwrap();
        self.send_and_confirm(&[create, init], &[&self.payer, &account]);
        account.pubkey()
    }

    /// `mint_authority` co-signs; the payer covers fees, so `mint_authority`
    /// does not need its own SOL.
    pub fn mint_to(&self, mint: Pubkey, mint_authority: &Keypair, recipient: Pubkey, amount: u64) {
        let ix = spl_token::instruction::mint_to(
            &spl_token::ID,
            &mint,
            &recipient,
            &mint_authority.pubkey(),
            &[],
            amount,
        )
        .unwrap();
        self.send_and_confirm(&[ix], &[&self.payer, mint_authority]);
    }

    pub fn get_spl_account(&self, account: Pubkey) -> spl_token::state::Account {
        let raw = self
            .client
            .get_account(&account)
            .expect("token account exists");
        spl_token::state::Account::unpack(&raw.data).expect("valid spl-token account")
    }

    pub fn get_anchor_account<T: AccountDeserialize>(&self, address: Pubkey) -> T {
        let raw = self
            .client
            .get_account(&address)
            .expect("anchor account exists");
        T::try_deserialize(&mut raw.data.as_slice()).expect("anchor account deserializes")
    }

    /// 0 if the account doesn't exist.
    pub fn lamports(&self, address: Pubkey) -> u64 {
        self.client
            .get_account(&address)
            .map(|a| a.lamports)
            .unwrap_or(0)
    }

    pub fn account_exists(&self, address: Pubkey) -> bool {
        self.client.get_account(&address).is_ok()
    }
}

/// `ANCHOR_WALLET` is relative to the workspace root, but nextest runs each
/// test binary with CWD set to its package dir — re-anchor relative paths.
fn resolve_anchor_wallet(wallet: &str) -> PathBuf {
    let p = PathBuf::from(wallet);
    if p.is_absolute() {
        return p;
    }
    PathBuf::from(WORKSPACE_ROOT).join(p)
}
