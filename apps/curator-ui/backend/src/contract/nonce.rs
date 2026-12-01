//! The durable-nonce account each custody or Squads instruction is built against.
//!
//! The backend finds and creates these itself, so an instruction granted after deploy has
//! one as soon as it is first prepared and nothing needs storing or publishing. Each vault
//! and instruction gets its own account, since a nonce holds one value and two transactions
//! built on it void each other. The address is `create_with_seed(payer, seed,
//! system_program)`, and the seed hashes a tag, the nonce authority, the vault and the
//! instruction's discriminator. The tag keeps these apart from any account another service
//! derives from the shared payer. Hashing the authority means a new authority gets new
//! accounts, so rotating it needs no cleanup first, and the previous accounts stay behind
//! until the old key withdraws them.

use std::time::Duration;

use anchor_lang::prelude::Pubkey;
use solana_common::{nonce, SendTxParams};
use solana_keypair::Keypair;
use solana_rpc_client::rpc_client::RpcClient;

use super::{ContractError, DurableNonceContext};
use crate::instructions::VaultInstruction;

const SEED_TAG: &[u8] = b"curator-backend";

/// One attempt: a creation whose confirmation is lost still shows up on the re-read that
/// follows it, and any other failure fails the request, which the operator can retry.
const CREATE_PARAMS: SendTxParams = SendTxParams {
    max_attempts: 1,
    retry_backoff: Duration::ZERO,
    compute_unit_price: Some(solana_priority_fees::FALLBACK_MICRO_LAMPORTS_PER_CU),
};

fn nonce_seed(authority: Pubkey, vault: Pubkey, instruction: VaultInstruction) -> String {
    nonce::seed(
        SEED_TAG,
        &authority,
        &[vault.as_ref(), &[instruction.discriminator()]],
    )
}

/// Returns the durable nonce that transactions for `instruction` on `vault` are built on,
/// creating the nonce account first if it doesn't exist yet.
pub fn ensure_durable_nonce(
    rpc: &RpcClient,
    payer: &Keypair,
    authority: Pubkey,
    vault: Pubkey,
    instruction: VaultInstruction,
) -> Result<DurableNonceContext, ContractError> {
    let seed = nonce_seed(authority, vault, instruction);
    let nonce = nonce::create_with_seed_idempotent(rpc, payer, &seed, authority, CREATE_PARAMS)?;
    if nonce.created {
        tracing::info!(
            address = %nonce.address,
            instruction = instruction.config_key(),
            "created durable nonce account"
        );
    }
    Ok(DurableNonceContext {
        nonce_account: nonce.address,
        authority,
        nonce: nonce.account.value,
    })
}
