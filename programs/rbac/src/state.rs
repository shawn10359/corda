use anchor_lang::prelude::*;

/// Capacity of the per-vault permissions table. Sized as a buffer above the
/// current vault instruction surface so new instructions can be added without
/// a struct migration. The valid grant range at any moment is bounded by
/// `vault::MAX_INSTRUCTION_DISCRIMINATOR`, not this.
pub const MAX_VAULT_IX_COUNT: usize = 64;

/// Compile-time guarantee that every discriminator accepted by
/// `set_vault_ix_permission` (bounded by `vault::MAX_INSTRUCTION_DISCRIMINATOR`)
/// indexes within the permissions table. Without this, growing the vault
/// instruction surface past this table could make the instruction panic on an
/// out-of-bounds index.
const _: () = assert!(
    MAX_VAULT_IX_COUNT > vault::MAX_INSTRUCTION_DISCRIMINATOR as usize,
    "permissions table must be larger than the max vault instruction discriminator",
);

/// Per-vault RBAC config. Holds the admin and the per-instruction
/// permissions table indexed by vault instruction discriminator. The PDA
/// derived from `[VAULT_AUTHORITY_SEED, vault.key().as_ref()]` doubles as the
/// vault's authority — vault privileged instructions accept this PDA as signer;
/// RBAC proxy instructions CPI into the vault using the PDA's seeds.
//
// Stored as zero-copy because the permissions table makes the struct ~2 KB.
// Keep the following in mind when modifying it:
// * Fields are grouped by alignment; `bytemuck::Pod` (via `zero_copy`) will
//   make sure of this. `expiry_window_seconds` is the exception: it makes the
//   struct 4-aligned but sits last, because putting it with the other aligned
//   fields would shift `permissions` off its pinned offset, which off-chain
//   readers index from. At 2312 the offset is 4-aligned and the total stays a
//   multiple of 4, so no padding appears.
// * Typed reserved arrays exist so the struct can be extended compatibly:
//     - `_reserved_flags`   for new `u8` flags, kept adjacent to the existing flags
//     - `_reserved_pubkeys` for new scalar `Pubkey` fields (additional admins,
//                           oracle wiring, etc.)
//     - `_reserved`         catch-all 1-byte slots for anything else
//   To add a new field: place it adjacent to the matching reserved array and
//   shrink that array by exactly enough slots to keep the band's total byte
//   length the same. The correctness invariant is that the byte offset of
//   every existing non-reserved field stays unchanged — otherwise
//   already-deployed accounts decode incorrectly. The `pinned_offsets` test
//   below pins those offsets; do not relax it without understanding why a
//   field is moving. The trailing `_reserved` size is also chosen so that
//   `size_of::<VaultAuthority>()` is a multiple of 8.
#[account(zero_copy)]
pub struct VaultAuthority {
    // -------------------------------------------------------------------
    // 1-byte aligned fields: flags
    // -------------------------------------------------------------------
    /// Bump for the PDA. Stored to avoid re-deriving on every CPI.
    pub bump: u8,

    /// Reserved bytes for future u8 flags, kept adjacent to the existing flags
    /// so future flags don't end up scattered at the end of the struct. Shrink
    /// by exactly the number of bytes a new flag consumes so this band's total
    /// byte length is unchanged.
    pub _reserved_flags: [u8; 7],

    // -------------------------------------------------------------------
    // 1-byte aligned fields: scalar Pubkeys
    // -------------------------------------------------------------------
    /// The vault this authority governs.
    pub vault: Pubkey,

    /// Grants/revokes any per-instruction permission on this vault and
    /// rotates itself via `set_vault_authority_admin`.
    pub admin: Pubkey,

    /// Destination address that `reclaim_rent` sweeps the PDA's excess
    /// lamports to. Defaults to `admin` on `bind_vault`; rotate via
    /// `set_rent_destination`.
    pub rent_destination: Pubkey,

    /// Reserved slots for future scalar `Pubkey` fields (additional admins,
    /// oracle wiring, etc.). Shrink by exactly the number of slots a new field
    /// consumes so this band's total byte length is unchanged.
    pub _reserved_pubkeys: [Pubkey; 4],

