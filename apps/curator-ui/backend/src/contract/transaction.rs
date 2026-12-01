use std::time::{SystemTime, UNIX_EPOCH};

use anchor_lang::{
    prelude::Pubkey,
    solana_program::{
        instruction::{AccountMeta, Instruction},
        system_instruction::advance_nonce_account,
    },
    AccountDeserialize, InstructionData, ToAccountMetas,
};
use bff_core::redact_urls;
use solana_hash::Hash;
use solana_rpc_client::rpc_client::RpcClient;
use solana_transaction::Transaction;

use program_clients::rbac;
use program_clients::squads::squads_multisig::accounts::{Multisig, Proposal};
use program_clients::squads::squads_multisig::types::ProposalStatus;
use serde::Serialize;

use crate::config::CuratorContractSettings;

use super::accounts::{read_rent_destination, vault_authority_pda};
use super::error::ContractError;
use super::PreparedCuratorTransaction;

/// On-chain time (unix seconds) at the latest confirmed slot — the clock the rbac
/// program compares `expires_at` against. Falls back to server wall-clock when the
/// node can't supply a block time; the two track each other closely enough that a
/// TTL's slack absorbs the skew.
fn chain_now(rpc: &RpcClient) -> i64 {
    let chain_time = rpc
        .get_slot()
        .ok()
        .and_then(|slot| rpc.get_block_time(slot).ok());
    chain_time.unwrap_or_else(|| {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock is after UNIX_EPOCH")
            .as_secs() as i64
    })
}

/// Absolute `expires_at` (unix seconds) for a curator-prepared proxy transaction:
/// on-chain now + `ttl_seconds`.
///
/// Uses chain time rather than wall-clock so the value lines up with the `Clock`
/// the rbac program checks. That matters most for a durable-nonce transaction,
/// which has no blockhash expiry of its own — `expires_at` is the only bound on
/// how long it stays landable.
pub(super) fn proxy_expires_at(rpc: &RpcClient, ttl_seconds: i64) -> Result<i64, ContractError> {
    Ok(chain_now(rpc) + ttl_seconds)
}

/// A resolved durable nonce: the account, the authority that must sign
/// `AdvanceNonceAccount`, and the stored nonce that replaces the blockhash.
#[derive(Debug, Clone)]
pub struct DurableNonceContext {
    pub nonce_account: Pubkey,
    pub authority: Pubkey,
    pub nonce: Hash,
}

/// A resolved Squads route: which multisig, which vault executes, who proposes,
/// and the index this proposal takes.
///
/// Read per request rather than configured, because `transaction_index` is the
/// multisig's own counter — two operations prepared against a stale value would
/// collide on the same transaction and proposal accounts.
#[derive(Debug, Clone, Copy)]
pub struct SquadsContext {
    pub multisig: Pubkey,
    pub vault_index: u8,
    pub proposer: Pubkey,
    pub transaction_index: u64,
    /// Approvals this proposal will need. Carried so the caller is told what to
    /// count towards without a second read.
    pub threshold: u16,
}

impl SquadsContext {
    /// The vault that executes the proposal — and therefore the address rbac grants
    /// to, and the only account that may sign the instructions inside it.
    ///
    /// A method rather than a derivation repeated at each use: getting the multisig or
    /// the index wrong produces a valid-looking PDA that simply holds no permission,
    /// which fails at execution rather than here.
    pub fn vault(&self) -> Pubkey {
        program_clients::squads::vault_pda(self.multisig, self.vault_index)
    }
}

/// The multisig's next free transaction index, and its approval threshold. Errors rather than
/// defaulting.
pub fn read_multisig(rpc: &RpcClient, multisig: Pubkey) -> Result<(u64, u16), String> {
    let parsed = Multisig::fetch(rpc, multisig).map_err(redact_urls)?;
    Ok((next_transaction_index(&parsed), parsed.threshold))
}

/// The index the multisig's next proposal takes.
pub fn next_transaction_index(multisig: &Multisig) -> u64 {
    multisig.transaction_index.saturating_add(1)
}

/// A proposal as the chain holds it: where it is now, and how many have approved.
///
/// `Approved` is the state that matters and the one nothing else can tell you — no
/// instruction announces a threshold being met, so it exists only on this account.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProposalState {
    pub status: ProposalStage,
    pub approvals: usize,
    pub rejections: usize,
}

/// Squads' `ProposalStatus`, as this API names it.
///
/// Its own type rather than a string: the set is closed by the program, and a caller
/// branching on it should be branching on something the compiler checks.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum ProposalStage {
    Draft,
    Active,
    Rejected,
    Approved,
    Executing,
    Executed,
    Cancelled,
}

