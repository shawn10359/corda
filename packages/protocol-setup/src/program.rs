//! Reading and rotating a deployed program's upgrade authority, through the
//! upgradeable loader rather than any of our programs.
//!
//! The loader offers two rotations. The unchecked one moves the authority to any
//! address on the current authority's signature alone, and is what a pipeline
//! that owns both ends uses. The checked one additionally requires the incoming
//! authority to sign, which is how a multisig proves it can reach the key before
//! it holds it — its vault PDA signs through CPI when the multisig executes.

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::Instruction;
use solana_keypair::{Keypair, Signer};
use solana_loader_v3_interface::instruction as loader_ix;
use solana_rpc_client::rpc_client::RpcClient;

use crate::rpc::send_once;
use crate::Result;

pub fn set_upgrade_authority_ix(
    program_id: Pubkey,
    current_authority: Pubkey,
    new_authority: Pubkey,
) -> Instruction {
    loader_ix::set_upgrade_authority(&program_id, &current_authority, Some(&new_authority))
}

pub fn set_upgrade_authority_checked_ix(
    program_id: Pubkey,
    current_authority: Pubkey,
    new_authority: Pubkey,
) -> Instruction {
    loader_ix::set_upgrade_authority_checked(&program_id, &current_authority, &new_authority)
}

/// Who may upgrade `program_id`, or `None` when the program is immutable.
///
/// Hand `program_id`'s upgrade authority to `new_authority`, unless it is
/// already there.
///
/// The read-first is what lets a failed deploy be re-run: the rotation is the
/// one closing step that cannot be skipped, so it has to be safe to repeat, and
/// a second unchecked rotation would otherwise fail with the old authority no
/// longer able to sign.
pub fn set_upgrade_authority(
    client: &RpcClient,
    program_id: Pubkey,
    current_authority: &Keypair,
    new_authority: Pubkey,
) -> Result<()> {
    if solana_common::program::upgrade_authority(client, program_id)? == Some(new_authority) {
        return Ok(());
    }
    let ix = set_upgrade_authority_ix(program_id, current_authority.pubkey(), new_authority);
    send_once(client, &[ix], current_authority, &[])
}
