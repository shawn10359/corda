//! `vault_transaction_accounts_close` — reclaims the rent held by a vault
//! transaction and its proposal once they're no longer needed.
//!
//! Squads never closes these accounts itself, not even on execute. The program
//! allows closing them once the proposal is `Executed`, `Rejected` or
//! `Cancelled`, or is stale and not `Approved`. Nobody needs to sign: the rent
//! can only go to the multisig's own `rent_collector`, so anyone may send it.
//! A multisig whose `rent_collector` is `None` cannot have these accounts
//! closed at all.

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::{InstructionData, ToAccountMetas};

use super::{proposal_pda, squads_multisig, transaction_pda, PROGRAM_ID};

/// `vault_transaction_accounts_close` — closes the vault transaction and
/// proposal at `transaction_index`, sending their rent to `rent_collector`.
pub fn vault_transaction_accounts_close(
    multisig: Pubkey,
    transaction_index: u64,
    rent_collector: Pubkey,
) -> Instruction {
    let accounts = squads_multisig::client::accounts::VaultTransactionAccountsClose {
        multisig,
        proposal: proposal_pda(multisig, transaction_index),
        transaction: transaction_pda(multisig, transaction_index),
        rent_collector,
        system_program: anchor_lang::system_program::ID,
    };
    Instruction {
        program_id: PROGRAM_ID,
        accounts: accounts.to_account_metas(None),
        data: squads_multisig::client::args::VaultTransactionAccountsClose.data(),
    }
}
