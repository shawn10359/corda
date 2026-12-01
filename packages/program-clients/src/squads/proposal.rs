//! The two instructions that put a curator operation in front of a multisig.
//!
//! `vault_transaction_create` stores the instructions to run; `proposal_create`
//! opens the vote on them. Both are signed by the proposing wallet and land
//! together — after which nothing has executed. Members still have to approve,
//! and someone still has to execute, which is what makes a landed proposal
//! transaction a different event from a completed curator operation.

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::{InstructionData, ToAccountMetas};

use super::{proposal_pda, squads_multisig, transaction_pda, PROGRAM_ID};

/// Which multisig, which of its vaults, and who is proposing.
#[derive(Debug, Clone, Copy)]
pub struct ProposalRequest {
    pub multisig: Pubkey,
    /// The vault whose PDA executes the instructions — and therefore the address
    /// that must hold the on-chain permission.
    pub vault_index: u8,
    /// Signs both instructions as their `creator`. Must hold `Initiate`
    /// permission in the multisig — and nothing else: it does not pay.
    pub proposer: Pubkey,
    /// Pays the rent on the transaction and proposal accounts, and signs for it.
    /// Squads keeps this separate from `creator`, which is what lets the protocol
    /// payer fund a proposal a member opens, so no member wallet needs SOL.
    pub rent_payer: Pubkey,
    /// The index this proposal takes, which is the multisig's current
    /// `transaction_index` plus one. Read it from the account rather than
    /// guessing: two proposals built against the same index collide.
    pub transaction_index: u64,
}

/// `vault_transaction_create` — stores `transaction_message` for later execution.
///
/// `ephemeral_signers` is zero: the curator flow proxies an rbac instruction
/// signed by the vault PDA, and has nothing needing a throwaway signer.
pub fn vault_transaction_create(
    request: &ProposalRequest,
    transaction_message: Vec<u8>,
) -> Instruction {
    let accounts = squads_multisig::client::accounts::VaultTransactionCreate {
        multisig: request.multisig,
        transaction: transaction_pda(request.multisig, request.transaction_index),
        creator: request.proposer,
        rent_payer: request.rent_payer,
        system_program: anchor_lang::system_program::ID,
    };
    let args = squads_multisig::client::args::VaultTransactionCreate {
        args: squads_multisig::types::VaultTransactionCreateArgs {
            vault_index: request.vault_index,
            ephemeral_signers: 0,
            transaction_message,
            memo: None,
        },
    };
    Instruction {
        program_id: PROGRAM_ID,
        accounts: accounts.to_account_metas(None),
        data: args.data(),
    }
}

/// `proposal_create` — opens the vote.
///
/// `draft` is false, so the proposal is active the moment it lands and members
/// can approve without a second transaction to activate it.
pub fn proposal_create(request: &ProposalRequest) -> Instruction {
    let accounts = squads_multisig::client::accounts::ProposalCreate {
        multisig: request.multisig,
        proposal: proposal_pda(request.multisig, request.transaction_index),
        creator: request.proposer,
        rent_payer: request.rent_payer,
        system_program: anchor_lang::system_program::ID,
    };
    let args = squads_multisig::client::args::ProposalCreate {
        args: squads_multisig::types::ProposalCreateArgs {
            transaction_index: request.transaction_index,
            draft: false,
        },
    };
    Instruction {
        program_id: PROGRAM_ID,
        accounts: accounts.to_account_metas(None),
        data: args.data(),
    }
}

