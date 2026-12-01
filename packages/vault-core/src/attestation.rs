//! Compliance-attestation message format. Both the on-chain verifier in
//! `vault::attestation` and the off-chain signer (tests, future client
//! SDKs) use [`ComplianceAttestationMessage`] as the single source of
//! truth for the bytes that get Ed25519-signed.
//!
//! Enums in this module are encoded by Borsh as a single-byte variant
//! index in declaration order (Borsh 1.x spec, <https://borsh.io>). The
//! on-wire byte for a variant is therefore stable across rebuilds; adding
//! a new variant only extends the byte range, while reordering or
//! removing a variant is a wire-format break.

use anchor_lang::prelude::*;

/// The subset of [`ComplianceAttestationMessage`] fields that the on-chain
/// verifier can't reconstruct from its own context, so the caller has to
/// hand them over as instruction args.
#[derive(AnchorSerialize, AnchorDeserialize, Copy, Clone, Debug, PartialEq, Eq)]
pub struct AttestationWitness {
    /// Unix seconds. Verifier rejects when `now > expires_at`.
    pub expires_at: i64,
    /// Per-attestation random nonce; prevents replay.
    pub nonce: [u8; 32],
}

/// The message a compliance authority signs to authorise a per-investor
/// vault action. The on-wire payload is the borsh serialization of this
/// struct in declaration order; the leading [`Self::DOMAIN`] makes
/// "this is a Corda compliance attestation" distinguishable up front
/// without parsing the rest.
#[derive(AnchorSerialize, AnchorDeserialize, Clone, Debug, PartialEq, Eq)]
pub struct ComplianceAttestationMessage {
    /// Domain separator, always [`Self::DOMAIN`].
    pub domain: [u8; 31],
    /// Vault program ID. Pins the message to a specific deployed program
    /// so an attestation can't be replayed against a fork.
    pub program_id: Pubkey,
    pub vault: Pubkey,
    pub investor: Pubkey,
    pub action: AttestationAction,
    /// stablecoin for [`AttestationAction::Investment`], vToken for
    /// [`AttestationAction::Redemption`].
    pub amount: u64,
    /// Proposal id supplied by the caller; the verifier ties this to the
    /// proposal PDA being created.
    pub request_id: u64,
    pub witness: AttestationWitness,
}

impl ComplianceAttestationMessage {
    pub const DOMAIN: [u8; 31] = *b"CORDA_COMPLIANCE_ATTESTATION_V1";

    pub fn new(
        program_id: Pubkey,
        vault: Pubkey,
        investor: Pubkey,
        action: AttestationAction,
        amount: u64,
        request_id: u64,
        witness: AttestationWitness,
    ) -> Self {
        Self {
            domain: Self::DOMAIN,
            program_id,
            vault,
            investor,
            action,
            amount,
            request_id,
            witness,
        }
    }
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, Copy, Debug, PartialEq, Eq)]
#[repr(u8)]
#[borsh(use_discriminant = true)]
pub enum AttestationAction {
    Investment = 0,
    Redemption = 1,
}

#[cfg(feature = "client")]
impl ComplianceAttestationMessage {
    /// Borsh-serialize this message, sign it with `signer`, and bundle the
    /// signature into an Ed25519 sigverify instruction that the vault
    /// verifier expects in the same transaction. Available under the
    /// `client` feature, which pulls in the host-only `solana-keypair`
    /// crate; on-chain program builds skip this impl.
    pub fn signed_ed25519_ix(&self, signer: &solana_keypair::Keypair) -> instruction::Instruction {
        use solana_keypair::Signer;
        let bytes = borsh::to_vec(self).expect("attestation message serialization is infallible");
        let signature = signer.sign_message(&bytes);
        let sig_bytes: [u8; 64] = signature
            .as_ref()
            .try_into()
            .expect("64-byte ed25519 signature");
        let pk_bytes: [u8; 32] = signer.pubkey().to_bytes();
        ed25519_ix_from_parts(&bytes, &sig_bytes, &pk_bytes)
    }
}

/// Build the Ed25519 sigverify instruction the vault verifier expects from an
/// already-signed attestation: the borsh message bytes, their 64-byte
/// signature, and the 32-byte signer public key. Use this when the signature
/// comes from an external signer — the investor gateway's HSM — rather than a
/// local keypair. [`ComplianceAttestationMessage::signed_ed25519_ix`] is the
/// local-keypair wrapper over this.
///
/// The instruction must precede the `create_*_proposal` instruction so the
/// vault can read it from the instructions sysvar.
#[cfg(feature = "client")]
pub fn ed25519_ix_from_parts(
    message: &[u8],
    signature: &[u8; 64],
    signer_pubkey: &[u8; 32],
) -> instruction::Instruction {
    solana_ed25519_program::new_ed25519_instruction_with_signature(
        message,
        signature,
        signer_pubkey,
    )
}

/// Build a complete compliance attestation: pack the message with a fresh
/// nonce, sign it, and return `(ed25519_verify_ix, witness)`.
///
/// To use the result, send a transaction containing both:
/// 1. `ed25519_verify_ix` — must come *before* the `create_*_proposal`
///    instruction so the vault can read it from the instructions sysvar.
/// 2. The `create_*_proposal` instruction, with `witness` passed in its
///    `CreateProposalParams.attestation` /
///    `CreateRedemptionParams.attestation` field; the verifier rebuilds
///    the signed bytes from the instruction context plus the witness and
///    checks they match the ed25519 verifier's payload.
#[cfg(feature = "client")]
pub struct AttestationBuildRequest<'a> {
    pub compliance_authority: &'a solana_keypair::Keypair,
    pub vault_program_id: Pubkey,
    pub vault: Pubkey,
    pub investor: Pubkey,
    pub action: AttestationAction,
    pub amount: u64,
    pub request_id: u64,
    pub expires_at: i64,
}

#[cfg(feature = "client")]
pub fn build_attestation(
    request: AttestationBuildRequest<'_>,
) -> (instruction::Instruction, AttestationWitness) {
    let witness = AttestationWitness {
        expires_at: request.expires_at,
        nonce: rand::random(),
    };
    let ed25519_ix = ComplianceAttestationMessage::new(
        request.vault_program_id,
        request.vault,
        request.investor,
        request.action,
        request.amount,
        request.request_id,
        witness,
    )
    .signed_ed25519_ix(request.compliance_authority);
    (ed25519_ix, witness)
}
