//! Emptying a key that is no longer needed.

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::solana_program::system_instruction;
use solana_keypair::{Keypair, Signer};
use solana_rpc_client::rpc_client::RpcClient;
use solana_transaction::Transaction;
use tx_sender::{add_priority_fee_to_ixs, send_tx_with_retries, SendTxParams};

use crate::{Error, Result};

/// Move everything `from` holds to `destination`, keeping back only the fee for
/// the transfer itself, and report the lamports moved.
///
/// A balance that would not cover the fee moves nothing and reports zero, so a
/// key an earlier run already emptied is not an error.
pub fn sweep(
    client: &RpcClient,
    from: &Keypair,
    destination: Pubkey,
    params: SendTxParams,
) -> Result<u64> {
    let balance = crate::balance(client, &from.pubkey())?;
    if balance == 0 {
        return Ok(0);
    }
    let blockhash = client
        .get_latest_blockhash()
        .map_err(|e| Error::rpc("read a recent blockhash", e))?;
    let priced = |instructions: &[Instruction]| {
        add_priority_fee_to_ixs(instructions, params.compute_unit_price).into_owned()
    };
    let mut probe = Transaction::new_with_payer(
        &priced(&[system_instruction::transfer(
            &from.pubkey(),
            &destination,
            balance,
        )]),
        Some(&from.pubkey()),
    );
    // The RPC won't price a message without a recent blockhash.
    probe.message.recent_blockhash = blockhash;
    let fee = client
        .get_fee_for_message(&probe.message)
        .map_err(|e| Error::rpc("price the sweep", e))?;
    let Some(amount) = balance.checked_sub(fee).filter(|amount| *amount > 0) else {
        return Ok(0);
    };
    let ix = system_instruction::transfer(&from.pubkey(), &destination, amount);
    if let Err(e) = send_tx_with_retries(client, from, &[ix], &[from], params, Some("sweep")) {
        if crate::balance(client, &from.pubkey()).ok() != Some(0) {
            return Err(Error::Rpc(format!("sweep {}: {e}", from.pubkey())));
        }
    }
    Ok(amount)
}