/// Read one proposal's state, or `None` when the account does not exist.
///
/// Missing is not an error: a proposal whose rent has been reclaimed after execution
/// is gone, and so is one whose transaction has not landed yet.
pub fn read_proposal(rpc: &RpcClient, proposal: Pubkey) -> Result<Option<ProposalState>, String> {
    // `get_account_with_commitment` separates the two cases `get_account` conflates:
    // `Ok(None)` is an account that is not there, and `Err` is a node that did not
    // answer. Treating the second as the first would report a proposal as absent
    // whenever the RPC was down, which is exactly the wrong answer to give about
    // something that may have executed.
    let response = rpc
        .get_account_with_commitment(&proposal, rpc.commitment())
        .map_err(|error| format!("read proposal {proposal}: {}", redact_urls(&error)))?;
    let Some(account) = response.value else {
        return Ok(None);
    };
    let parsed = Proposal::try_deserialize(&mut account.data.as_slice())
        .map_err(|error| format!("{proposal} is not a Squads proposal: {error}"))?;
    Ok(Some(ProposalState {
        status: stage_of(&parsed.status),
        approvals: parsed.approved.len(),
        rejections: parsed.rejected.len(),
    }))
}

/// Matched exhaustively, so a variant added to the IDL fails this compile rather
/// than reaching a caller unnamed.
fn stage_of(status: &ProposalStatus) -> ProposalStage {
    match status {
        ProposalStatus::Draft { .. } => ProposalStage::Draft,
        ProposalStatus::Active { .. } => ProposalStage::Active,
        ProposalStatus::Rejected { .. } => ProposalStage::Rejected,
        ProposalStatus::Approved { .. } => ProposalStage::Approved,
        ProposalStatus::Executing => ProposalStage::Executing,
        ProposalStatus::Executed { .. } => ProposalStage::Executed,
        ProposalStatus::Cancelled { .. } => ProposalStage::Cancelled,
    }
}

/// Proposals passed to `add_to_*_snapshot` must be writable: the program
/// stamps the snapshot id onto each proposal account.
pub(super) fn writable_remaining_accounts(accounts: &[Pubkey]) -> Vec<AccountMeta> {
    accounts
        .iter()
        .map(|account| AccountMeta::new(*account, false))
        .collect()
}

/// Everything the curator sends is one of these: `instructions` through the RBAC
/// proxy, paid for by the protocol payer.
pub(super) fn prepare_proxy_transaction(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    label: &str,
    expires_at: i64,
    instructions: Vec<Instruction>,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let proxy = build_proxy_transaction(settings, rpc, instructions)?;
    Ok(PreparedCuratorTransaction {
        expires_at: Some(expires_at),
        action: "execute-proxy".to_string(),
        label: "Submit operation".to_string(),
        description: format!("{label} through the RBAC proxy."),
        transaction: proxy.transaction,
        prerequisite: proxy.prerequisite,
        steps: Vec::new(),
    })
}

/// [`prepare_proxy_transaction`] for an operation that closes a PDA, with
/// `reclaim_rent` appended so the freed lamports reach the rent destination in the
/// same transaction — see [`reclaim_rent_ix`].
pub(super) fn prepare_reclaiming_proxy_transaction(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    label: &str,
    expires_at: i64,
    mut instructions: Vec<Instruction>,
) -> Result<PreparedCuratorTransaction, ContractError> {
    let vault_authority = vault_authority_pda(settings, settings.vault_address);
    let rent_destination = read_rent_destination(rpc, vault_authority)?;
    instructions.push(reclaim_rent_ix(settings, vault_authority, rent_destination));
    prepare_proxy_transaction(settings, rpc, label, expires_at, instructions)
}

/// Anchor's `close = authority` sends a closed PDA's lamports to the authority PDA,
/// where they would otherwise sit indefinitely; this moves them on to the rent
/// destination.
///
/// Safe to append anywhere: it takes no signer, and its only writable non-PDA account
/// is constrained to the `rent_destination` the authority PDA already stores, so it
/// adds neither an authority nor a reachable address. It is a no-op when there is no
/// excess, so an operation that frees nothing still succeeds.
pub(super) fn reclaim_rent_ix(
    settings: &CuratorContractSettings,
    vault_authority: Pubkey,
    rent_destination: Pubkey,
) -> Instruction {
    build_ix(
        settings.rbac_program_id,
        rbac::client::accounts::ReclaimRent {
            vault_authority,
            rent_destination,
        },
        rbac::client::args::ReclaimRent {},
    )
}

