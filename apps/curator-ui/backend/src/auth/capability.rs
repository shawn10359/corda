//! What a signed-in operator may do, as capabilities over the proxied vault
//! instructions.
//!
//! Three layers, deliberately split by how often each changes:
//!
//! - **Role** — an Entra app role (`Admin`, `Curator`, …). Named by the identity
//!   provider and expected to churn as the user population settles, so roles are
//!   never hardcoded here: they arrive from `entra.roles` in the config file.
//! - **Capability** — a named bundle of instructions ([`Capability`]). Code, not
//!   config: the instruction each one covers is a security decision, not a
//!   deployment knob.
//! - **Instruction** — a [`VaultInstruction`], i.e. one on-chain RBAC permission.
//!
//! Renaming or adding a role is therefore a config edit; changing what a
//! capability covers is a code change and a review.
//!
//! A user holding several roles gets the **union** of their capabilities. There is
//! no precedence order between roles, so no rule is needed for which of two roles
//! "wins" — holding more roles can only ever grant more.

use std::collections::{BTreeMap, BTreeSet};

use serde::Deserialize;

use crate::instructions::VaultInstruction;

/// A bundle of vault instructions granted together.
///
/// The serde form is the name used in `entra.roles` in the config file.
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Hash, Deserialize)]
pub enum Capability {
    /// Read the curator surfaces. Grants no instruction — a role with only this
    /// can look at every screen and sign nothing.
    #[serde(rename = "vault.read")]
    VaultRead,
    #[serde(rename = "vault.config")]
    VaultConfig,
    #[serde(rename = "vault.lifecycle")]
    VaultLifecycle,
    #[serde(rename = "settlement")]
    Settlement,
    #[serde(rename = "whitelist")]
    Whitelist,
    #[serde(rename = "emergency")]
    Emergency,
}

impl Capability {
    pub const ALL: &'static [Self] = &[
        Self::VaultRead,
        Self::VaultConfig,
        Self::VaultLifecycle,
        Self::Settlement,
        Self::Whitelist,
        Self::Emergency,
    ];

    /// The name used in the config file and served to the frontend — the same
    /// string as the serde representation, by construction.
    pub fn as_str(self) -> &'static str {
        match self {
            Self::VaultRead => "vault.read",
            Self::VaultConfig => "vault.config",
            Self::VaultLifecycle => "vault.lifecycle",
            Self::Settlement => "settlement",
            Self::Whitelist => "whitelist",
            Self::Emergency => "emergency",
        }
    }

    /// The capability gating `instruction`.
    ///
    /// Exhaustive on purpose: adding a row to `vault_instructions!` will not
    /// compile until the new instruction is placed in a capability here, so an
    /// instruction cannot reach the signing path ungated.
    pub fn for_instruction(instruction: VaultInstruction) -> Self {
        use VaultInstruction as I;
        match instruction {
            I::UpdateVaultConfig => Self::VaultConfig,

            I::Pause | I::Resume => Self::VaultLifecycle,

            I::CreateDepositSnapshot
            | I::AddToDepositSnapshot
            | I::SealDepositSnapshot
            | I::SetDepositSnapshotTotals
            | I::RejectInvestment
            | I::OffsetDepositRedemption
            | I::SettleInvestment
            | I::SettleFromDepositSnapshot
            | I::FinalizeDepositSnapshot
            | I::DiscardDepositSnapshot
            | I::CreateRedemptionSnapshot
            | I::AddToRedemptionSnapshot
            | I::SealSnapshot
            | I::SetRedemptionSnapshotTotals
            | I::SettleRedemption
            | I::CancelRedemptionProposal
            | I::SettleFromSnapshot
            | I::FinalizeRedemptionSnapshot
            | I::DiscardRedemptionSnapshot
            | I::TransferToTokenizer => Self::Settlement,

            I::AddToVtokenWhitelist
            | I::RemoveFromVtokenWhitelist
            | I::FreezeVtokenAccount
            | I::ThawVtokenAccount => Self::Whitelist,

            I::EngageEmergencyStop | I::LiftEmergencyStop => Self::Emergency,
        }
    }
}

/// Role name -> the capabilities it grants, as configured in `entra.roles`.
///
/// Role names are matched case-insensitively: Entra's app role values are free
/// text set in a different system, and a casing difference between the portal and
/// the config file would otherwise fail closed with no obvious cause.
#[derive(Debug, Clone, Default)]
pub struct RoleCapabilities(BTreeMap<String, BTreeSet<Capability>>);

impl RoleCapabilities {
    pub fn new(roles: BTreeMap<String, BTreeSet<Capability>>) -> Self {
        Self(
            roles
                .into_iter()
                .map(|(role, capabilities)| (role.to_lowercase(), capabilities))
                .collect(),
        )
    }

    /// The union of the capabilities of every recognised role in `roles`.
    /// Unrecognised role names contribute nothing rather than erroring: Entra can
    /// carry roles for other applications, and one of those must not deny access.
    pub fn capabilities_for(&self, roles: &[String]) -> BTreeSet<Capability> {
        roles
            .iter()
            .filter_map(|role| self.0.get(&role.to_lowercase()))
            .flatten()
            .copied()
            .collect()
    }

