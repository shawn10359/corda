use anchor_lang::prelude::*;

// The Vault struct is stored as a zero-copy account as it's too big to keep on the stack. Keep
// the following in mind when modifying it:
// * Fields are grouped by alignment with largest-aligned first so that there is no hidden
//   padding inside the struct. `bytemuck::Pod` (via `zero_copy`) will make sure of this.
// * `bool` is not Pod compatible and so `u8` should be used instead (0 = false, non-zero = true)
//   with helper functions. This is will unfortunately affect IDL clients.
// * Typed reserved arrays exist so the struct can be extended compatibly:
//     - `_reserved_u64`     for new `u64`/`i64` fields (counters, timestamps, tunables)
//     - `_reserved_u16`     for new `u16` fields (e.g. new bps params)
//     - `_reserved_flags`   for new `u8` flags, kept adjacent to the existing flags
//     - `_reserved_pubkeys` for new `Pubkey` fields (authorities, oracle wiring, etc.)
//     - `_reserved`         catch-all 1-byte slots for anything else
//   To add a new field: place it adjacent to the matching reserved array and shrink that
//   array by exactly enough slots to keep the band's total byte length the same. The
//   correctness invariant is that the byte offset of every existing non-reserved field
//   stays unchanged — otherwise already-deployed accounts decode incorrectly. The
//   `pinned_offsets` test below pins those offsets; do not relax it without understanding
//   why a field is moving. The trailing `_reserved` size is also chosen so that
//   `size_of::<Vault>()` is a multiple of 8.
#[account(zero_copy)]
pub struct Vault {
    // -------------------------------------------------------------------
    // 8-byte aligned fields
    // -------------------------------------------------------------------
    /// Unique vault identifier used in PDA seeds
    pub vault_id: u64,

    /// Unsettled deposit stablecoin
    pub pending_deposit_stablecoin: u64,

    /// stablecoin offramped to curator destination but not yet settled into vTokens.
    /// Bookkeeping only; the vault does not maintain an on-chain AUM field.
    pub pending_offramped_stablecoin: u64,

    /// vTokens locked awaiting redemption
    pub vtoken_to_redeem: u64,

    /// Minimum investment amount
    pub min_investment: u64,

    /// Timestamp of the most recent inbound investment transaction
    pub last_inbound_at: i64,

    /// stablecoin amount of the most recent inbound investment transaction
    pub last_inbound_volume_stablecoin: u64,

    /// Timestamp of the most recent outbound redemption transaction
    pub last_outbound_at: i64,

    /// stablecoin amount of the most recent outbound redemption transaction
    pub last_outbound_volume_stablecoin: u64,

    /// Current stablecoin volume of async investment requests that are not settled yet
    /// (includes Pending + Accepted receipts/proposals)
    pub outstanding_inbound_volume_stablecoin: u64,

    /// Current count of async investment requests that are not settled yet
    /// (includes Pending + Accepted receipts/proposals)
    pub outstanding_inbound_tx_count: u64,

    /// Current stablecoin volume of async redemption requests that are not settled yet
    /// (includes Pending redemption proposals)
    pub outstanding_outbound_volume_stablecoin: u64,

    /// Current count of async redemption requests that are not settled yet
    /// (includes Pending redemption proposals)
    pub outstanding_outbound_tx_count: u64,

    /// Reserved 8-byte slots for future u64/i64 fields (counters, timestamps, tunables).
    /// Shrink by exactly the number of slots a new field consumes so this band's total
    /// byte length is unchanged.
    pub _reserved_u64: [u64; 16],

    // -------------------------------------------------------------------
    // 2-byte aligned fields
    // -------------------------------------------------------------------
    /// Entry fee in basis points (e.g. 200 = 2%, max 1000 = 10%)
    pub entry_fee_bps: u16,

    /// Exit fee in basis points (e.g. 200 = 2%, max 1000 = 10%)
    pub exit_fee_bps: u16,

    /// Maximum allowed deviation, in basis points, between a caller-supplied
    /// implied vToken price (derived from settlement inputs) and the live
    /// oracle price. Settlements outside this band fail with
    /// `PriceOutOfTolerance`. Capped by `PRICE_TOLERANCE_MAX_BPS`.
    pub price_tolerance_bps: u16,

    /// Reserved 2-byte slots for future u16 fields (e.g. new bps params).
    /// Shrink by exactly the number of slots a new field consumes so this band's total
    /// byte length is unchanged.
    pub _reserved_u16: [u16; 7],

    // -------------------------------------------------------------------
    // 1-byte aligned fields (which includes `Pubkey` as it is `[u8; 32]`)
    // -------------------------------------------------------------------
    /// Bump seed for PDA derivation
    pub bump: u8,

