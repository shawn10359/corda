mod validation;

use anchor_lang::solana_program::{
    instruction::{AccountMeta, Instruction},
    pubkey::Pubkey,
};
use program_clients::squads::{
    self, accounts::Multisig, compile_vault_message, create_proposal, proposal_approve,
    vault_transaction_accounts_close, vault_transaction_execute, CompiledVaultMessage,
    ProposalRequest,
};

use crate::validation::{
    validate_parent_multisig, validate_squad_signers, validate_vault_ixs_expected_signer,
};

/// What a [`SquadTransactionInstructions`] transaction does to the proposal.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SquadTransactionOperation {
    ProposeAndApprove,
    ApproveOnly,
    ApproveAndExecute,
    ProposeApproveAndExecute,
    ExecuteOnly,
}

/// One transaction's instructions, in the order they must be sent.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SquadTransactionInstructions {
    pub operation: SquadTransactionOperation,
    pub instructions: Vec<Instruction>,
    pub signer: Pubkey,
}

/// Builds the nested propose → approve → execute lifecycle for a nested squad.
///
/// The parent squad must have no time lock and a threshold of 1. The child squad
/// executes the entire parent squad propose, approve, execute lifecycle atomically
/// in its own execution instruction.
///
/// `payer` pays the rent of both the child and parent squad proposals and must
/// sign both the first and last transaction.
pub fn build_nested_squads_flow(
    vault_ixs: &[Instruction],
    parent_multisig_data: &Multisig,
    child_multisig_data: &Multisig,
    leaf_signers: &[Pubkey],
    payer: Pubkey,
) -> Result<Vec<SquadTransactionInstructions>, String> {
    let child_multisig = squads::multisig_pda(child_multisig_data.create_key);
    let child_vault = squads::vault_pda(child_multisig, 0);
    validate_parent_multisig(parent_multisig_data, child_vault)?;

    let parent_multisig = squads::multisig_pda(parent_multisig_data.create_key);
    let parent_squad_tx_ixs = build_squad_flow_with_pdas(
        vault_ixs,
        parent_multisig_data,
        parent_multisig,
        squads::vault_pda(parent_multisig, 0),
        &[child_vault],
        payer,
    )?;

    let child_squad_vault_ixs: Vec<Instruction> = parent_squad_tx_ixs
        .into_iter()
        .flat_map(|squad_tx_ixs| squad_tx_ixs.instructions)
        .collect();

    build_squad_flow_with_pdas(
        &child_squad_vault_ixs,
        child_multisig_data,
        child_multisig,
        child_vault,
        leaf_signers,
        payer,
    )
}

/// Builds the full propose → approve → execute lifecycle.
///
/// The first transaction bundles the 'create' instructions with the first
/// approval. The last transaction bundles the execute instruction with another
/// approval. Any other required approval instructions are placed between these
/// two. The first signer proposes and approves, so it must hold the `Initiate`
/// permission, and the last signer approves and executes, so it must hold the
/// `Execute` permission. All signers must hold the `Vote` permission. When the
/// multisig's `rent_collector` is `Some`, the executor's transaction also closes
/// the executed vault transaction and proposal.
///
/// If there is only one signer and no time lock, that signer proposes, approves
/// and executes in a single transaction. When the squad has a time lock, execute
/// cannot share a transaction with the approval that meets the threshold, so the
/// flow ends with a separate `ExecuteOnly` transaction that must be sent once the
/// time lock has elapsed.
pub fn build_squad_flow(
    vault_ixs: &[Instruction],
    multisig_data: &Multisig,
    signers: &[Pubkey],
    payer: Pubkey,
) -> Result<Vec<SquadTransactionInstructions>, String> {
    let multisig = squads::multisig_pda(multisig_data.create_key);
    let vault = squads::vault_pda(multisig, 0);
    build_squad_flow_with_pdas(vault_ixs, multisig_data, multisig, vault, signers, payer)
}