pub(super) fn prepare_direct_transaction(
    rpc: &RpcClient,
    fee_payer: Pubkey,
    label: &str,
    description: &str,
    ix: Instruction,
) -> Result<PreparedCuratorTransaction, ContractError> {
    Ok(PreparedCuratorTransaction {
        expires_at: None,
        prerequisite: None,
        action: "submit-direct".to_string(),
        label: label.to_string(),
        description: description.to_string(),
        transaction: blockhash_transaction(rpc, fee_payer, vec![ix])?,
        steps: Vec::new(),
    })
}

pub(super) fn build_ix<A, I>(program_id: Pubkey, accounts: A, args: I) -> Instruction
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

/// The transaction to hand back, and anything the backend must land first.
pub(super) struct ProxyTransaction {
    pub transaction: Transaction,
    pub prerequisite: Option<Transaction>,
}

/// Build a proxy transaction against a durable nonce when `settings.durable_nonce` is set,
/// or a recent blockhash otherwise.
pub(super) fn build_proxy_transaction(
    settings: &CuratorContractSettings,
    rpc: &RpcClient,
    instructions: Vec<Instruction>,
) -> Result<ProxyTransaction, ContractError> {
    // Squads first: it replaces the proxy transaction rather than modifying it.
    // What the caller signs is the proposal, and the proxy instructions travel
    // inside it as stored bytes.
    if let Some(squads) = &settings.squads {
        return squads_proposal_transaction(
            rpc,
            squads,
            settings.payer,
            settings.durable_nonce.as_ref(),
            instructions,
        );
    }
    let build = |instructions| match &settings.durable_nonce {
        Some(nonce) => nonce_transaction(rpc, settings.payer, nonce, instructions),
        None => blockhash_transaction(rpc, settings.payer, instructions),
    };
    let transaction = build(instructions.clone())?;
    if fits_transaction_packet(&transaction)? {
        return Ok(ProxyTransaction {
            transaction,
            prerequisite: None,
        });
    }

    // A nonce, its authority signature, and the priority fee can push the largest
    // settlement past 1232 bytes. As with Squads, the backend can land idempotent
    // ATA creation first without requiring or consuming the custodian's approval.
    // Keep the proxy operation and rent reclamation together in the nonce tx.
    let (prerequisite_instructions, instructions): (Vec<_>, Vec<_>) = instructions
        .into_iter()
        .partition(|ix| ix.program_id == spl_associated_token_account::ID && ix.data == [1]);
    if prerequisite_instructions.is_empty() {
        return Err(ContractError::invalid(
            "this operation exceeds Solana's transaction size limit; use a smaller batch",
        ));
    }
    let transaction = build(instructions)?;
    let prerequisite = blockhash_transaction(rpc, settings.payer, prerequisite_instructions)?;
    if !fits_transaction_packet(&transaction)? || !fits_transaction_packet(&prerequisite)? {
        return Err(ContractError::invalid(
            "this operation exceeds Solana's transaction size limit; use a smaller batch",
        ));
    }
    Ok(ProxyTransaction {
        transaction,
        prerequisite: Some(prerequisite),
    })
}

fn fits_transaction_packet(transaction: &Transaction) -> Result<bool, ContractError> {
    bincode::serialized_size(transaction)
        .map(|size| size <= 1232)
        .map_err(|error| format!("measure transaction size: {error}").into())
}

