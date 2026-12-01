//! The in-process SVM the program tests run on: LiteSVM with the programs deployed, a builder for
//! Anchor instructions, and assertions on how a transaction ended.

use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::{AccountDeserialize, InstructionData, ToAccountMetas};
use litesvm::types::TransactionMetadata;
use litesvm::LiteSVM;

pub use anchor_lang::prelude::Pubkey;
pub use solana_account::Account;
pub use solana_keypair::Keypair;
pub use solana_signer::Signer;
pub use solana_transaction::Transaction;

/// A LiteSVM instance with programs deployed under the upgradeable loader, each with no upgrade
/// authority.
pub struct AnchorContext {
    pub svm: LiteSVM,
}

impl AnchorContext {
    /// Deploys each `(program id, .so bytes)` pair into a fresh LiteSVM.
    pub fn new(programs: &[(Pubkey, &[u8])]) -> Self {
        let mut svm = LiteSVM::new();
        for (program_id, bytes) in programs {
            svm.add_program(*program_id, bytes)
                .unwrap_or_else(|e| panic!("could not deploy {program_id}: {e:?}"));
        }
        Self { svm }
    }

    /// A new keypair holding `lamports`.
    pub fn funded_keypair(&mut self, lamports: u64) -> Keypair {
        let keypair = Keypair::new();
        self.svm
            .airdrop(&keypair.pubkey(), lamports)
            .unwrap_or_else(|e| panic!("could not fund {}: {:?}", keypair.pubkey(), e.err));
        keypair
    }

    /// Reads the Anchor account `T` at `address`.
    pub fn get_account<T: AccountDeserialize>(&self, address: &Pubkey) -> T {
        let account = self
            .svm
            .get_account(address)
            .unwrap_or_else(|| panic!("no account at {address}"));
        T::try_deserialize(&mut account.data.as_slice()).unwrap_or_else(|e| {
            panic!(
                "account at {address} is not a {}: {e}",
                std::any::type_name::<T>()
            )
        })
    }

    /// Sends `instruction` in a transaction of its own, paid for by the first signer.
    pub fn execute_instruction(
        &mut self,
        instruction: Instruction,
        signers: &[&Keypair],
    ) -> TransactionResult {
        self.execute_instructions(vec![instruction], signers)
    }

    /// Sends `instructions` in one transaction, paid for by the first signer.
    pub fn execute_instructions(
        &mut self,
        instructions: Vec<Instruction>,
        signers: &[&Keypair],
    ) -> TransactionResult {
        let payer = signers.first().expect("a signer to pay the fee").pubkey();
        let transaction = Transaction::new_signed_with_payer(
            &instructions,
            Some(&payer),
            signers,
            self.svm.latest_blockhash(),
        );
        match self.svm.send_transaction(transaction) {
            Ok(meta) => TransactionResult { meta, error: None },
            Err(failed) => TransactionResult {
                meta: failed.meta,
                error: Some(format!("{:?}", failed.err)),
            },
        }
    }
}

/// Builds instructions for an Anchor program from its generated `client::accounts` and
/// `client::args` types.
#[derive(Clone, Copy)]
pub struct Program {
    program_id: Pubkey,
}

impl Program {
    pub fn new(program_id: Pubkey) -> Self {
        Self { program_id }
    }

    pub fn accounts(self, accounts: impl ToAccountMetas) -> InstructionBuilder {
        InstructionBuilder {
            program_id: self.program_id,
            accounts: accounts.to_account_metas(None),
            data: None,
        }
    }
}

pub struct InstructionBuilder {
    program_id: Pubkey,
    accounts: Vec<AccountMeta>,
    data: Option<Vec<u8>>,
}

impl InstructionBuilder {
    pub fn args(mut self, args: impl InstructionData) -> Self {
        self.data = Some(args.data());
        self
    }

    pub fn instruction(self) -> Instruction {
        Instruction {
            program_id: self.program_id,
            accounts: self.accounts,
            data: self.data.expect("args() sets the instruction data"),
        }
    }
}

/// How a transaction ended. Every assertion prints the transaction's logs when it fails.
#[must_use]
pub struct TransactionResult {
    meta: TransactionMetadata,
    error: Option<String>,
}

impl TransactionResult {
    pub fn logs(&self) -> &[String] {
        &self.meta.logs
    }

    pub fn assert_success(&self) -> &Self {
        if let Some(error) = &self.error {
            panic!(
                "transaction failed: {error}\nlogs:\n{}",
                self.logs().join("\n")
            );
        }
        self
    }

    pub fn assert_failure(&self) -> &Self {
        assert!(
            self.error.is_some(),
            "transaction succeeded, expected it to fail\nlogs:\n{}",
            self.logs().join("\n")
        );
        self
    }

    /// Asserts the transaction failed with the Anchor error `name`, which Anchor logs by name.
    pub fn assert_anchor_error(&self, name: &str) -> &Self {
        self.assert_failure();
        let in_error = self.error.as_deref().is_some_and(|e| e.contains(name));
        let in_logs = self.logs().iter().any(|log| log.contains(name));
        assert!(
            in_error || in_logs,
            "transaction failed, but not with {name}: {:?}\nlogs:\n{}",
            self.error,
            self.logs().join("\n")
        );
        self
    }
}
