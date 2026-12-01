use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::AccountMeta;
use anchor_lang::{self, declare_program};

declare_program!(vault);

/// The IDL the bindings above were generated from, verbatim. Compare it
/// against what a deployment actually has to catch a client built for a
/// different interface than the one deployed.
pub const IDL: &str = include_str!("../idls/vault.json");

pub use vault::*;

impl accounts::Vault {
    /// The remaining accounts an instruction that reads the vault's prices takes: the oracle
    /// wrapper program, then each token's wrapper config and price feed.
    pub fn oracle_accounts(&self, oracle_wrapper_program: Pubkey) -> [AccountMeta; 5] {
        [
            oracle_wrapper_program,
            self.vtoken_oracle_wrapper_config,
            self.vtoken_price_feed,
            self.stablecoin_oracle_wrapper_config,
            self.stablecoin_price_feed,
        ]
        .map(|address| AccountMeta::new_readonly(address, false))
    }
}

pub fn vault_pda(program_id: Pubkey, vault_id: u64) -> Pubkey {
    Pubkey::find_program_address(&[b"vault", &vault_id.to_le_bytes()], &program_id).0
}

/// Singleton per vault program — no vault id in the seeds — recording the one
/// key allowed to call `initialize_vault`.
pub fn protocol_config_pda(program_id: Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[b"protocol_config"], &program_id).0
}

pub fn fee_escrow_pda(program_id: Pubkey, vault: Pubkey) -> Pubkey {
    Pubkey::find_program_address(&[b"fee_escrow", vault.as_ref()], &program_id).0
}