    /// 0 = deposits open, non-zero = paused. New vaults are initialized paused and do not take
    /// deposits until `resume` opens it.
    ///
    /// Use the helper methods for access.
    pub deposits_paused: u8,

    /// 0 = redemptions open, non-zero = paused. New vaults are initialized paused like
    /// `deposits_paused`.
    ///
    /// Use the helper methods for access.
    pub redemptions_paused: u8,

    /// 0 = vault active, non-zero = emergency stop engaged. Hard kill switch
    /// distinct from the granular pause flags. Use the helper methods.
    pub emergency_stop: u8,

    /// Reserved bytes for future u8 flags, kept adjacent to the existing flags so
    /// future flags don't end up scattered at the end of the struct. Shrink by exactly
    /// the number of bytes a new flag consumes so this band's total byte length is
    /// unchanged.
    pub _reserved_flags: [u8; 16],

    /// Authority gating all privileged vault operations. Set at init to the
    /// bootstrap signer; expected to be rotated via `set_authority` to an
    /// RBAC-program PDA.
    pub authority: Pubkey,

    /// Public key used to sign investor compliance attestations.
    pub compliance_authority: Pubkey,

    /// Stablecoin mint (legacy SPL Token)
    pub stablecoin_mint: Pubkey,

    /// vToken mint - vault share token (legacy SPL Token)
    pub vtoken_mint: Pubkey,

    /// Vault's stablecoin token account
    pub stablecoin_vault: Pubkey,

    /// Escrow token account for locked vTokens awaiting redemption settlement
    pub vtoken_vault: Pubkey,

    /// Pinned stablecoin token account that receives entry/exit fees on every
    /// settlement. Pinning this on-chain prevents a compromised curator from
    /// redirecting fees to an attacker-controlled account.
    pub fee_recipient: Pubkey,

    /// Pinned stablecoin token account that `transfer_to_tokenizer` offramps
    /// vault stablecoin to. Pinning prevents a compromised curator from draining
    /// vault stablecoin to an attacker-controlled account.
    pub offramp_destination: Pubkey,

    /// Address of the oracle wrapper config PDA. `Pubkey::default()` means this
    /// vault has no vToken oracle wired; `get_vtoken_price` reports that as
    /// `PriceOracleNotConfigured`.
    pub vtoken_oracle_wrapper_config: Pubkey,

    /// Address of the vtoken price feed account
    pub vtoken_price_feed: Pubkey,

    /// Address of the stablecoin price oracle wrapper config. `Pubkey::default()`
    /// means no stablecoin oracle is wired; `get_stablecoin_price` reports that as
    /// `PriceOracleNotConfigured`.
    pub stablecoin_oracle_wrapper_config: Pubkey,

    /// Address of the stablecoin price feed account
    pub stablecoin_price_feed: Pubkey,

    /// Reserved slots for future Pubkey fields (new authorities, oracle wiring, etc.).
    /// Shrink by exactly the number of slots a new field consumes so this band's total
    /// byte length is unchanged.
    pub _reserved_pubkeys: [Pubkey; 7],

    // -------------------------------------------------------------------
    // Catch-all reserved bytes for the 1-byte band (anything that doesn't
    // fit the typed reserves above). Shrink by exactly the number of bytes
    // a new field consumes so this band's total byte length is unchanged.
    // -------------------------------------------------------------------
    pub _reserved: [u8; 272],
}

impl Vault {
    pub const SEED_PREFIX: &'static [u8] = b"vault";

    /// Seed prefix for the vault's fee-escrow token account PDA:
    /// `[FEE_ESCROW_SEED, vault_key]`. The escrow is a program-derived,
    /// vault-authority stablecoin account created in `initialize_vault`; it holds
    /// entry fees from subscription until settlement or refund.
    pub const FEE_ESCROW_SEED: &'static [u8] = b"fee_escrow";

    pub fn is_deposits_paused(&self) -> bool {
        self.deposits_paused != 0
    }

    pub fn is_redemptions_paused(&self) -> bool {
        self.redemptions_paused != 0
    }

    pub fn pause_deposits(&mut self) {
        self.deposits_paused = 1;
    }

    pub fn resume_deposits(&mut self) {
        self.deposits_paused = 0;
    }

    pub fn pause_redemptions(&mut self) {
        self.redemptions_paused = 1;
    }

    pub fn resume_redemptions(&mut self) {
        self.redemptions_paused = 0;
    }

    pub fn deposits_open(&self) -> bool {
        !self.is_deposits_paused()
    }