fn build_squad_flow_with_pdas(
    vault_ixs: &[Instruction],
    multisig_data: &Multisig,
    multisig: Pubkey,
    vault: Pubkey,
    signers: &[Pubkey],
    payer: Pubkey,
) -> Result<Vec<SquadTransactionInstructions>, String> {
    validate_vault_ixs_expected_signer(vault_ixs, vault)?;
    let (proposer, executor) = validate_squad_signers(multisig_data, signers)?;

    let target_transaction_index = multisig_data.transaction_index + 1;
    let compiled_vault_message = compile_vault_message(vault, vault_ixs).ok_or_else(|| {
        "transaction message exceeds the format's account, instruction, or data-length \
         limits"
            .to_string()
    })?;
    let has_time_lock = multisig_data.time_lock != 0;

    let should_execute_in_one_tx = proposer == executor && !has_time_lock;
    let proposer_tx_ixs = build_proposer_tx_ixs(
        multisig,
        proposer,
        payer,
        target_transaction_index,
        compiled_vault_message.clone(),
        multisig_data.rent_collector,
        should_execute_in_one_tx,
    );
    if should_execute_in_one_tx {
        return Ok(vec![proposer_tx_ixs]);
    }

    let mut squad_txs_ixs: Vec<SquadTransactionInstructions> = Vec::new();
    squad_txs_ixs.push(proposer_tx_ixs);

    let middle_approvers_txs_ixs = signers
        .get(1..signers.len().saturating_sub(1))
        .unwrap_or(&[])
        .iter()
        .map(|&signer| SquadTransactionInstructions {
            operation: SquadTransactionOperation::ApproveOnly,
            instructions: vec![proposal_approve(multisig, target_transaction_index, signer)],
            signer,
        });
    squad_txs_ixs.extend(middle_approvers_txs_ixs);

    let executor_txs_ixs = build_executor_txs_ixs(
        multisig,
        executor,
        target_transaction_index,
        compiled_vault_message,
        multisig_data.rent_collector,
        ExecutorApproval::new(proposer == executor, has_time_lock),
    );
    squad_txs_ixs.extend(executor_txs_ixs);

    Ok(squad_txs_ixs)
}

fn build_proposer_tx_ixs(
    multisig: Pubkey,
    proposer: Pubkey,
    payer: Pubkey,
    target_transaction_index: u64,
    compiled_vault_message: CompiledVaultMessage,
    rent_collector: Option<Pubkey>,
    should_execute_in_one_tx: bool,
) -> SquadTransactionInstructions {
    let mut proposal_ixs = build_propose_ixs(
        multisig,
        proposer,
        payer,
        target_transaction_index,
        compiled_vault_message.transaction_message,
    );
    proposal_ixs.push(proposal_approve(
        multisig,
        target_transaction_index,
        proposer,
    ));
    if should_execute_in_one_tx {
        proposal_ixs.extend(build_execute_ixs(
            multisig,
            proposer,
            target_transaction_index,
            compiled_vault_message.remaining_accounts,
            rent_collector,
        ));
    }
    SquadTransactionInstructions {
        operation: if should_execute_in_one_tx {
            SquadTransactionOperation::ProposeApproveAndExecute
        } else {
            SquadTransactionOperation::ProposeAndApprove
        },
        instructions: proposal_ixs,
        signer: proposer,
    }
}

fn build_propose_ixs(
    multisig: Pubkey,
    proposer: Pubkey,
    rent_payer: Pubkey,
    target_transaction_index: u64,
    transaction_message: Vec<u8>,
) -> Vec<Instruction> {
    let proposal_request = ProposalRequest {
        multisig,
        vault_index: 0,
        proposer,
        rent_payer,
        transaction_index: target_transaction_index,
    };
    create_proposal(&proposal_request, transaction_message).to_vec()
}

enum ExecutorApproval {
    ExecuteOnly,
    ApproveThenExecute,
    ApproveAndExecute,
}

impl ExecutorApproval {
    fn new(proposer_is_executor: bool, has_time_lock: bool) -> Self {
        // A proposer that also executes already approved when proposing; a second
        // vote from the same member is rejected by the squads program.
        match (proposer_is_executor, has_time_lock) {
            (true, false) => unreachable!("the proposer's transaction carries the execute"),
            (true, true) => ExecutorApproval::ExecuteOnly,
            (false, true) => ExecutorApproval::ApproveThenExecute,
            (false, false) => ExecutorApproval::ApproveAndExecute,
        }
    }
}