    /// Whether `roles` may trigger `instruction`.
    pub fn allows(&self, roles: &[String], instruction: VaultInstruction) -> bool {
        self.capabilities_for(roles)
            .contains(&Capability::for_instruction(instruction))
    }

    /// Whether `roles` may see the curator surfaces at all. Any capability implies
    /// read: a role that can settle but was not also given `vault.read` would
    /// otherwise be able to sign transactions it cannot look at.
    pub fn can_read(&self, roles: &[String]) -> bool {
        !self.capabilities_for(roles).is_empty()
    }

    /// Whether `roles` carry any capability beyond reading. For the routes that
    /// are not one instruction — recording a pre-submit simulation covers every
    /// operation type, so no single capability fits — but which a read-only role
    /// still has no business calling.
    pub fn can_write(&self, roles: &[String]) -> bool {
        self.capabilities_for(roles)
            .iter()
            .any(|capability| *capability != Capability::VaultRead)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn caps(items: &[Capability]) -> BTreeSet<Capability> {
        items.iter().copied().collect()
    }

    fn fixture() -> RoleCapabilities {
        RoleCapabilities::new(BTreeMap::from([
            ("Viewer".to_string(), caps(&[Capability::VaultRead])),
            (
                "Curator".to_string(),
                caps(&[
                    Capability::VaultRead,
                    Capability::VaultConfig,
                    Capability::Settlement,
                ]),
            ),
            (
                "Authority".to_string(),
                caps(&[Capability::VaultRead, Capability::Whitelist]),
            ),
            (
                "Support".to_string(),
                caps(&[
                    Capability::VaultRead,
                    Capability::VaultLifecycle,
                    Capability::Emergency,
                ]),
            ),
        ]))
    }

    fn roles(names: &[&str]) -> Vec<String> {
        names.iter().map(|name| name.to_string()).collect()
    }

    #[test]
    fn every_instruction_maps_to_a_capability() {
        // Not an assertion so much as a guard: this iterates VaultInstruction::ALL,
        // so a new instruction with no arm fails to compile in for_instruction.
        for instruction in VaultInstruction::ALL {
            let capability = Capability::for_instruction(*instruction);
            assert!(Capability::ALL.contains(&capability));
        }
    }

    #[test]
    fn read_only_role_grants_no_instruction() {
        let rbac = fixture();
        let viewer = roles(&["Viewer"]);
        assert!(rbac.can_read(&viewer));
        for instruction in VaultInstruction::ALL {
            assert!(
                !rbac.allows(&viewer, *instruction),
                "viewer must not be allowed {:?}",
                instruction
            );
        }
    }

    #[test]
    fn capabilities_union_across_roles() {
        let rbac = fixture();
        let both = roles(&["Authority", "Support"]);

        assert!(rbac.allows(&both, VaultInstruction::AddToVtokenWhitelist));
        assert!(rbac.allows(&both, VaultInstruction::EngageEmergencyStop));
        // Neither role carries settlement, so the union must not invent it.
        assert!(!rbac.allows(&both, VaultInstruction::SettleInvestment));
    }

    #[test]
    fn roles_match_case_insensitively() {
        let rbac = fixture();
        assert!(rbac.allows(&roles(&["curator"]), VaultInstruction::UpdateVaultConfig));
        assert!(rbac.allows(&roles(&["CURATOR"]), VaultInstruction::UpdateVaultConfig));
    }

    #[test]
    fn unknown_roles_are_ignored_not_denied() {
        let rbac = fixture();
        let mixed = roles(&["SomeOtherAppRole", "Viewer"]);
        assert!(rbac.can_read(&mixed));

        // ...and a user with only unknown roles gets nothing at all.
        assert!(!rbac.can_read(&roles(&["SomeOtherAppRole"])));
    }

    #[test]
    fn no_roles_denies_everything() {
        let rbac = fixture();
        assert!(!rbac.can_read(&[]));
        for instruction in VaultInstruction::ALL {
            assert!(!rbac.allows(&[], *instruction));
        }
    }

    #[test]
    fn can_write_excludes_a_read_only_role() {
        let rbac = fixture();
        assert!(!rbac.can_write(&roles(&["Viewer"])));
        assert!(!rbac.can_write(&[]));
        assert!(rbac.can_write(&roles(&["Authority"])));
        assert!(rbac.can_write(&roles(&["Curator"])));
        // Read plus an unrecognised role is still read-only.
        assert!(!rbac.can_write(&roles(&["Viewer", "SomeOtherAppRole"])));
    }

    #[test]
    fn capability_names_round_trip_through_serde() {
        for capability in Capability::ALL {
            let json = format!("\"{}\"", capability.as_str());
            let parsed: Capability = serde_json::from_str(&json).unwrap();
            assert_eq!(parsed, *capability);
        }
    }
}
