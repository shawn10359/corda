use anchor_lang::prelude::*;

/// Singleton config PDA, created once by the program upgrade authority via
/// `initialize_protocol_config`. Pins the pubkey that is allowed to call
/// `initialize_vault`, so vault creation is not open to arbitrary callers.
#[account]
#[derive(InitSpace)]
pub struct ProtocolConfig {
    /// The sole signer permitted to call `initialize_vault`.
    pub init_authority: Pubkey,

    /// PDA bump.
    pub bump: u8,
}

impl ProtocolConfig {
    pub const SEED_PREFIX: &'static [u8] = b"protocol_config";
}
