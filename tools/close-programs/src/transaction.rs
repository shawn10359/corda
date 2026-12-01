//! The transactions that close programs.
//!
//! A program's IDL account and ProgramData close in the same transaction with the IDL first since
//! closing the IDL needs the program's upgrade authority.
//!
//! All the programs close in one transaction, since with DFNS each transaction needs its own
//! approval.

use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::bpf_loader_upgradeable;
use anchor_lang::solana_program::instruction::{AccountMeta, Instruction};
use solana_packet::PACKET_DATA_SIZE;
use solana_transaction::{Hash, Message, Transaction};
use tx_sender::add_priority_fee_to_ixs;

use crate::chain::{Deployed, PROGRAM_METADATA_ID};
use crate::error::{Error, Result};

const CLOSE_METADATA_DISCRIMINATOR: u8 = 6;

/// Stands in for the nonce account when checking the size. Any address not already in the
/// message works.
const PLACEHOLDER_NONCE: Pubkey = Pubkey::new_from_array([0xFF; 32]);

#[derive(Debug, Clone, Copy)]
pub struct CloseParams {
    /// Upgrade authority of every program in the transaction. The only signer besides the payer.
    pub authority: Pubkey,
    /// Where the rent of every closed account goes.
    pub recipient: Pubkey,
    /// Pays the fee, and controls the transaction's nonce account, if any.
    pub payer: Pubkey,
    pub compute_unit_price: u64,
}

/// A durable nonce controlled by the transaction's payer.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Nonce {
    pub account: Pubkey,
    pub value: Hash,
}

pub fn close_instructions(programs: &[&Deployed], params: &CloseParams) -> Vec<Instruction> {
    programs
        .iter()
        .flat_map(|program| {
            let idl = program.idl.map(|idl| {
                close_metadata(
                    idl.address,
                    params.authority,
                    program.id,
                    program.program_data,
                    params.recipient,
                )
            });
            let program_close = bpf_loader_upgradeable::close_any(
                &program.program_data,
                &params.recipient,
                Some(&params.authority),
                Some(&program.id),
            );
            idl.into_iter().chain([program_close])
        })
        .collect()
}

/// The message closing `programs` using `nonce`, with the priority fee.
pub fn nonce_message(programs: &[&Deployed], params: &CloseParams, nonce: Nonce) -> Message {
    let instructions = add_priority_fee_to_ixs(
        &close_instructions(programs, params),
        Some(params.compute_unit_price),
    )
    .into_owned();
    let mut message = Message::new_with_nonce(
        instructions,
        Some(&params.payer),
        &nonce.account,
        &params.payer,
    );
    message.recent_blockhash = nonce.value;
    message
}

/// The message closing `programs` using a recent blockhash. Also what's simulated before a nonce
/// transaction, since its nonce account doesn't exist yet.
pub fn blockhash_message(programs: &[&Deployed], params: &CloseParams) -> Message {
    let closes = close_instructions(programs, params);
    let instructions = add_priority_fee_to_ixs(&closes, Some(params.compute_unit_price));
    Message::new(&instructions, Some(&params.payer))
}

/// Refuses `programs` if a nonce transaction closing them is over the packet size. The simulation
/// before a DFNS request uses the smaller blockhash form, so it passes some that this refuses.
pub fn ensure_fits(programs: &[&Deployed], params: &CloseParams) -> Result<()> {
    let nonce = Nonce {
        account: PLACEHOLDER_NONCE,
        value: Hash::default(),
    };
    let transaction = Transaction::new_unsigned(nonce_message(programs, params, nonce));
    let size = bincode::serialized_size(&transaction)
        .map_err(|e| Error::invalid(format!("size the close transaction: {e}")))?;
    if size as usize > PACKET_DATA_SIZE {
        return Err(Error::invalid(format!(
            "closing {} programs takes {size} bytes, over the {PACKET_DATA_SIZE} one transaction \
             holds; pass fewer program ids",
            programs.len()
        )));
    }
    Ok(())
}

/// The programs whose ProgramData `message` closes, in order.
pub fn programs_closed_by(message: &Message) -> Vec<Pubkey> {
    message
        .instructions
        .iter()
        .filter(|instruction| {
            instruction.program_id(&message.account_keys) == &bpf_loader_upgradeable::ID
                && bpf_loader_upgradeable::is_close_instruction(&instruction.data)
        })
        .filter_map(|instruction| {
            // close_any's accounts: ProgramData, recipient, authority, program.
            let program_index = *instruction.accounts.get(3)?;
            Some(message.account_keys[program_index as usize])
        })
        .collect()
}

