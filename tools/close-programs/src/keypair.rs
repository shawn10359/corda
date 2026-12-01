//! Closing programs whose upgrade authority is a local keypair.

use std::time::Duration;

use anchor_lang::prelude::Pubkey;
use solana_common::{format_sol, funding};
use solana_keypair::{Keypair, Signer};
use solana_rpc_client::rpc_client::RpcClient;
use tx_sender::{send_tx_with_retries, SendTxParams};

use crate::chain::{self, Deployed};
use crate::list;
use crate::transaction::{blockhash_message, close_instructions, CloseParams};

const SEND_ATTEMPTS: u32 = 3;
const SEND_BACKOFF: Duration = Duration::from_secs(5);

pub struct KeypairCloser<'a> {
    pub rpc: &'a RpcClient,
    pub authority: &'a Keypair,
    pub payer: &'a Keypair,
    pub recipient: Pubkey,
    pub compute_unit_price: u64,
}

impl KeypairCloser<'_> {
    /// Close `programs` in one transaction. Returns false, without sending anything, when a
    /// program is held by another authority, or when a dry run's simulation fails. A failed send
    /// doesn't count, since it may still have landed, so the caller checks what actually closed.
    pub fn close(&self, programs: &[&Deployed], dry_run: bool) -> bool {
        let authority = self.authority.pubkey();
        if let Some(other) = programs
            .iter()
            .find(|program| program.authority != Some(authority))
        {
            println!(
                "  {} is not held by the --keypair {authority}, so nothing is closed",
                other.id
            );
            return false;
        }

        let params = CloseParams {
            authority,
            recipient: self.recipient,
            payer: self.payer.pubkey(),
            compute_unit_price: self.compute_unit_price,
        };
        let ids = list(programs.iter().map(|program| program.id));
        if dry_run {
            return match chain::simulate(self.rpc, &blockhash_message(programs, &params)) {
                Ok(()) => {
                    println!("  would close {ids}");
                    true
                }
                Err(e) => {
                    println!("  closing {ids} would fail: {e}");
                    false
                }
            };
        }
        if let Err(e) = send_tx_with_retries(
            self.rpc,
            self.payer,
            &close_instructions(programs, &params),
            &[self.payer, self.authority],
            self.send_params(),
            Some("close"),
        ) {
            println!("  closing {ids} failed: {e}");
        }
        true
    }

    /// Send all of the authority's SOL to the recipient, returning whether it's confirmed empty
    /// afterwards. Runs after the closes, so their fees are already paid.
    pub fn sweep(&self) -> bool {
        let from = self.authority.pubkey();
        match funding::sweep(self.rpc, self.authority, self.recipient, self.send_params()) {
            Ok(swept) => println!("SWEPT  {from} — {} SOL", format_sol(swept)),
            Err(e) => println!("ERROR  sweeping {from} failed: {e}"),
        }
        match chain::balance(self.rpc, &from) {
            Ok(0) => true,
            Ok(left) => {
                println!("ERROR  {from} — still holds {} SOL", format_sol(left));
                false
            }
            Err(e) => {
                println!("ERROR  {from} — could not confirm it is empty: {e}");
                false
            }
        }
    }

    fn send_params(&self) -> SendTxParams {
        SendTxParams {
            max_attempts: SEND_ATTEMPTS,
            retry_backoff: SEND_BACKOFF,
            compute_unit_price: Some(self.compute_unit_price),
        }
    }
}
