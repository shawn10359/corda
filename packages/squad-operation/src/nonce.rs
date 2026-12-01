use anchor_lang::solana_program::{pubkey::Pubkey, system_instruction};
use retry_prompt::{confirm, retry, Error};
use solana_common::nonce;
use solana_keypair::{Keypair, Signer};
use solana_rpc_client::rpc_client::RpcClient;
use solana_transaction::Hash;
use squad_ixs_builder::SquadTransactionInstructions;
use tx_sender::SendTxParams;

use crate::display;

pub const NONCE_SEED: &str = "squad-operation";

pub fn create_nonce_account(
    client: &RpcClient,
    payer: &Keypair,
    send_tx_params: SendTxParams,
) -> Result<Pubkey, Error> {
    let nonce_account = retry("creating the nonce account", || {
        nonce::create_with_seed_idempotent(
            client,
            payer,
            NONCE_SEED,
            payer.pubkey(),
            send_tx_params,
        )
        .map(|nonce| nonce.address)
        .map_err(|e| Error::Failed(e.to_string()))
    })?;
    display::print_nonce_ready(nonce_account);
    Ok(nonce_account)
}

pub fn prepend_nonce_ixs(
    squads_txs: &mut [SquadTransactionInstructions],
    nonce_account: Pubkey,
    nonce_authority: Pubkey,
) {
    for squad_tx in squads_txs {
        prepend_nonce_ix(squad_tx, nonce_account, nonce_authority);
    }
}

pub fn prepend_nonce_ix(
    squad_tx: &mut SquadTransactionInstructions,
    nonce_account: Pubkey,
    nonce_authority: Pubkey,
) {
    squad_tx.instructions.insert(
        0,
        system_instruction::advance_nonce_account(&nonce_account, &nonce_authority),
    );
}

pub fn withdraw_nonce(
    client: &RpcClient,
    payer: &Keypair,
    nonce_account: Pubkey,
    send_params: SendTxParams,
) {
    // Leaving the nonce account unemptied only strands its rent, so declining
    // to retry here moves on rather than stopping the process.
    loop {
        match nonce::withdraw(client, payer, nonce_account, send_params) {
            Ok(lamports) => return display::print_nonce_withdrawn(nonce_account, lamports),
            Err(e) => {
                display::print_nonce_not_withdrawn(nonce_account, e);
                if !confirm("Retry emptying the nonce account?", true).unwrap_or(false) {
                    return;
                }
            }
        }
    }
}

pub fn read_nonce_value(client: &RpcClient, nonce_account: Pubkey) -> Result<Hash, Error> {
    Ok(nonce::read(client, nonce_account)
        .map_err(|e| format!("read nonce account {nonce_account}: {e}"))?
        .ok_or_else(|| format!("nonce account {nonce_account} is not on chain"))?
        .value)
}
