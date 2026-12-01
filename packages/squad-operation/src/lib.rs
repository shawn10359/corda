mod compute_unit;
mod dfns;
mod display;
mod hardware_wallet;
mod nonce;
mod transaction;
pub mod types;

use std::{collections::HashMap, time::Duration};

use anchor_lang::solana_program::{instruction::Instruction, pubkey::Pubkey};
use dfns_client::DfnsClient;
use program_clients::squads::{
    accounts::{Multisig, VaultTransaction},
    stored_remaining_accounts, transaction_pda,
};
use retry_prompt::retry;
pub use retry_prompt::Error;
use solana_keypair::{Keypair, Signer};
use solana_message::v1::TransactionConfig;
use solana_rpc_client::rpc_client::RpcClient;
use solana_signature::Signature;
use solana_transaction::versioned::VersionedTransaction;
use squad_ixs_builder::{
    build_execute_only_tx, build_nested_squads_flow, build_squad_flow,
    SquadTransactionInstructions, SquadTransactionOperation,
};
use tokio::runtime::{Builder, Runtime};
use tx_sender::{has_tx_landed, send_signed_tx, SendTxParams};

use crate::{
    compute_unit::transaction_config,
    dfns::{fetch_dfns_key_ids, require_client_for_dfns_signers, sign_with_dfns},
    hardware_wallet::sign_with_hardware_wallet,
    nonce::{
        create_nonce_account, prepend_nonce_ix, prepend_nonce_ixs, read_nonce_value, withdraw_nonce,
    },
    types::{
        ExecuteOnlyOperation, NamedInstruction, NamedSigner, NamedSquad, SignerKind,
        SquadOperation, Squads,
    },
};

pub fn run(
    rpc_client: &RpcClient,
    dfns_client: Option<&DfnsClient>,
    operation: SquadOperation,
    payer: Keypair,
    compute_unit_price: Option<u64>,
    compute_unit_limit: Option<u32>,
) -> Result<Vec<Signature>, Error> {
    require_client_for_dfns_signers(dfns_client, &operation.signers)?;

    let vault_ixs: Vec<Instruction> = operation
        .vault_ixs
        .iter()
        .map(|vault_ix| vault_ix.ix.clone())
        .collect();

    let mut squads_txs = build_squads_txs(
        rpc_client,
        &operation.squads,
        &vault_ixs,
        &operation.signers,
        payer.pubkey(),
    )?;

    let send_tx_params = SendTxParams {
        max_attempts: 5,
        retry_backoff: Duration::from_secs(2),
        compute_unit_price,
    };

    let nonce_account = create_nonce_account(rpc_client, &payer, send_tx_params)?;
    prepend_nonce_ixs(&mut squads_txs, nonce_account, payer.pubkey());
    let result = sign_and_send_sequentially(
        rpc_client,
        dfns_client,
        squads_txs,
        transaction_config(compute_unit_price, compute_unit_limit),
        &operation,
        nonce_account,
        &payer,
    );
    withdraw_nonce(rpc_client, &payer, nonce_account, send_tx_params);
    result
}

fn build_squads_txs(
    client: &RpcClient,
    squads: &Squads,
    vault_ixs: &[Instruction],
    signers: &[NamedSigner],
    payer: Pubkey,
) -> Result<Vec<SquadTransactionInstructions>, Error> {
    let signer_keys: Vec<Pubkey> = signers.iter().map(|signer| signer.key).collect();
    match squads {
        Squads::SingleSquad(squad) => {
            let multisig_data =
                retry(&format!("reading the squad multisig {}", squad.key), || {
                    Multisig::fetch(client, squad.key).map_err(Error::Failed)
                })?;
            let squads_txs = build_squad_flow(vault_ixs, &multisig_data, &signer_keys, payer)?;
            Ok(drop_execute_only_txs(
                squads_txs,
                squad,
                &multisig_data,
                signers,
            ))
        }
        Squads::NestedSquads {
            parent_squad,
            child_squad,
        } => {
            let parent_multisig_data = retry(
                &format!("reading the parent squad multisig {}", parent_squad.key),
                || Multisig::fetch(client, parent_squad.key).map_err(Error::Failed),
            )?;
            let child_multisig_data = retry(
                &format!("reading the child squad multisig {}", child_squad.key),
                || Multisig::fetch(client, child_squad.key).map_err(Error::Failed),
            )?;
            let squads_txs = build_nested_squads_flow(
                vault_ixs,
                &parent_multisig_data,
                &child_multisig_data,
                &signer_keys,
                payer,
            )?;
            Ok(drop_execute_only_txs(
                squads_txs,
                child_squad,
                &child_multisig_data,
                signers,
            ))
        }
    }
}

