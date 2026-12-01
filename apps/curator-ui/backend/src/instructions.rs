//! The RBAC-proxied vault instructions the backend signs, and the config key
//! each one is addressed by.
//!
//! The macro table below is the single source of truth: it generates the enum, its
//! config key, and [`VaultInstruction::ALL`], which the startup grant check in
//! [`crate::config`] walks.
//!
//! Adding an instruction is one row. A row cannot be half-added — the enum and the
//! config key both come from it — so extending the backend to a new RBAC
//! instruction cannot silently leave it unconfigured.
//!
//! The config keys match `PROXIED_INSTRUCTIONS` in `scripts/lib/common.ts`, which
//! is what the grant scripts authorize on-chain.

use anchor_lang::Discriminator;
use program_clients::vault;

/// Whether the vault reads the oracle while executing an instruction.
///
/// Declared per row in [`vault_instructions!`] for the same reason as
/// [`Custodiable`]: the answer is a property of the on-chain handler, so it
/// belongs next to the instruction rather than in a list that can drift from it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PriceSensitive {
    /// The handler reads the cached price through a `get_price` CPI, so the feed
    /// must be fresh enough to pass the wrapper's staleness check when the
    /// transaction lands — not when it was prepared.
    Yes,
    /// The handler never reads the oracle. Either it does no pricing, or it
    /// prices from a sealed snapshot whose `vtoken_price` was fixed when the
    /// snapshot was priced.
    No,
}

/// Whether an instruction may be granted to a custody wallet or a multisig.
///
/// Declared per row in [`vault_instructions!`] so the restriction lives with the
/// instruction rather than in a list somewhere else that can fall out of step.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Custodiable {
    /// Signed by a custody wallet or a multisig.
    Yes,
    /// Must be signed by a key the backend holds, because something automated
    /// signs it with no operator in the loop to carry it to a custodian.
    LocalOnly,
}

macro_rules! vault_instructions {
    ($($variant:ident => $key:literal, $args:ty, $custodiable:expr, $price_sensitive:expr;)*) => {
        /// A vault instruction the rbac program proxies — i.e. one that carries an
        /// on-chain permission and so can be given an operator key of its own. This
        /// is that subset, not every vault instruction.
        #[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash)]
        pub enum VaultInstruction {
            $($variant,)*
        }

        impl VaultInstruction {
            /// Every instruction the backend signs, in declaration order.
            pub const ALL: &'static [Self] = &[$(Self::$variant,)*];

            /// The key naming this instruction.
            pub fn config_key(self) -> &'static str {
                match self {
                    $(Self::$variant => $key,)*
                }
            }

            /// First byte of the underlying vault instruction's Anchor
            /// discriminator — the index rbac keys its permissions table on.
            pub(crate) fn discriminator(self) -> u8 {
                match self {
                    $(Self::$variant => <$args>::DISCRIMINATOR[0],)*
                }
            }

            /// Whether this instruction may be granted to a custody wallet or a multisig;
            /// see [`crate::config::BackendSigningSettings::instruction_signer`].
            pub fn custodiable(self) -> Custodiable {
                match self {
                    $(Self::$variant => $custodiable,)*
                }
            }

            /// Whether the vault reads the oracle while executing this
            /// instruction, and so whether the price feed has to be refreshed
            /// before the signed transaction is submitted.
            pub fn price_sensitive(self) -> bool {
                match self {
                    $(Self::$variant => matches!($price_sensitive, PriceSensitive::Yes),)*
                }
            }
        }

        #[cfg(test)]
        const VARIANT_ROWS: &[(VaultInstruction, &str, &str)] =
            &[$((VaultInstruction::$variant, stringify!($variant), $key),)*];
    };
}