    // -------------------------------------------------------------------
    // Per-instruction permissions table
    // -------------------------------------------------------------------
    /// `permissions[i]` is the authority allowed to call vault instruction
    /// with discriminator `i`. `Pubkey::default()` (all zeros) means "no
    /// permission set" — the corresponding proxy is uncallable. Initial
    /// state after `bind_vault` is all-default (fail closed). Revoke is
    /// `set_vault_ix_permission(disc, Pubkey::default())`.
    pub permissions: [Pubkey; MAX_VAULT_IX_COUNT],

    // -------------------------------------------------------------------
    // Catch-all reserved bytes for anything that doesn't fit the typed
    // reserves above. Shrink by exactly the number of bytes a new field
    // consumes so this band's total byte length is unchanged.
    // -------------------------------------------------------------------
    pub _reserved: [u8; 32],

    /// Ceiling, in seconds, on how far ahead of now a proxied transaction's
    /// signed `expires_at` may be set. `0` means no ceiling.
    ///
    /// Set by `bind_vault`, changed via `set_expiry_window`. See
    /// [`crate::gate::require_valid_expiry`] for why the ceiling exists.
    ///
    /// Appended rather than carved out of a reserved band, which is what makes
    /// this a schema change: the struct grows, so accounts written before it stop
    /// loading. Deliberate while nothing is live — see the note on `pinned_offsets`.
    pub expiry_window_seconds: u32,
}

impl VaultAuthority {
    pub const SEED_PREFIX: &'static [u8] = b"vault_authority";
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::mem::{offset_of, size_of};

    /// Pin where `permissions` starts. `vault_authority_size` alone does not catch
    /// a field added by shrinking `_reserved_pubkeys`: the total stays 2312 while
    /// the table moves, silently breaking any off-chain reader that indexes it by
    /// discriminator rather than deserializing with the IDL — curator-ui
    /// `rbacTransactions.ts` does exactly that.
    #[test]
    fn vault_authority_permissions_offset() {
        assert_eq!(
            offset_of!(VaultAuthority, permissions),
            232,
            "off-chain readers index the permissions table from this offset"
        );
    }

    #[test]
    fn vault_authority_size() {
        // Pin the on-chain layout. Update only with an intentional schema change.
        assert_eq!(
            size_of::<VaultAuthority>(),
            2316,
            "did you forget to adjust _reserved?"
        );
    }

    // Pin the byte offset of every non-reserved field, and the total size. Both matter:
    // a moved field makes already-written accounts decode wrongly, and a changed size stops
    // them loading at all, because `AccountLoader` slices to exactly `size_of`.
    //
    // While nothing is live, growing the struct is the preferred way to add a field —
    // `expiry_window_seconds` does exactly that — and the reserved bands are left alone for
    // when we no longer have the option. The cost is that accounts written before the change
    // must be recreated: the program stays upgradeable in place, but rbac has no instruction
    // to unbind a vault (`bind_vault` is `init` and requires the vault's authority to still
    // be the bootstrap signer), so a bound `VaultAuthority` cannot be rebuilt in place.
    //
    // Once mainnet accounts exist, growing is no longer available and a new field has to come
    // out of a reserved band instead, keeping every assertion below intact.
    #[test]
    fn pinned_offsets() {
        // Flags band
        assert_eq!(offset_of!(VaultAuthority, bump), 0);

        // Scalar Pubkey band (offset by `_reserved_flags` at 1..8)
        assert_eq!(offset_of!(VaultAuthority, vault), 8);
        assert_eq!(offset_of!(VaultAuthority, admin), 40);
        assert_eq!(offset_of!(VaultAuthority, rent_destination), 72);

        // Permissions table (offset by `_reserved_pubkeys` at 104..232)
        assert_eq!(offset_of!(VaultAuthority, permissions), 232);

        // Reserved-block start offsets are pinned so any expansion of a prior band
        // without compensating reservation shrink is caught here.
        assert_eq!(offset_of!(VaultAuthority, _reserved_pubkeys), 104);
        assert_eq!(offset_of!(VaultAuthority, _reserved), 2280);

        // Appended after the reserves, so it does not disturb anything above it.
        assert_eq!(offset_of!(VaultAuthority, expiry_window_seconds), 2312);
    }
}