/// Drops any `ExecuteOnly` transaction, which can only land once the squad's time lock
/// has elapsed, and prints what's needed to build it later.
fn drop_execute_only_txs(
    squads_txs: Vec<SquadTransactionInstructions>,
    squad: &NamedSquad,
    multisig_data: &Multisig,
    signers: &[NamedSigner],
) -> Vec<SquadTransactionInstructions> {
    let (execute_only_txs, remaining_squads_txs): (Vec<_>, Vec<_>) = squads_txs
        .into_iter()
        .partition(|squads_tx| squads_tx.operation == SquadTransactionOperation::ExecuteOnly);
    for execute_only_tx in execute_only_txs {
        let executor = signers
            .iter()
            .find(|signer| signer.key == execute_only_tx.signer)
            .expect("signers should contain every squads_txs signer");
        display::print_execute_dropped(squad, multisig_data, executor);
    }
    remaining_squads_txs
}

fn sign_and_send_sequentially(
    rpc_client: &RpcClient,
    dfns_client: Option<&DfnsClient>,
    squads_txs: Vec<SquadTransactionInstructions>,
    config: TransactionConfig,
    operation: &SquadOperation,
    nonce_account: Pubkey,
    payer: &Keypair,
) -> Result<Vec<Signature>, Error> {
    let SquadOperation {
        signers,
        vault_ixs: named_vault_ixs,
        ..
    } = operation;
    let tx_sender = TxSender::new(
        rpc_client,
        dfns_client,
        signers,
        named_vault_ixs,
        config,
        nonce_account,
        payer,
    )?;
    squads_txs
        .into_iter()
        .enumerate()
        .map(|(tx_index, squads_tx)| {
            let Some(signer) = signers.iter().find(|signer| signer.key == squads_tx.signer) else {
                unreachable!(
                    "signers should contain squads_txs signer {} for transaction {}",
                    squads_tx.signer,
                    tx_index + 1
                )
            };
            tx_sender.send(&squads_tx.instructions, signer)
        })
        .collect()
}

/// Executes a vault transaction that is already on chain, from a single executor.
pub fn run_execute_only(
    rpc_client: &RpcClient,
    dfns_client: Option<&DfnsClient>,
    operation: ExecuteOnlyOperation,
    payer: Keypair,
    compute_unit_price: Option<u64>,
    compute_unit_limit: Option<u32>,
) -> Result<Signature, Error> {
    let ExecuteOnlyOperation {
        squad,
        transaction_index,
        executor,
    } = operation;
    let executors = std::slice::from_ref(&executor);
    require_client_for_dfns_signers(dfns_client, executors)?;
    let send_tx_params = SendTxParams {
        max_attempts: 5,
        retry_backoff: Duration::from_secs(2),
        compute_unit_price,
    };
    let nonce_account = create_nonce_account(rpc_client, &payer, send_tx_params)?;
    let result = (|| {
        let mut execute_only_tx =
            fetch_and_build_execute_only_tx(rpc_client, &squad, transaction_index, executor.key)?;
        prepend_nonce_ix(&mut execute_only_tx, nonce_account, payer.pubkey());
        let tx_sender = TxSender::new(
            rpc_client,
            dfns_client,
            executors,
            &[], // No vault instruction labels in an execute-only transaction.
            transaction_config(compute_unit_price, compute_unit_limit),
            nonce_account,
            &payer,
        )?;
        tx_sender.send(&execute_only_tx.instructions, &executor)
    })();
    withdraw_nonce(rpc_client, &payer, nonce_account, send_tx_params);
    result
}

