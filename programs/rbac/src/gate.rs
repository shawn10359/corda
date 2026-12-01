pub mod vault_ix;
pub mod vault_proxy;

pub use vault_ix::*;
pub use vault_proxy::*;

use anchor_lang::prelude::*;

/// Bound a proxy's signed `expires_at` from both sides.
///
/// Every custody/permissioned proxy carries a signed `expires_at` so a
/// durable-nonce transaction — which never expires on its own — can't be replayed
/// or landed as a stale approval later. The signed instruction data puts
/// `expires_at` under the transaction signature, so it can't be tampered with in
/// flight.
///
/// The lower bound rejects a deadline that has already passed. The upper bound
/// rejects one set further ahead than the authority's
/// `expiry_window_seconds`: `expires_at` is chosen by whoever *builds* the
/// transaction, and the curator backend is a separate system, so without this the
/// authority would have to trust that builder's window. `expiry_window_seconds == 0`
/// disables the upper bound, which is what authorities bound before the field
/// existed read.
///
/// This bounds proxied calls only, which is the whole population that carries an
/// `expires_at`: investors call the vault directly and sign normally, so nothing
/// here applies to them.
pub fn require_valid_expiry(expires_at: i64, expiry_window_seconds: u32) -> Result<()> {
    let now = Clock::get()?.unix_timestamp;
    require!(now <= expires_at, RbacError::TransactionExpired);
    if expiry_window_seconds > 0 {
        require!(
            expires_at <= now.saturating_add(i64::from(expiry_window_seconds)),
            RbacError::ExpiryTooFarInFuture
        );
    }
    Ok(())
}

// Re-exports so per-proxy impls can name these types in accessor signatures
// and embed the four gate-account fields without per-file imports.
pub use crate::error::RbacError;
pub use crate::state::VaultAuthority;
pub use vault::program::Vault as VaultProgram;
pub use vault_core::state::Vault;