fn build_executor_txs_ixs(
    multisig: Pubkey,
    executor: Pubkey,
    target_transaction_index: u64,
    compiled_vault_message: CompiledVaultMessage,
    rent_collector: Option<Pubkey>,
    executor_approval: ExecutorApproval,
) -> Vec<SquadTransactionInstructions> {
    let mut executor_ixs = Vec::new();
    let executor_approval_ix = proposal_approve(multisig, target_transaction_index, executor);
    let executor_execute_ixs = build_execute_ixs(
        multisig,
        executor,
        target_transaction_index,
        compiled_vault_message.remaining_accounts,
        rent_collector,
    );
    match executor_approval {
        ExecutorApproval::ExecuteOnly => {
            vec![SquadTransactionInstructions {
                operation: SquadTransactionOperation::ExecuteOnly,
                instructions: executor_execute_ixs,
                signer: executor,
            }]
        }
        ExecutorApproval::ApproveAndExecute => {
            executor_ixs.push(executor_approval_ix);
            executor_ixs.extend(executor_execute_ixs);
            vec![SquadTransactionInstructions {
                operation: SquadTransactionOperation::ApproveAndExecute,
                instructions: executor_ixs,
                signer: executor,
            }]
        }
        ExecutorApproval::ApproveThenExecute => {
            vec![
                SquadTransactionInstructions {
                    operation: SquadTransactionOperation::ApproveOnly,
                    instructions: vec![executor_approval_ix],
                    signer: executor,
                },
                SquadTransactionInstructions {
                    operation: SquadTransactionOperation::ExecuteOnly,
                    instructions: executor_execute_ixs,
                    signer: executor,
                },
            ]
        }
    }
}

/// Builds the transaction that executes a vault transaction already on chain, for a
/// proposal that has reached its threshold and cleared any time lock.
pub fn build_execute_only_tx(
    multisig: Pubkey,
    executor: Pubkey,
    transaction_index: u64,
    remaining_accounts: Vec<AccountMeta>,
    rent_collector: Option<Pubkey>,
) -> SquadTransactionInstructions {
    SquadTransactionInstructions {
        operation: SquadTransactionOperation::ExecuteOnly,
        instructions: build_execute_ixs(
            multisig,
            executor,
            transaction_index,
            remaining_accounts,
            rent_collector,
        ),
        signer: executor,
    }
}

fn build_execute_ixs(
    multisig: Pubkey,
    executor: Pubkey,
    target_transaction_index: u64,
    remaining_accounts: Vec<AccountMeta>,
    rent_collector: Option<Pubkey>,
) -> Vec<Instruction> {
    let mut executor_tx_ixs = Vec::new();
    let execute_ix = vault_transaction_execute(
        multisig,
        target_transaction_index,
        executor,
        remaining_accounts,
    );
    executor_tx_ixs.push(execute_ix);
    if let Some(rent_collector) = rent_collector {
        executor_tx_ixs.push(vault_transaction_accounts_close(
            multisig,
            target_transaction_index,
            rent_collector,
        ))
    }
    executor_tx_ixs
}

#[cfg(test)]
mod tests {
    use program_clients::squads::types::{Member, Permissions};
    use SquadTransactionOperation::*;

    use super::*;

    const TRANSACTION_INDEX: u64 = 7;

    /// A squad whose members all hold every permission, at this threshold and time
    /// lock, with `TRANSACTION_INDEX` proposals already made.
    fn squad(members: &[Pubkey], threshold: u16, time_lock: u32) -> Multisig {
        Multisig {
            create_key: Pubkey::new_unique(),
            config_authority: Pubkey::new_unique(),
            threshold,
            time_lock,
            transaction_index: TRANSACTION_INDEX,
            stale_transaction_index: 0,
            rent_collector: None,
            bump: 255,
            members: members
                .iter()
                .map(|&key| Member {
                    key,
                    permissions: Permissions::ALL,
                })
                .collect(),
        }
    }

    fn addresses(multisig_data: &Multisig) -> (Pubkey, Pubkey) {
        let multisig = squads::multisig_pda(multisig_data.create_key);
        (multisig, squads::vault_pda(multisig, 0))
    }

    /// One instruction for `vault` to sign, as a squad's payload would be.
    fn vault_ixs(vault: Pubkey) -> Vec<Instruction> {
        vec![Instruction {
            program_id: Pubkey::new_unique(),
            accounts: vec![
                AccountMeta::new(vault, true),
                AccountMeta::new(Pubkey::new_unique(), false),
            ],
            data: vec![1, 2, 3],
        }]
    }