fn fetch_and_build_execute_only_tx(
    client: &RpcClient,
    squad: &NamedSquad,
    transaction_index: u64,
    executor: Pubkey,
) -> Result<SquadTransactionInstructions, Error> {
    let multisig = squad.key;
    let multisig_data = retry(
        &format!("reading {}'s multisig {multisig}", squad.name),
        || Multisig::fetch(client, multisig).map_err(Error::Failed),
    )?;
    let vault_transaction = transaction_pda(multisig, transaction_index);
    let vault_transaction_data = retry(
        &format!(
            "reading {}'s vault transaction {transaction_index} ({vault_transaction})",
            squad.name
        ),
        || {
            let account = client
                .get_account(&vault_transaction)
                .map_err(|e| Error::Failed(format!("read {vault_transaction}: {e}")))?;
            VaultTransaction::decode(&account.data)
                .map_err(|e| Error::Failed(format!("{vault_transaction} {e}")))
        },
    )?;
    let remaining_accounts = stored_remaining_accounts(&vault_transaction_data)
        .map_err(|e| format!("execute vault transaction {transaction_index}: {e}"))?;
    Ok(build_execute_only_tx(
        multisig,
        executor,
        transaction_index,
        remaining_accounts,
        multisig_data.rent_collector,
    ))
}

struct TxSender<'a> {
    runtime: Runtime,
    rpc_client: &'a RpcClient,
    dfns: Option<Dfns<'a>>,
    named_vault_ixs: &'a [NamedInstruction],
    config: TransactionConfig,
    nonce_account: Pubkey,
    payer: &'a Keypair,
}

struct Dfns<'a> {
    client: &'a DfnsClient,
    key_ids: HashMap<Pubkey, String>,
}

impl<'a> TxSender<'a> {
    fn new(
        rpc_client: &'a RpcClient,
        dfns_client: Option<&'a DfnsClient>,
        signers: &[NamedSigner],
        named_vault_ixs: &'a [NamedInstruction],
        config: TransactionConfig,
        nonce_account: Pubkey,
        payer: &'a Keypair,
    ) -> Result<Self, Error> {
        let runtime = Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| format!("start the async runtime: {e}"))?;
        let dfns = dfns_client
            .map(|client| {
                fetch_dfns_key_ids(&runtime, client, signers)
                    .map(|key_ids| Dfns { client, key_ids })
            })
            .transpose()?;
        Ok(Self {
            runtime,
            rpc_client,
            dfns,
            named_vault_ixs,
            config,
            nonce_account,
            payer,
        })
    }
    fn send(&self, instructions: &[Instruction], signer: &NamedSigner) -> Result<Signature, Error> {
        let mut sent = Vec::new();
        let label = format!("{}'s transaction", signer.name);
        retry(&label, || {
            for signature in &sent {
                if has_tx_landed(self.rpc_client, signature)? {
                    return Ok(*signature);
                }
            }
            let nonce_value = read_nonce_value(self.rpc_client, self.nonce_account)?;
            let mut transaction = transaction::build_v1_tx_signed_by_payer(
                instructions,
                self.payer,
                nonce_value,
                self.config,
            )?;
            display::print_transaction_details(
                &transaction,
                self.payer.pubkey(),
                self.named_vault_ixs,
            );
            self.sign(&mut transaction, signer)?;
            sent.push(transaction.signatures[0]);
            send_signed_tx(self.rpc_client, &transaction, &label).map_err(Error::Failed)
        })
    }
    fn sign(
        &self,
        transaction: &mut VersionedTransaction,
        signer: &NamedSigner,
    ) -> Result<(), Error> {
        match signer.kind {
            SignerKind::DFNS => match &self.dfns {
                Some(Dfns { client, key_ids }) => {
                    let key_id = key_ids
                        .get(&signer.key)
                        .expect("All DFNS signers should have an associated key id");
                    sign_with_dfns(&self.runtime, client, key_id, transaction, signer)?;
                }
                None => {
                    unreachable!("DFNS client presence has already been validated for DFNS signers")
                }
            },
            SignerKind::Hardware => sign_with_hardware_wallet(transaction, signer)?,
        };
        Ok(())
    }
}