vault_instructions! {
    Pause => "pause", vault::client::args::Pause, Custodiable::Yes, PriceSensitive::No;
    Resume => "resume", vault::client::args::Resume, Custodiable::Yes, PriceSensitive::No;
    UpdateVaultConfig => "update_vault_config", vault::client::args::UpdateVaultConfig, Custodiable::Yes, PriceSensitive::No;
    AddToVtokenWhitelist => "add_to_vtoken_whitelist", vault::client::args::AddToVtokenWhitelist, Custodiable::LocalOnly, PriceSensitive::No;
    CreateDepositSnapshot => "create_deposit_snapshot", vault::client::args::CreateDepositSnapshot, Custodiable::Yes, PriceSensitive::No;
    AddToDepositSnapshot => "add_to_deposit_snapshot", vault::client::args::AddToDepositSnapshot, Custodiable::Yes, PriceSensitive::No;
    SealDepositSnapshot => "seal_deposit_snapshot", vault::client::args::SealDepositSnapshot, Custodiable::Yes, PriceSensitive::No;
    SetDepositSnapshotTotals => "set_deposit_snapshot_totals", vault::client::args::SetDepositSnapshotTotals, Custodiable::Yes, PriceSensitive::Yes;
    RejectInvestment => "reject_investment", vault::client::args::RejectInvestment, Custodiable::Yes, PriceSensitive::No;
    OffsetDepositRedemption => "offset_deposit_redemption", vault::client::args::OffsetDepositRedemption, Custodiable::Yes, PriceSensitive::Yes;
    SettleInvestment => "settle_investment", vault::client::args::SettleInvestment, Custodiable::Yes, PriceSensitive::Yes;
    SettleFromDepositSnapshot => "settle_from_deposit_snapshot", vault::client::args::SettleFromDepositSnapshot, Custodiable::Yes, PriceSensitive::No;
    FinalizeDepositSnapshot => "finalize_deposit_snapshot", vault::client::args::FinalizeDepositSnapshot, Custodiable::Yes, PriceSensitive::No;
    DiscardDepositSnapshot => "discard_deposit_snapshot", vault::client::args::DiscardDepositSnapshot, Custodiable::Yes, PriceSensitive::No;
    CreateRedemptionSnapshot => "create_redemption_snapshot", vault::client::args::CreateRedemptionSnapshot, Custodiable::Yes, PriceSensitive::No;
    AddToRedemptionSnapshot => "add_to_redemption_snapshot", vault::client::args::AddToRedemptionSnapshot, Custodiable::Yes, PriceSensitive::No;
    SealSnapshot => "seal_snapshot", vault::client::args::SealSnapshot, Custodiable::Yes, PriceSensitive::No;
    SetRedemptionSnapshotTotals => "set_redemption_snapshot_totals", vault::client::args::SetRedemptionSnapshotTotals, Custodiable::Yes, PriceSensitive::Yes;
    SettleRedemption => "settle_redemption", vault::client::args::SettleRedemption, Custodiable::Yes, PriceSensitive::Yes;
    CancelRedemptionProposal => "cancel_redemption_proposal", vault::client::args::CancelRedemptionProposal, Custodiable::Yes, PriceSensitive::No;
    SettleFromSnapshot => "settle_from_snapshot", vault::client::args::SettleFromSnapshot, Custodiable::Yes, PriceSensitive::No;
    FinalizeRedemptionSnapshot => "finalize_redemption_snapshot", vault::client::args::FinalizeRedemptionSnapshot, Custodiable::Yes, PriceSensitive::No;
    DiscardRedemptionSnapshot => "discard_redemption_snapshot", vault::client::args::DiscardRedemptionSnapshot, Custodiable::Yes, PriceSensitive::No;
    RemoveFromVtokenWhitelist => "remove_from_vtoken_whitelist", vault::client::args::RemoveFromVtokenWhitelist, Custodiable::LocalOnly, PriceSensitive::No;
    FreezeVtokenAccount => "freeze_vtoken_account", vault::client::args::FreezeVtokenAccount, Custodiable::Yes, PriceSensitive::No;
    ThawVtokenAccount => "thaw_vtoken_account", vault::client::args::ThawVtokenAccount, Custodiable::Yes, PriceSensitive::No;
    TransferToTokenizer => "transfer_to_tokenizer", vault::client::args::TransferToTokenizer, Custodiable::Yes, PriceSensitive::No;
    EngageEmergencyStop => "engage_emergency_stop", vault::client::args::EngageEmergencyStop, Custodiable::Yes, PriceSensitive::No;
    LiftEmergencyStop => "lift_emergency_stop", vault::client::args::LiftEmergencyStop, Custodiable::Yes, PriceSensitive::No;
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Pinned against the vault program, which is where the answer actually lives:
    /// an instruction is price-sensitive exactly when its handler reads the cached
    /// price through `get_vtoken_price_in_stablecoin` / `resolve_price`.
    ///
    ///   set_deposit_snapshot_totals     batch_deposit.rs:242
    ///   set_redemption_snapshot_totals  batch_redemption.rs:241
    ///   settle_investment               settle_investment.rs:118
    ///   settle_redemption               settle_redemption.rs:121
    ///   offset_deposit_redemption       offset_deposit_redemption.rs:184 -> :479
    ///
    /// Settling *from* a sealed snapshot is deliberately absent: it prices from
    /// `snapshot.vtoken_price`, fixed when the snapshot was priced, and never
    /// consults the oracle. Refreshing before those would cost a transaction and
    /// change nothing.
    #[test]
    fn price_sensitivity_matches_the_vault_program() {
        let expected = [
            VaultInstruction::SetDepositSnapshotTotals,
            VaultInstruction::SetRedemptionSnapshotTotals,
            VaultInstruction::SettleInvestment,
            VaultInstruction::SettleRedemption,
            VaultInstruction::OffsetDepositRedemption,
        ];
        for instruction in VaultInstruction::ALL {
            assert_eq!(
                instruction.price_sensitive(),
                expected.contains(instruction),
                "{} price sensitivity disagrees with the vault program",
                instruction.config_key(),
            );
        }
    }

    fn pascal_to_snake(name: &str) -> String {
        let mut out = String::new();
        for (index, ch) in name.char_indices() {
            if ch.is_ascii_uppercase() {
                if index != 0 {
                    out.push('_');
                }
                out.push(ch.to_ascii_lowercase());
            } else {
                out.push(ch);
            }
        }
        out
    }

    /// A declared key must be the snake_case form of its variant — that is the
    /// existing request-body representation and the name the grant scripts use,
    /// so a typo in the table would silently change the wire format.
    #[test]
    fn config_keys_are_snake_case_variant_names() {
        for (_, variant, key) in VARIANT_ROWS {
            assert_eq!(*key, pascal_to_snake(variant), "{variant}");
        }
    }

    #[test]
    fn config_keys_are_unique() {
        let mut keys: Vec<&str> = VaultInstruction::ALL
            .iter()
            .map(|instruction| instruction.config_key())
            .collect();
        let total = keys.len();
        keys.sort_unstable();
        keys.dedup();
        assert_eq!(keys.len(), total, "duplicate config key");
    }

    /// Catches a mis-pasted args type in the table (two rows pointing at the
    /// same vault instruction), which would sign or validate against the wrong
    /// permission slot.
    #[test]
    fn discriminators_are_unique() {
        let mut discriminators: Vec<u8> = VaultInstruction::ALL
            .iter()
            .map(|instruction| instruction.discriminator())
            .collect();
        let total = discriminators.len();
        discriminators.sort_unstable();
        discriminators.dedup();
        assert_eq!(discriminators.len(), total, "duplicate discriminator");
    }
}
