//! `proposal_approve`, `proposal_reject`, and `proposal_cancel` — a member's
//! vote on an already-landed proposal. Approve and reject require the proposal
//! to be `Active`; cancel requires it already `Approved`, and is how a member
//! withdraws support before someone executes it.
//!
//! Another instruction, `proposal_cancel_v2`, exists but we do not implement the
//! builder here because the instruction may resize the Proposal account and thus
//! requires the member to hold SOL. We assume members don't hold SOL (because members
//! may be other Squads' vaults).

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::{InstructionData, ToAccountMetas};

use super::{proposal_pda, squads_multisig, PROGRAM_ID};

/// `proposal_approve` — casts `member`'s vote in favor of the proposal.
pub fn proposal_approve(multisig: Pubkey, transaction_index: u64, member: Pubkey) -> Instruction {
    let accounts = squads_multisig::client::accounts::ProposalApprove {
        multisig,
        member,
        proposal: proposal_pda(multisig, transaction_index),
    };
    let args = squads_multisig::client::args::ProposalApprove {
        args: squads_multisig::types::ProposalVoteArgs { memo: None },
    };
    Instruction {
        program_id: PROGRAM_ID,
        accounts: accounts.to_account_metas(None),
        data: args.data(),
    }
}

/// `proposal_reject` — casts `member`'s vote against the proposal.
pub fn proposal_reject(multisig: Pubkey, transaction_index: u64, member: Pubkey) -> Instruction {
    let accounts = squads_multisig::client::accounts::ProposalReject {
        multisig,
        member,
        proposal: proposal_pda(multisig, transaction_index),
    };
    let args = squads_multisig::client::args::ProposalReject {
        args: squads_multisig::types::ProposalVoteArgs { memo: None },
    };
    Instruction {
        program_id: PROGRAM_ID,
        accounts: accounts.to_account_metas(None),
        data: args.data(),
    }
}

/// `proposal_cancel` — withdraws `member`'s prior approval of a proposal that
/// has reached threshold but not yet executed.
pub fn proposal_cancel(multisig: Pubkey, transaction_index: u64, member: Pubkey) -> Instruction {
    let accounts = squads_multisig::client::accounts::ProposalCancel {
        multisig,
        member,
        proposal: proposal_pda(multisig, transaction_index),
    };
    let args = squads_multisig::client::args::ProposalCancel {
        args: squads_multisig::types::ProposalVoteArgs { memo: None },
    };
    Instruction {
        program_id: PROGRAM_ID,
        accounts: accounts.to_account_metas(None),
        data: args.data(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const TRANSACTION_INDEX: u64 = 7;

    /// The member signs to prove they hold the vote. `member` is writable only
    /// because the program declares its account `mut` — nothing is actually
    /// debited from it; the proposal account is what changes.
    fn assert_account_roles_match_the_program(
        multisig: Pubkey,
        member: Pubkey,
        vote: &Instruction,
    ) {
        let member_account = vote
            .accounts
            .iter()
            .find(|a| a.pubkey == member)
            .expect("member present");
        assert!(member_account.is_signer, "it signs to cast the vote");
        assert!(
            member_account.is_writable,
            "matches the program's #[account(mut)] declaration"
        );

        let proposal = proposal_pda(multisig, TRANSACTION_INDEX);
        let proposal_account = vote
            .accounts
            .iter()
            .find(|a| a.pubkey == proposal)
            .expect("proposal present");
        assert!(proposal_account.is_writable, "the vote is recorded on it");

        let multisig_account = vote
            .accounts
            .iter()
            .find(|a| a.pubkey == multisig)
            .expect("multisig present");
        assert!(
            !multisig_account.is_writable,
            "voting does not modify the multisig"
        );
    }

    #[test]
    fn approve_account_roles_match_the_program() {
        let (multisig, member) = (Pubkey::new_unique(), Pubkey::new_unique());
        let vote = proposal_approve(multisig, TRANSACTION_INDEX, member);
        assert_account_roles_match_the_program(multisig, member, &vote);
    }

    #[test]
    fn reject_account_roles_match_the_program() {
        let (multisig, member) = (Pubkey::new_unique(), Pubkey::new_unique());
        let vote = proposal_reject(multisig, TRANSACTION_INDEX, member);
        assert_account_roles_match_the_program(multisig, member, &vote);
    }

    #[test]
    fn cancel_account_roles_match_the_program() {
        let (multisig, member) = (Pubkey::new_unique(), Pubkey::new_unique());
        let vote = proposal_cancel(multisig, TRANSACTION_INDEX, member);
        assert_account_roles_match_the_program(multisig, member, &vote);
    }
}
