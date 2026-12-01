//! `vault_transaction_execute` — executes a transaction Squads has approved.
//!
//! Unlike the other instructions here, this one's account list is not fixed
//! size: it ends with `remaining_accounts`, one per key in the transaction's
//! compiled message, in that exact order. Build that list with
//! `message::remaining_accounts` (or `message::compile_vault_message`, at
//! proposal-creation time) against the same `vault` and `instructions` the
//! proposal was created with, and pass it straight through — this function
//! trusts it as-is and does not recompute or validate it, so a mismatch is
//! rejected on chain rather than caught here.

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use anchor_lang::{InstructionData, ToAccountMetas};

use super::{proposal_pda, squads_multisig, transaction_pda, PROGRAM_ID};

/// `vault_transaction_execute` — appends `remaining_accounts` after the fixed
/// accounts to replay the proposal's instructions.
/// `member` signs, and must hold `Execute` permission in the multisig.
pub fn vault_transaction_execute(
    multisig: Pubkey,
    transaction_index: u64,
    member: Pubkey,
    remaining_accounts: Vec<AccountMeta>,
) -> Instruction {
    let accounts = squads_multisig::client::accounts::VaultTransactionExecute {
        multisig,
        proposal: proposal_pda(multisig, transaction_index),
        transaction: transaction_pda(multisig, transaction_index),
        member,
    };
    let mut account_metas = accounts.to_account_metas(None);
    account_metas.extend(remaining_accounts);

    Instruction {
        program_id: PROGRAM_ID,
        accounts: account_metas,
        data: squads_multisig::client::args::VaultTransactionExecute.data(),
    }
}