/// Wrap `instructions` in `vault_transaction_create` + `proposal_create`.
///
/// Squads keeps three roles apart here:
///
/// - `creator` is the proposer. It signs to show a member with `Initiate` opened this,
///   and pays nothing.
/// - `rent_payer` is the protocol payer, which funds the accounts and the fee so no
///   member needs SOL. The backend signs for it, and for the nonce authority when `nonce`
///   is set, leaving only the proposer's signature outstanding.
/// - The inner message names the vault PDA as its payer, since the vault signs when the
///   multisig executes it.
fn squads_proposal_transaction(
    rpc: &RpcClient,
    squads: &SquadsContext,
    payer: Pubkey,
    nonce: Option<&DurableNonceContext>,
    instructions: Vec<Instruction>,
) -> Result<ProxyTransaction, ContractError> {
    let vault = squads.vault();
    // Creating an associated token account needs the funding account's signature, and
    // that is the protocol payer — which the execution transaction cannot carry. Split
    // off and landed by this backend instead, leaving a proposal the multisig can
    // actually execute. Idempotent, so it is harmless if the proposal never runs.
    let (prerequisite_instructions, instructions): (Vec<_>, Vec<_>) = instructions
        .into_iter()
        .partition(|instruction| instruction.program_id == spl_associated_token_account::ID);
    let prerequisite = if prerequisite_instructions.is_empty() {
        None
    } else {
        Some(blockhash_transaction(
            rpc,
            payer,
            prerequisite_instructions,
        )?)
    };

    // Nothing but the vault can sign at execution. The backend builds and signs the
    // *proposal*; the execution transaction is assembled by whoever executes it, months
    // of approvals later, and carries only the multisig's own signers. An instruction
    // needing anything else would produce a proposal that is approved and then fails to
    // execute — so it is refused here, where it is still a plain error in the UI.
    reject_foreign_signers(&instructions, vault)?;

    // Author-written and about the request, so the caller sees it: nothing else would
    // explain why an operation that works everywhere else is refused here.
    let message = program_clients::squads::encode_transaction_message(vault, &instructions)
        .ok_or_else(|| {
            ContractError::invalid(
                "this operation needs more accounts or instructions than a Squads \
                 transaction message can hold",
            )
        })?;

    let request = program_clients::squads::ProposalRequest {
        multisig: squads.multisig,
        vault_index: squads.vault_index,
        proposer: squads.proposer,
        rent_payer: payer,
        transaction_index: squads.transaction_index,
    };
    let proposal = program_clients::squads::create_proposal(&request, message).to_vec();
    let transaction = match nonce {
        Some(nonce) => nonce_transaction(rpc, payer, nonce, proposal)?,
        None => blockhash_transaction(rpc, payer, proposal)?,
    };
    // The operation rides inside as stored bytes and the nonce adds more, so a large one
    // can exceed the packet limit.
    if !fits_transaction_packet(&transaction)? {
        return Err(ContractError::invalid(if nonce.is_some() {
            "this operation exceeds Solana's transaction size limit as a Squads proposal built \
             against a durable nonce; a batched operation fits with fewer entries, and any other \
             cannot be routed through a multisig"
        } else {
            "this operation exceeds Solana's transaction size limit as a Squads proposal; use a \
             smaller batch"
        }));
    }
    Ok(ProxyTransaction {
        transaction,
        prerequisite,
    })
}

/// Refuse instructions that need a signature the multisig cannot provide.
///
/// The vault PDA signs by CPI when the proposal executes, so it is the one account
/// that may be marked as a signer. Anything else — an operator key, a custody wallet —
/// has no way to sign the execution transaction, and the proposal would be stuck.
fn reject_foreign_signers(instructions: &[Instruction], vault: Pubkey) -> Result<(), String> {
    for instruction in instructions {
        if let Some(account) = instruction
            .accounts
            .iter()
            .find(|account| account.is_signer && account.pubkey != vault)
        {
            return Err(format!(
                "this operation needs a signature from {} and cannot be routed through a \
                 multisig: only the vault {vault} signs when the proposal executes",
                account.pubkey
            ));
        }
    }
    Ok(())
}

/// `AdvanceNonceAccount` must be the FIRST instruction, and the stored nonce takes
/// the place of a recent blockhash — that pairing is what makes the transaction
/// landable long after a blockhash would have expired, and single-use, since
/// landing advances the nonce.
fn nonce_transaction(
    rpc: &RpcClient,
    fee_payer: Pubkey,
    nonce: &DurableNonceContext,
    instructions: Vec<Instruction>,
) -> Result<Transaction, ContractError> {
    let mut all = Vec::with_capacity(instructions.len() + 1);
    all.push(advance_nonce_account(
        &nonce.nonce_account,
        &nonce.authority,
    ));
    all.extend(instructions);
    let mut transaction = solana_priority_fees::build_transaction(rpc, fee_payer, all)
        .map_err(|error| format!("prepare priority fee estimate: {error}"))?;
    transaction.message.recent_blockhash = nonce.nonce;
    Ok(transaction)
}