/// Both instructions in the order they must appear: the transaction has to exist
/// before a proposal can point at it.
pub fn create_proposal(
    request: &ProposalRequest,
    transaction_message: Vec<u8>,
) -> [Instruction; 2] {
    [
        vault_transaction_create(request, transaction_message),
        proposal_create(request),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;
    use anchor_lang::Discriminator;

    fn request() -> ProposalRequest {
        ProposalRequest {
            multisig: Pubkey::new_unique(),
            vault_index: 0,
            proposer: Pubkey::new_unique(),
            rent_payer: Pubkey::new_unique(),
            transaction_index: 7,
        }
    }

    /// Both instructions go to Squads, in the order the program requires: a
    /// proposal cannot point at a transaction account that does not exist yet.
    #[test]
    fn creates_the_transaction_before_the_proposal() {
        let request = request();
        let [create, propose] = create_proposal(&request, vec![1, 2, 3]);

        assert_eq!(create.program_id, PROGRAM_ID);
        assert_eq!(propose.program_id, PROGRAM_ID);
        assert_eq!(
            create.data[..8],
            squads_multisig::client::args::VaultTransactionCreate::DISCRIMINATOR[..]
        );
        assert_eq!(
            propose.data[..8],
            squads_multisig::client::args::ProposalCreate::DISCRIMINATOR[..]
        );
    }

    /// Rent is the payer's, authorship is the proposer's. Squads keeps `rent_payer`
    /// separate from `creator` precisely so the two can differ, and that is what lets
    /// the protocol payer fund a proposal without holding any permission in the
    /// multisig — and lets a member open one without holding SOL.
    #[test]
    fn the_rent_payer_is_not_the_proposer() {
        let request = request();
        let [create, propose] = create_proposal(&request, vec![1, 2, 3]);

        for instruction in [&create, &propose] {
            let payer = instruction
                .accounts
                .iter()
                .find(|account| account.pubkey == request.rent_payer)
                .expect("the rent payer is an account of both instructions");
            assert!(payer.is_signer, "it signs for the lamports it spends");
            assert!(payer.is_writable, "and is debited");

            let creator = instruction
                .accounts
                .iter()
                .find(|account| account.pubkey == request.proposer)
                .expect("so is the proposer");
            assert!(creator.is_signer, "it signs to prove membership");
            assert!(!creator.is_writable, "but nothing is taken from it");
        }
    }

    /// The accounts each instruction touches, and how — a writable/signer flag in
    /// the wrong place is rejected by the runtime, not the compiler.
    #[test]
    fn account_roles_match_the_program() {
        let request = request();
        let [create, propose] = create_proposal(&request, vec![]);

        let multisig = create
            .accounts
            .iter()
            .find(|a| a.pubkey == request.multisig)
            .expect("multisig present");
        assert!(multisig.is_writable, "create bumps the transaction index");

        let transaction = transaction_pda(request.multisig, request.transaction_index);
        assert!(create
            .accounts
            .iter()
            .any(|a| a.pubkey == transaction && a.is_writable));

        let proposal = proposal_pda(request.multisig, request.transaction_index);
        assert!(propose
            .accounts
            .iter()
            .any(|a| a.pubkey == proposal && a.is_writable));
        assert!(
            propose
                .accounts
                .iter()
                .any(|a| a.pubkey == request.multisig && !a.is_writable),
            "opening a vote does not modify the multisig"
        );

        for instruction in [&create, &propose] {
            assert!(
                instruction
                    .accounts
                    .iter()
                    .any(|a| a.pubkey == request.proposer && a.is_signer),
                "the proposing wallet signs both"
            );
        }
    }

    /// The index selects the accounts, so two proposals never share them.
    #[test]
    fn a_different_index_targets_different_accounts() {
        let first = request();
        let second = ProposalRequest {
            transaction_index: first.transaction_index + 1,
            ..first
        };
        let [create_a, propose_a] = create_proposal(&first, vec![]);
        let [create_b, propose_b] = create_proposal(&second, vec![]);

        assert_ne!(create_a.accounts[1].pubkey, create_b.accounts[1].pubkey);
        assert_ne!(propose_a.accounts[1].pubkey, propose_b.accounts[1].pubkey);
    }

    /// The encoded message is carried verbatim — Squads stores it and replays it
    /// at execute time, so anything lost here is lost silently.
    #[test]
    fn the_transaction_message_is_carried_verbatim() {
        let message = vec![9u8; 64];
        let [create, _] = create_proposal(&request(), message.clone());
        assert!(
            create
                .data
                .windows(message.len())
                .any(|w| w == message.as_slice()),
            "the encoded message must appear in the instruction data"
        );
    }
}