    fn operations(
        txs: &[SquadTransactionInstructions],
    ) -> Vec<(SquadTransactionOperation, Pubkey)> {
        txs.iter().map(|tx| (tx.operation, tx.signer)).collect()
    }

    /// What the proposal's create, approve and execute instructions should be,
    /// built independently of the flow under test.
    struct Expected {
        multisig: Pubkey,
        create: Vec<Instruction>,
        remaining_accounts: Vec<AccountMeta>,
    }

    impl Expected {
        fn new(
            multisig_data: &Multisig,
            ixs: &[Instruction],
            proposer: Pubkey,
            payer: Pubkey,
        ) -> Self {
            let (multisig, vault) = addresses(multisig_data);
            let compiled = compile_vault_message(vault, ixs).expect("fits");
            let request = ProposalRequest {
                multisig,
                vault_index: 0,
                proposer,
                rent_payer: payer,
                transaction_index: TRANSACTION_INDEX + 1,
            };
            Expected {
                multisig,
                create: create_proposal(&request, compiled.transaction_message).to_vec(),
                remaining_accounts: compiled.remaining_accounts,
            }
        }

        fn approve(&self, member: Pubkey) -> Instruction {
            proposal_approve(self.multisig, TRANSACTION_INDEX + 1, member)
        }

        fn execute(&self, executor: Pubkey) -> Instruction {
            vault_transaction_execute(
                self.multisig,
                TRANSACTION_INDEX + 1,
                executor,
                self.remaining_accounts.clone(),
            )
        }

        fn close(&self, rent_collector: Pubkey) -> Instruction {
            vault_transaction_accounts_close(self.multisig, TRANSACTION_INDEX + 1, rent_collector)
        }

        fn propose_and_approve(&self, proposer: Pubkey) -> Vec<Instruction> {
            let mut ixs = self.create.clone();
            ixs.push(self.approve(proposer));
            ixs
        }
    }

    #[test]
    fn a_lone_signer_without_a_time_lock_does_everything_in_one_transaction() {
        let (signer, payer) = (Pubkey::new_unique(), Pubkey::new_unique());
        let squad = squad(&[signer], 1, 0);
        let ixs = vault_ixs(addresses(&squad).1);

        let txs = build_squad_flow(&ixs, &squad, &[signer], payer).expect("built");

        let expected = Expected::new(&squad, &ixs, signer, payer);
        let mut expected_ixs = expected.propose_and_approve(signer);
        expected_ixs.push(expected.execute(signer));
        assert_eq!(
            txs,
            vec![SquadTransactionInstructions {
                operation: ProposeApproveAndExecute,
                instructions: expected_ixs,
                signer,
            }]
        );
    }

    #[test]
    fn a_lone_signer_under_a_time_lock_executes_in_a_separate_transaction() {
        let (signer, payer) = (Pubkey::new_unique(), Pubkey::new_unique());
        let squad = squad(&[signer], 1, 60);
        let ixs = vault_ixs(addresses(&squad).1);

        let txs = build_squad_flow(&ixs, &squad, &[signer], payer).expect("built");

        let expected = Expected::new(&squad, &ixs, signer, payer);
        assert_eq!(
            operations(&txs),
            vec![(ProposeAndApprove, signer), (ExecuteOnly, signer)]
        );
        assert_eq!(txs[0].instructions, expected.propose_and_approve(signer));
        assert_eq!(
            txs[1].instructions,
            vec![expected.execute(signer)],
            "the proposer already voted, so it does not approve again"
        );
    }

    #[test]
    fn two_signers_approve_before_executing_in_the_last_transaction() {
        let (proposer, executor, payer) = (
            Pubkey::new_unique(),
            Pubkey::new_unique(),
            Pubkey::new_unique(),
        );
        let squad = squad(&[proposer, executor], 2, 0);
        let ixs = vault_ixs(addresses(&squad).1);

        let txs = build_squad_flow(&ixs, &squad, &[proposer, executor], payer).expect("built");

        let expected = Expected::new(&squad, &ixs, proposer, payer);
        assert_eq!(
            operations(&txs),
            vec![(ProposeAndApprove, proposer), (ApproveAndExecute, executor)]
        );
        assert_eq!(txs[0].instructions, expected.propose_and_approve(proposer));
        assert_eq!(
            txs[1].instructions,
            vec![expected.approve(executor), expected.execute(executor)]
        );
    }

