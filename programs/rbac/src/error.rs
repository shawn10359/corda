use anchor_lang::prelude::*;

#[error_code]
pub enum RbacError {
    #[msg("Signer is not authorized for this operation")]
    Unauthorized,

    #[msg("No permission has been set for this vault instruction; admin must call set_vault_ix_permission")]
    VaultIxPermissionNotSet,

    #[msg("Provided account does not match the expected binding")]
    WrongBinding,

    #[msg("Vault instruction discriminator is out of range")]
    InvalidVaultIxDiscriminator,

    #[msg("Rent destination must not be the default (all-zero) pubkey")]
    InvalidRentDestination,

    #[msg("Transaction has expired; expires_at is in the past")]
    TransactionExpired,

    #[msg("expires_at is further ahead than the vault's expiry_window_seconds allows")]
    ExpiryTooFarInFuture,
}
