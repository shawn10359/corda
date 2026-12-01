//! Serialises a sample [`ComplianceAttestationMessage`] and prints its base64 to
//! stdout (or writes it to the file given as the first argument). This is the source
//! of truth for the on-wire attestation format: the investor-gateway conformance test
//! (`ComplianceAttestationMessageTest`) runs this binary, builds the same message with
//! its own Kotlin serializer, and asserts the bytes match — so the two can't drift.
//!
//! The inputs are fixed and arbitrary; only the byte layout is under test. Kept in sync
//! with the Kotlin test by convention.

use anchor_lang::prelude::*;
use base64::Engine;
use vault_core::attestation::{
    AttestationAction, AttestationWitness, ComplianceAttestationMessage,
};

fn main() {
    let message = ComplianceAttestationMessage::new(
        Pubkey::new_from_array([1u8; 32]),
        Pubkey::new_from_array([2u8; 32]),
        Pubkey::new_from_array([3u8; 32]),
        AttestationAction::Redemption,
        1_000_000_000_000,
        42,
        AttestationWitness {
            expires_at: 1_700_000_000,
            nonce: [7u8; 32],
        },
    );

    let bytes = borsh::to_vec(&message).expect("serialization is infallible");
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);

    match std::env::args().nth(1) {
        Some(path) => std::fs::write(&path, encoded).expect("write output file"),
        None => println!("{encoded}"),
    }
}