    #[test]
    fn middle_signers_each_approve_in_their_own_transaction_in_order() {
        let signers: Vec<Pubkey> = (0..4).map(|_| Pubkey::new_unique()).collect();
        let payer = Pubkey::new_unique();
        let squad = squad(&signers, 4, 0);
        let ixs = vault_ixs(addresses(&squad).1);

        let txs = build_squad_flow(&ixs, &squad, &signers, payer).expect("built");

        let expected = Expected::new(&squad, &ixs, signers[0], payer);
        assert_eq!(
            operations(&txs),
            vec![
                (ProposeAndApprove, signers[0]),
                (ApproveOnly, signers[1]),
                (ApproveOnly, signers[2]),
                (ApproveAndExecute, signers[3]),
            ]
        );
        assert_eq!(txs[1].instructions, vec![expected.approve(signers[1])]);
        assert_eq!(txs[2].instructions, vec![expected.approve(signers[2])]);
    }

    #[test]
    fn under_a_time_lock_the_executor_approves_and_executes_separately() {
        let (proposer, executor, payer) = (
            Pubkey::new_unique(),
            Pubkey::new_unique(),
            Pubkey::new_unique(),
        );
        let squad = squad(&[proposer, executor], 2, 60);
        let ixs = vault_ixs(addresses(&squad).1);

        let txs = build_squad_flow(&ixs, &squad, &[proposer, executor], payer).expect("built");

        let expected = Expected::new(&squad, &ixs, proposer, payer);
        assert_eq!(
            operations(&txs),
            vec![
                (ProposeAndApprove, proposer),
                (ApproveOnly, executor),
                (ExecuteOnly, executor),
            ]
        );
        assert_eq!(txs[1].instructions, vec![expected.approve(executor)]);
        assert_eq!(txs[2].instructions, vec![expected.execute(executor)]);
    }

    #[test]
    fn a_rent_collector_closes_the_proposal_after_executing() {
        let (proposer, executor, payer, rent_collector) = (
            Pubkey::new_unique(),
            Pubkey::new_unique(),
            Pubkey::new_unique(),
            Pubkey::new_unique(),
        );
        let mut squad = squad(&[proposer, executor], 2, 0);
        squad.rent_collector = Some(rent_collector);
        let ixs = vault_ixs(addresses(&squad).1);

        let txs = build_squad_flow(&ixs, &squad, &[proposer, executor], payer).expect("built");

        let expected = Expected::new(&squad, &ixs, proposer, payer);
        assert_eq!(
            txs.last().expect("an executor transaction").instructions,
            vec![
                expected.approve(executor),
                expected.execute(executor),
                expected.close(rent_collector),
            ]
        );
    }

    /// A child squad of `leaf_signers` and a parent whose only member is the child's
    /// vault.
    fn nested_squads(leaf_signers: &[Pubkey], child_threshold: u16) -> (Multisig, Multisig) {
        let child = squad(leaf_signers, child_threshold, 0);
        let parent = squad(&[addresses(&child).1], 1, 0);
        (parent, child)
    }

    #[test]
    fn the_child_squad_proposes_the_whole_parent_flow_as_its_vault_transaction() {
        let leaf_signers = [Pubkey::new_unique(), Pubkey::new_unique()];
        let payer = Pubkey::new_unique();
        let (parent, child) = nested_squads(&leaf_signers, 2);
        let child_vault = addresses(&child).1;
        let ixs = vault_ixs(addresses(&parent).1);

        let txs =
            build_nested_squads_flow(&ixs, &parent, &child, &leaf_signers, payer).expect("built");

        let parent_expected = Expected::new(&parent, &ixs, child_vault, payer);
        let mut parent_flow = parent_expected.propose_and_approve(child_vault);
        parent_flow.push(parent_expected.execute(child_vault));
        let child_expected = Expected::new(&child, &parent_flow, leaf_signers[0], payer);

        assert_eq!(
            operations(&txs),
            vec![
                (ProposeAndApprove, leaf_signers[0]),
                (ApproveAndExecute, leaf_signers[1]),
            ]
        );
        assert_eq!(
            txs[0].instructions,
            child_expected.propose_and_approve(leaf_signers[0])
        );
        assert_eq!(
            txs[1].instructions,
            vec![
                child_expected.approve(leaf_signers[1]),
                child_expected.execute(leaf_signers[1]),
            ]
        );
    }
}