/// The durable nonce `transaction` uses, if its first instruction advances one.
pub fn nonce_of(transaction: &Transaction) -> Option<Nonce> {
    let advance = solana_transaction::uses_durable_nonce(transaction)?;
    let account = *advance.accounts.first()?;
    Some(Nonce {
        account: transaction.message.account_keys[account as usize],
        value: transaction.message.recent_blockhash,
    })
}

/// The Program Metadata program's `close`. Passing the program and its ProgramData lets the
/// upgrade authority sign, since anchor leaves the IDL account's own authority unset.
fn close_metadata(
    account: Pubkey,
    authority: Pubkey,
    program: Pubkey,
    program_data: Pubkey,
    destination: Pubkey,
) -> Instruction {
    Instruction {
        program_id: PROGRAM_METADATA_ID,
        accounts: vec![
            AccountMeta::new(account, false),
            AccountMeta::new_readonly(authority, true),
            AccountMeta::new_readonly(program, false),
            AccountMeta::new_readonly(program_data, false),
            AccountMeta::new(destination, false),
        ],
        data: vec![CLOSE_METADATA_DISCRIMINATOR],
    }
}

#[cfg(test)]
mod tests {
    use solana_common::program::DeployedProgram;

    use crate::chain::{idl_address, Idl};

    use super::*;

    fn program(with_idl: bool) -> Deployed {
        let id = Pubkey::new_unique();
        Deployed {
            program: DeployedProgram {
                id,
                program_data: bpf_loader_upgradeable::get_program_data_address(&id),
                authority: None,
                rent: 1,
            },
            idl: with_idl.then(|| Idl {
                address: idl_address(&id),
                rent: 1,
            }),
        }
    }

    fn params() -> CloseParams {
        CloseParams {
            authority: Pubkey::new_unique(),
            recipient: Pubkey::new_unique(),
            payer: Pubkey::new_unique(),
            compute_unit_price: 100_000,
        }
    }

    #[test]
    fn the_idl_closes_before_its_program() {
        let program = program(true);
        let params = params();

        let instructions = close_instructions(&[&program], &params);

        assert_eq!(instructions.len(), 2);
        let idl_close = &instructions[0];
        assert_eq!(idl_close.program_id, PROGRAM_METADATA_ID);
        assert_eq!(idl_close.data, [CLOSE_METADATA_DISCRIMINATOR]);
        let accounts: Vec<_> = idl_close.accounts.iter().map(|meta| meta.pubkey).collect();
        assert_eq!(
            accounts,
            [
                idl_address(&program.id),
                params.authority,
                program.id,
                program.program_data,
                params.recipient
            ]
        );
        assert!(idl_close.accounts[1].is_signer);
        assert_eq!(instructions[1].program_id, bpf_loader_upgradeable::ID);
    }

    #[test]
    fn a_program_without_an_idl_closes_alone() {
        let program = program(false);
        assert_eq!(close_instructions(&[&program], &params()).len(), 1);
    }

    #[test]
    fn a_generation_of_three_programs_fits_one_transaction() {
        let programs: Vec<_> = (0..3).map(|_| program(true)).collect();
        let refs: Vec<_> = programs.iter().collect();

        assert!(ensure_fits(&refs, &params()).is_ok());
    }

    #[test]
    fn more_than_one_transaction_holds_is_refused() {
        let programs: Vec<_> = (0..12).map(|_| program(true)).collect();
        let refs: Vec<_> = programs.iter().collect();

        assert!(ensure_fits(&refs, &params()).is_err());
    }

    #[test]
    fn a_nonce_message_reads_back_its_programs_and_nonce() {
        let programs = [program(true), program(false)];
        let nonce = Nonce {
            account: Pubkey::new_unique(),
            value: Hash::new_from_array([3; 32]),
        };

        let message = nonce_message(&[&programs[0], &programs[1]], &params(), nonce);

        assert_eq!(
            programs_closed_by(&message),
            [programs[0].id, programs[1].id]
        );
        assert_eq!(nonce_of(&Transaction::new_unsigned(message)), Some(nonce));
    }
}