pub(super) fn blockhash_transaction(
    rpc: &RpcClient,
    fee_payer: Pubkey,
    instructions: Vec<Instruction>,
) -> Result<Transaction, ContractError> {
    let mut transaction = solana_priority_fees::build_transaction(rpc, fee_payer, instructions)
        .map_err(|error| format!("prepare priority fee estimate: {error}"))?;
    // Resolve the blockhash after fee estimation so the wallet gets its full
    // signing window, even when the estimator is slow or unavailable.
    let blockhash = rpc
        .get_latest_blockhash()
        .map_err(|error| format!("read latest Solana blockhash: {}", redact_urls(&error)))?;
    transaction.message.recent_blockhash = blockhash;
    Ok(transaction)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::fixtures::{nonce_context, squads_context};
    use anchor_lang::solana_program::instruction::AccountMeta;
    use rstest::rstest;

    fn rpc() -> RpcClient {
        RpcClient::new_mock("succeeds")
    }

    fn new_mock_instruction(program_id: Pubkey, signers: &[Pubkey]) -> Instruction {
        Instruction {
            program_id,
            accounts: signers
                .iter()
                .map(|signer| AccountMeta::new(*signer, true))
                .collect(),
            data: vec![7],
        }
    }

    fn signers(transaction: &Transaction) -> &[Pubkey] {
        let message = &transaction.message;
        &message.account_keys[..usize::from(message.header.num_required_signatures)]
    }

    fn assert_tx_would_advance_nonce(transaction: &Transaction, nonce: &DurableNonceContext) {
        let message = &transaction.message;
        let key = |index: u8| message.account_keys[usize::from(index)];
        let first = &message.instructions[0];
        let expected = advance_nonce_account(&nonce.nonce_account, &nonce.authority);

        assert_eq!(message.recent_blockhash, nonce.nonce);
        assert_eq!(message.program_id(0), Some(&expected.program_id));
        assert_eq!(first.data, expected.data, "not AdvanceNonceAccount");
        assert_eq!(
            first
                .accounts
                .iter()
                .map(|&index| key(index))
                .collect::<Vec<_>>(),
            expected
                .accounts
                .iter()
                .map(|meta| meta.pubkey)
                .collect::<Vec<_>>(),
        );
    }

    #[rstest]
    fn creating_a_token_account_is_split_out_of_the_proposal(squads_context: SquadsContext) {
        let payer = Pubkey::new_unique();
        let create_ata = new_mock_instruction(spl_associated_token_account::ID, &[payer]);
        let proxied = new_mock_instruction(Pubkey::new_unique(), &[squads_context.vault()]);

        let proposal = squads_proposal_transaction(
            &rpc(),
            &squads_context,
            payer,
            None,
            vec![create_ata, proxied],
        )
        .expect("a proposal the multisig can execute");

        // The payer signs it, and the multisig's execution transaction cannot carry that.
        let prerequisite_tx = proposal.prerequisite.expect("split out");
        assert!(prerequisite_tx
            .message
            .program_ids()
            .contains(&&spl_associated_token_account::ID));
    }

    #[test]
    fn an_instruction_needing_another_signature_is_refused() {
        let vault = Pubkey::new_unique();
        let operator = Pubkey::new_unique();

        let error = reject_foreign_signers(
            &[new_mock_instruction(
                Pubkey::new_unique(),
                &[vault, operator],
            )],
            vault,
        )
        .expect_err("refused");

        assert!(error.contains(&operator.to_string()), "{error}");
        assert!(error.contains("multisig"), "{error}");
    }

    #[test]
    fn the_vault_signing_for_itself_is_fine() {
        let vault = Pubkey::new_unique();
        assert!(reject_foreign_signers(
            &[new_mock_instruction(Pubkey::new_unique(), &[vault])],
            vault
        )
        .is_ok());
    }

    #[rstest]
    fn nonce_transaction_advances_the_nonce_first(nonce_context: DurableNonceContext) {
        let payer = Pubkey::new_unique();
        let program_id = Pubkey::new_unique();

        let transaction = nonce_transaction(
            &rpc(),
            payer,
            &nonce_context,
            vec![new_mock_instruction(program_id, &[payer])],
        )
        .expect("prepared");

        assert_tx_would_advance_nonce(&transaction, &nonce_context);
        let message = &transaction.message;
        assert_eq!(
            message.program_id(1),
            Some(&program_id),
            "the operation follows"
        );
        assert_eq!(signers(&transaction)[0], payer, "the payer pays the fee");
        assert!(signers(&transaction).contains(&nonce_context.authority));
        assert!(
            transaction
                .signatures
                .iter()
                .all(|s| *s == Default::default()),
            "the wallet signs later"
        );
    }

    #[rstest]
    fn squads_proposal_is_built_against_the_nonce(
        squads_context: SquadsContext,
        nonce_context: DurableNonceContext,
    ) {
        let proposal = squads_proposal_transaction(
            &rpc(),
            &squads_context,
            Pubkey::new_unique(),
            Some(&nonce_context),
            vec![new_mock_instruction(
                Pubkey::new_unique(),
                &[squads_context.vault()],
            )],
        )
        .expect("prepared");

        assert_tx_would_advance_nonce(&proposal.transaction, &nonce_context);
        assert!(signers(&proposal.transaction).contains(&squads_context.proposer));
    }
}