    pub fn redemptions_open(&self) -> bool {
        !self.is_redemptions_paused()
    }

    /// Raw kill-switch state predicate. Used in handler bodies that need to
    /// test the flag directly (the `engage` / `lift` transitions) and as the
    /// building block for `deposits_open` / `redemptions_open` / `vault_active`.
    /// For Anchor account constraints prefer the positive `vault_active()` to
    /// avoid a double negative at the call site.
    pub fn is_emergency_stopped(&self) -> bool {
        self.emergency_stop != 0
    }

    pub fn vault_active(&self) -> bool {
        !self.is_emergency_stopped()
    }

    pub fn engage_emergency_stop(&mut self) {
        self.emergency_stop = 1;
    }

    pub fn lift_emergency_stop(&mut self) {
        self.emergency_stop = 0;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::mem::{offset_of, size_of};

    #[test]
    fn vault_size() {
        // Pin the on-chain layout. Update only with an intentional schema change.
        assert_eq!(
            size_of::<Vault>(),
            1152,
            "did you forget to adjust _reserved?"
        );
    }

    // Pin the byte offset of every non-reserved field. The correctness invariant for
    // upgrading the struct in place is that these offsets do not change — moving a field
    // would cause already-deployed accounts on chain to decode incorrectly. When adding a
    // new field, shrink the matching `_reserved_*` array by exactly the number of slots
    // the new field occupies; every assertion below must continue to hold. Update an
    // offset here ONLY for a deliberate, breaking schema change that you intend to deploy
    // to a fresh program address.
    #[test]
    fn pinned_offsets() {
        // 8-byte band
        assert_eq!(offset_of!(Vault, vault_id), 0);
        assert_eq!(offset_of!(Vault, pending_deposit_stablecoin), 8);
        assert_eq!(offset_of!(Vault, pending_offramped_stablecoin), 16);
        assert_eq!(offset_of!(Vault, vtoken_to_redeem), 24);
        assert_eq!(offset_of!(Vault, min_investment), 32);
        assert_eq!(offset_of!(Vault, last_inbound_at), 40);
        assert_eq!(offset_of!(Vault, last_inbound_volume_stablecoin), 48);
        assert_eq!(offset_of!(Vault, last_outbound_at), 56);
        assert_eq!(offset_of!(Vault, last_outbound_volume_stablecoin), 64);
        assert_eq!(offset_of!(Vault, outstanding_inbound_volume_stablecoin), 72);
        assert_eq!(offset_of!(Vault, outstanding_inbound_tx_count), 80);
        assert_eq!(
            offset_of!(Vault, outstanding_outbound_volume_stablecoin),
            88
        );
        assert_eq!(offset_of!(Vault, outstanding_outbound_tx_count), 96);

        // 2-byte band
        assert_eq!(offset_of!(Vault, entry_fee_bps), 232);
        assert_eq!(offset_of!(Vault, exit_fee_bps), 234);
        assert_eq!(offset_of!(Vault, price_tolerance_bps), 236);

        // 1-byte band: flags
        assert_eq!(offset_of!(Vault, bump), 252);
        assert_eq!(offset_of!(Vault, deposits_paused), 253);
        assert_eq!(offset_of!(Vault, redemptions_paused), 254);
        assert_eq!(offset_of!(Vault, emergency_stop), 255);

        // 1-byte band: pubkeys (offset by `_reserved_flags` at 256..272)
        assert_eq!(offset_of!(Vault, authority), 272);
        assert_eq!(offset_of!(Vault, compliance_authority), 304);
        assert_eq!(offset_of!(Vault, stablecoin_mint), 336);
        assert_eq!(offset_of!(Vault, vtoken_mint), 368);
        assert_eq!(offset_of!(Vault, stablecoin_vault), 400);
        assert_eq!(offset_of!(Vault, vtoken_vault), 432);
        assert_eq!(offset_of!(Vault, fee_recipient), 464);
        assert_eq!(offset_of!(Vault, offramp_destination), 496);
        assert_eq!(offset_of!(Vault, vtoken_oracle_wrapper_config), 528);
        assert_eq!(offset_of!(Vault, vtoken_price_feed), 560);
        assert_eq!(offset_of!(Vault, stablecoin_oracle_wrapper_config), 592);
        assert_eq!(offset_of!(Vault, stablecoin_price_feed), 624);

        // Reserved-block start offsets are pinned so any expansion of a prior band
        // without compensating reservation shrink is caught here.
        assert_eq!(offset_of!(Vault, _reserved_pubkeys), 656);
        assert_eq!(offset_of!(Vault, _reserved), 880);
    }
}
