//! Transaction plumbing over a plain `RpcClient`, so callers keep whatever
//! client and commitment they already have rather than being handed another
//! wrapper type.

use std::time::Duration;

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::{InstructionData, ToAccountMetas};
use solana_keypair::Keypair;
use solana_rpc_client::rpc_client::RpcClient;
use tx_sender::{send_tx_with_retries, SendTxParams, DEFAULT_COMPUTE_UNIT_PRICE};

use crate::{Result, SetupError};

/// How every transaction here is sent. Public so callers using `solana-common` send the same way.
pub const SEND_PARAMS: SendTxParams = SendTxParams {
    max_attempts: 5,
    retry_backoff: Duration::from_secs(2),
    compute_unit_price: Some(DEFAULT_COMPUTE_UNIT_PRICE),
};

/// Sign and submit `instructions`, paid for by `payer`, retrying against a fresh
/// blockhash. Any other signer the instructions need goes in `signers`;
/// duplicates are harmless.
pub fn send(
    client: &RpcClient,
    instructions: &[Instruction],
    payer: &Keypair,
    signers: &[&Keypair],
) -> Result<()> {
    send_with_attempts(
        client,
        instructions,
        payer,
        signers,
        SEND_PARAMS.max_attempts,
    )
}

/// For an authority rotation, a send that actually lands but is reported as
/// failed (a dropped confirmation, a network blip) leaves the old signer no
/// longer the on-chain authority. A retry would fail on-chain with an
/// authorization error instead of a network one. We attempt once only, since
/// retries here don't help.
pub fn send_once(
    client: &RpcClient,
    instructions: &[Instruction],
    payer: &Keypair,
    signers: &[&Keypair],
) -> Result<()> {
    send_with_attempts(client, instructions, payer, signers, 1)
}

fn send_with_attempts(
    client: &RpcClient,
    instructions: &[Instruction],
    payer: &Keypair,
    signers: &[&Keypair],
    max_attempts: u32,
) -> Result<()> {
    let mut all: Vec<&Keypair> = vec![payer];
    all.extend_from_slice(signers);
    send_tx_with_retries(
        client,
        payer,
        instructions,
        &all,
        SendTxParams {
            max_attempts,
            ..SEND_PARAMS
        },
        None,
    )
    .map(|_| ())
    .map_err(|e| SetupError::Rpc(e.to_string()))
}

pub(crate) fn build_ix<A, I>(program_id: Pubkey, accounts: A, args: I) -> Instruction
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
