use anchor_lang::prelude::*;
use anchor_lang::solana_program::instruction::Instruction;
use solana_ed25519_program::{
    Ed25519SignatureOffsets, DATA_START, PUBKEY_SERIALIZED_SIZE, SIGNATURE_OFFSETS_SERIALIZED_SIZE,
    SIGNATURE_OFFSETS_START, SIGNATURE_SERIALIZED_SIZE,
};
use solana_instructions_sysvar::load_instruction_at_checked;
pub use vault_core::attestation::AttestationWitness;
use vault_core::attestation::{AttestationAction, ComplianceAttestationMessage};

use crate::{errors::VaultError, state::Vault};

const ED25519_PROGRAM_ID: Pubkey = pubkey!("Ed25519SigVerify111111111111111111111111111");

pub struct AttestationVerification<'a, 'info> {
    pub instructions_sysvar: &'a AccountInfo<'info>,
    pub vault_key: Pubkey,
    pub vault: &'a Vault,
    pub investor: Pubkey,
    pub action: AttestationAction,
    pub amount: u64,
    pub request_id: u64,
    pub now_unix: i64,
    pub witness: AttestationWitness,
}

pub fn verify_attestation(input: AttestationVerification<'_, '_>) -> Result<()> {
    require!(
        input.vault.compliance_authority != Pubkey::default(),
        VaultError::ComplianceAuthorityNotConfigured
    );
    require!(
        input.witness.expires_at >= input.now_unix,
        VaultError::AttestationExpired
    );

    let expected_message = borsh::to_vec(&ComplianceAttestationMessage::new(
        crate::ID,
        input.vault_key,
        input.investor,
        input.action,
        input.amount,
        input.request_id,
        input.witness,
    ))
    .expect("attestation message serialization is infallible");

    let (signed_public_key, signed_message) = read_ed25519_instruction(input.instructions_sysvar)?;
    require!(
        signed_public_key.as_slice() == input.vault.compliance_authority.as_ref(),
        VaultError::InvalidAttestationSigner
    );
    require!(
        signed_message.as_slice() == expected_message.as_slice(),
        VaultError::InvalidAttestationMessage
    );

    Ok(())
}

/// Locate the Ed25519 signature-verification instruction in the current
/// transaction and return the signed public key and message bytes.
///
/// The instruction is found by scanning the transaction for the Ed25519
/// program ID, so it tolerates additional pre-instructions being inserted
/// (e.g. `SetComputeUnitLimit`). Exactly one Ed25519 instruction must be
/// present; transactions with zero or more than one are rejected.
fn read_ed25519_instruction(instructions_sysvar: &AccountInfo) -> Result<(Vec<u8>, Vec<u8>)> {
    let mut found: Option<Instruction> = None;
    let mut index: usize = 0;
    while let Ok(ix) = load_instruction_at_checked(index, instructions_sysvar) {
        if ix.program_id == ED25519_PROGRAM_ID {
            require!(found.is_none(), VaultError::InvalidAttestationInstruction);
            found = Some(ix);
        }
        index = index
            .checked_add(1)
            .ok_or(error!(VaultError::InvalidAttestationInstruction))?;
    }

    let ed25519_ix = found.ok_or(error!(VaultError::MissingAttestationInstruction))?;
    parse_ed25519_instruction_data(ed25519_ix.data.as_slice())
}

fn parse_ed25519_instruction_data(data: &[u8]) -> Result<(Vec<u8>, Vec<u8>)> {
    require!(
        data.len() >= DATA_START,
        VaultError::InvalidAttestationInstruction
    );
    require!(data[0] == 1, VaultError::InvalidAttestationInstruction); // exactly one signature record

    let offsets_bytes = data
        .get(SIGNATURE_OFFSETS_START..SIGNATURE_OFFSETS_START + SIGNATURE_OFFSETS_SERIALIZED_SIZE)
        .ok_or(error!(VaultError::InvalidAttestationInstruction))?;
    let offsets: Ed25519SignatureOffsets = bytemuck::pod_read_unaligned(offsets_bytes);

    require!(
        offsets.signature_instruction_index == u16::MAX
            && offsets.public_key_instruction_index == u16::MAX
            && offsets.message_instruction_index == u16::MAX,
        VaultError::InvalidAttestationInstruction
    );

    let public_key_offset = offsets.public_key_offset as usize;
    let signature_offset = offsets.signature_offset as usize;
    let message_offset = offsets.message_data_offset as usize;
    let message_size = offsets.message_data_size as usize;

    let signature_end = signature_offset
        .checked_add(SIGNATURE_SERIALIZED_SIZE)
        .ok_or(error!(VaultError::InvalidAttestationInstruction))?;
    let public_key_end = public_key_offset
        .checked_add(PUBKEY_SERIALIZED_SIZE)
        .ok_or(error!(VaultError::InvalidAttestationInstruction))?;
    let message_end = message_offset
        .checked_add(message_size)
        .ok_or(error!(VaultError::InvalidAttestationInstruction))?;

    require!(
        signature_end <= data.len() && public_key_end <= data.len() && message_end <= data.len(),
        VaultError::InvalidAttestationInstruction
    );

    // The runtime verifies the signature itself; we only need the signed key+message bytes.
    let public_key = data[public_key_offset..public_key_end].to_vec();
    let message = data[message_offset..message_end].to_vec();
    Ok((public_key, message))
}
