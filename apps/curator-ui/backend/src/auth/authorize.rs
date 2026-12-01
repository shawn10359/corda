//! What each route requires, and the middleware that enforces it.
//!
//! Authorization is decided here rather than in the SPA because this is where
//! transactions are built and signed: a check anywhere else is advisory, since
//! the routes can be called directly.
//!
//! The default is to refuse. A path that is not recognised needs a session and a
//! capability, and a transaction route with no entry in [`ROUTE_INSTRUCTIONS`] is
//! refused outright — so a route added without a mapping fails closed rather than
//! becoming an unguarded way to sign.

use axum::{
    extract::{Request, State},
    middleware::Next,
    response::{IntoResponse, Response},
};

use tower_sessions::Session;

use crate::{
    auth::{capability::Capability, session},
    error,
    instructions::VaultInstruction,
    state::AppState,
};

/// Transaction route slug -> the instruction it drives.
///
/// The slug is the URL segment, which is not always the instruction's name:
/// `price-*` sets snapshot totals, `match-deposit-redemption` offsets a deposit
/// against a redemption, and `settle-*-snapshot` settles *from* a snapshot. Taken
/// from the `prepare_*` handlers in `routes/api.rs` rather than inferred from the name.
///
/// Every proxied instruction has a slug except the two `Custodiable::LocalOnly` ones,
/// which the KYC webhook drives with the backend's own key — there is no route to build
/// one of those for a caller to sign.
const ROUTE_INSTRUCTIONS: &[(&str, VaultInstruction)] = &[
    ("pause", VaultInstruction::Pause),
    ("resume", VaultInstruction::Resume),
    ("update-vault-config", VaultInstruction::UpdateVaultConfig),
    (
        "freeze-vtoken-account",
        VaultInstruction::FreezeVtokenAccount,
    ),
    ("thaw-vtoken-account", VaultInstruction::ThawVtokenAccount),
    (
        "create-deposit-snapshot",
        VaultInstruction::CreateDepositSnapshot,
    ),
    (
        "add-to-deposit-snapshot",
        VaultInstruction::AddToDepositSnapshot,
    ),
    (
        "seal-deposit-snapshot",
        VaultInstruction::SealDepositSnapshot,
    ),
    (
        "price-deposit-snapshot",
        VaultInstruction::SetDepositSnapshotTotals,
    ),
    (
        "finalize-deposit-snapshot",
        VaultInstruction::FinalizeDepositSnapshot,
    ),
    (
        "discard-deposit-snapshot",
        VaultInstruction::DiscardDepositSnapshot,
    ),
    (
        "settle-deposit-snapshot",
        VaultInstruction::SettleFromDepositSnapshot,
    ),
    (
        "create-redemption-snapshot",
        VaultInstruction::CreateRedemptionSnapshot,
    ),
    (
        "add-to-redemption-snapshot",
        VaultInstruction::AddToRedemptionSnapshot,
    ),
    ("seal-redemption-snapshot", VaultInstruction::SealSnapshot),
    (
        "price-redemption-snapshot",
        VaultInstruction::SetRedemptionSnapshotTotals,
    ),
    (
        "finalize-redemption-snapshot",
        VaultInstruction::FinalizeRedemptionSnapshot,
    ),
    (
        "discard-redemption-snapshot",
        VaultInstruction::DiscardRedemptionSnapshot,
    ),
    (
        "settle-redemption-snapshot",
        VaultInstruction::SettleFromSnapshot,
    ),
    ("reject-investment", VaultInstruction::RejectInvestment),
    ("settle-investment", VaultInstruction::SettleInvestment),
    ("settle-redemption", VaultInstruction::SettleRedemption),
    (
        "cancel-redemption-proposal",
        VaultInstruction::CancelRedemptionProposal,
    ),
    (
        "match-deposit-redemption",
        VaultInstruction::OffsetDepositRedemption,
    ),
    (
        "transfer-to-tokenizer",
        VaultInstruction::TransferToTokenizer,
    ),
    (
        "transfer-to-tokenizer-batch",
        VaultInstruction::TransferToTokenizer,
    ),
    (
        "engage-emergency-stop",
        VaultInstruction::EngageEmergencyStop,
    ),
    ("lift-emergency-stop", VaultInstruction::LiftEmergencyStop),
];

const TRANSACTION_PREFIX: &str = "/api/curator/transactions/proxy/";

/// What a request must satisfy to be served.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Requirement {
    /// No session needed. Either not part of the curator surface, or
    /// authenticated by another means entirely — webhooks carry a signature from
    /// Sumsub or Privy and have no browser session to present.
    Public,
    /// A session holding any capability at all.
    Read,
    /// A session holding any capability beyond `vault.read`.
    AnyWrite,
    /// The capability gating this instruction.
    Instruction(VaultInstruction),
    /// A transaction route with no mapping. Refused: signing must never be
    /// reachable through a path nobody has classified.
    UnmappedTransaction,
}

/// What `path` requires.
/// The vault instruction a transaction route drives, if it is one.
///
/// Shares [`ROUTE_INSTRUCTIONS`] with [`requirement_for`], which a test already
/// checks covers every instruction a route may drive — so this cannot answer `None`
/// for a route that has an instruction, and cannot drift as routes are added.
pub fn instruction_for_path(path: &str) -> Option<VaultInstruction> {
    let rest = path.strip_prefix(TRANSACTION_PREFIX)?;
    let slug = rest.split('/').next().unwrap_or_default();
    ROUTE_INSTRUCTIONS
        .iter()
        .find(|(known, _)| *known == slug)
        .map(|(_, instruction)| *instruction)
}

pub fn requirement_for(path: &str) -> Requirement {
    if path == "/" || path == "/healthz" || path == "/api/curator/config" {
        return Requirement::Public;
    }
    // Sign-in itself cannot require a session, webhooks prove themselves with an
    // HMAC rather than a cookie, and the public runtime config contains only
    // client-safe values the static UI needs before it can render sign-in.
    if path.starts_with("/api/auth/") || path.starts_with("/api/webhooks/") {
        return Requirement::Public;
    }

    // Records a pre-submit simulation for any operation type, so it maps to no one
    // instruction — but it writes, and a read-only role has no business calling it.
    if path == "/api/curator/actions" {
        return Requirement::AnyWrite;
    }

    if let Some(rest) = path.strip_prefix(TRANSACTION_PREFIX) {
        // ".../<slug>/prepare".
        let slug = rest.split('/').next().unwrap_or_default();
        return match ROUTE_INSTRUCTIONS.iter().find(|(known, _)| *known == slug) {
            Some((_, instruction)) => Requirement::Instruction(*instruction),
            None => Requirement::UnmappedTransaction,
        };
    }

    Requirement::Read
}

/// Reject anything the session does not cover.
///
/// With SSO unconfigured this passes everything through, which is what keeps
/// local development and the existing route tests working — `AppState::new` warns
/// loudly at startup in that case.
pub async fn authorize(State(state): State<AppState>, request: Request, next: Next) -> Response {
    if state.oidc.is_none() {
        return next.run(request).await;
    }

    let path = request.uri().path().to_string();
    let requirement = requirement_for(&path);
    if requirement == Requirement::Public {
        return next.run(request).await;
    }

    // Inserted by SessionManagerLayer, which wraps this one — see `router_with_state`.
    let operator = match request.extensions().get::<Session>() {
        Some(session) => session::operator(session).await,
        None => None,
    };
    let Some(operator) = operator else {
        return error::unauthorized("not signed in")
            .detail("no valid session; sign in at /api/auth/login")
            .into_response();
    };

    let Some(entra) = state.settings.entra.as_ref() else {
        // Unreachable while oidc is Some, since both come from the same config.
        return error::service_unavailable("sso misconfigured")
            .cause("no role map configured")
            .into_response();
    };

    let allowed = match requirement {
        Requirement::Public => true,
        Requirement::Read => entra.roles.can_read(&operator.roles),
        Requirement::AnyWrite => entra.roles.can_write(&operator.roles),
        Requirement::Instruction(instruction) => entra.roles.allows(&operator.roles, instruction),
        Requirement::UnmappedTransaction => false,
    };

    if !allowed {
        let needed = match requirement {
            Requirement::Instruction(instruction) => {
                Capability::for_instruction(instruction).as_str()
            }
            Requirement::AnyWrite => "any capability beyond vault.read",
            Requirement::UnmappedTransaction => "unmapped",
            _ => "vault.read",
        };
        tracing::warn!(
            subject = %operator.subject,
            roles = ?operator.roles,
            %path,
            needed,
            "refused: session does not carry the required capability"
        );
        return error::forbidden("not permitted")
            .detail(format!("this action requires the `{needed}` capability"))
            .into_response();
    }

    next.run(request).await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::instructions::Custodiable;
    use std::collections::BTreeSet;

    /// Every instruction a caller can have a transaction built for is reachable by at
    /// least one route, every route names a known instruction, and route slugs are
    /// unique. Aliases are intentional: the batched off-ramp has its own endpoint while
    /// sharing the same settlement capability as the single-proposal endpoint.
    ///
    /// The `Custodiable::LocalOnly` instructions are excluded, so adding a route for one
    /// fails here: they are granted to a key the backend holds, which leaves nobody for a
    /// prepared transaction to go to.
    #[test]
    fn routes_cover_instructions_and_have_unique_slugs() {
        let mapped: BTreeSet<_> = ROUTE_INSTRUCTIONS
            .iter()
            .map(|(_, instruction)| *instruction)
            .collect();
        let all: BTreeSet<_> = VaultInstruction::ALL
            .iter()
            .copied()
            .filter(|instruction| instruction.custodiable() != Custodiable::LocalOnly)
            .collect();

        assert_eq!(
            mapped, all,
            "every custodiable instruction needs a route slug"
        );
        let slugs: BTreeSet<_> = ROUTE_INSTRUCTIONS.iter().map(|(slug, _)| *slug).collect();
        assert_eq!(slugs.len(), ROUTE_INSTRUCTIONS.len(), "duplicate slug");
    }

    #[test]
    fn public_bootstrap_routes_need_no_session() {
        for path in [
            "/",
            "/healthz",
            "/api/curator/config",
            "/api/auth/login",
            "/api/auth/callback",
            "/api/auth/me",
            "/api/webhooks/sumsub",
            "/api/webhooks/privy",
        ] {
            assert_eq!(requirement_for(path), Requirement::Public, "{path}");
        }
    }

    #[test]
    fn curator_reads_need_a_session() {
        for path in [
            "/api/curator/state",
            "/api/curator/proposals",
            "/api/curator/vtoken/prices",
            "/api/curator/vtoken/nav",
        ] {
            assert_eq!(requirement_for(path), Requirement::Read, "{path}");
        }
    }

    #[test]
    fn transaction_routes_resolve_to_their_instruction() {
        for (slug, instruction) in ROUTE_INSTRUCTIONS {
            for verb in ["prepare", "send"] {
                let path = format!("{TRANSACTION_PREFIX}{slug}/{verb}");
                assert_eq!(
                    requirement_for(&path),
                    Requirement::Instruction(*instruction),
                    "{path}"
                );
            }
        }
    }

    /// The slugs that do not read like their instruction — the ones most likely
    /// to be mismapped by inference rather than by reading the handler.
    #[test]
    fn slugs_that_differ_from_their_instruction_are_right() {
        let cases = [
            (
                "price-deposit-snapshot",
                VaultInstruction::SetDepositSnapshotTotals,
            ),
            (
                "price-redemption-snapshot",
                VaultInstruction::SetRedemptionSnapshotTotals,
            ),
            ("seal-redemption-snapshot", VaultInstruction::SealSnapshot),
            (
                "settle-deposit-snapshot",
                VaultInstruction::SettleFromDepositSnapshot,
            ),
            (
                "settle-redemption-snapshot",
                VaultInstruction::SettleFromSnapshot,
            ),
            (
                "match-deposit-redemption",
                VaultInstruction::OffsetDepositRedemption,
            ),
        ];
        for (slug, instruction) in cases {
            assert_eq!(
                requirement_for(&format!("{TRANSACTION_PREFIX}{slug}/prepare")),
                Requirement::Instruction(instruction),
                "{slug}"
            );
        }
    }

    #[test]
    fn recording_a_simulation_needs_more_than_read() {
        assert_eq!(
            requirement_for("/api/curator/actions"),
            Requirement::AnyWrite
        );
    }

    #[test]
    fn an_unmapped_transaction_route_is_refused() {
        assert_eq!(
            requirement_for("/api/curator/transactions/proxy/some-new-instruction/prepare"),
            Requirement::UnmappedTransaction
        );
        assert_eq!(
            requirement_for("/api/curator/transactions/proxy//prepare"),
            Requirement::UnmappedTransaction
        );
    }

    /// A path nobody has classified still needs a session and a capability.
    #[test]
    fn unknown_paths_default_to_needing_a_session() {
        assert_eq!(
            requirement_for("/api/curator/anything-new"),
            Requirement::Read
        );
        assert_eq!(requirement_for("/some/other/thing"), Requirement::Read);
    }

    /// A path that merely starts with an allowed prefix must not slip through.
    #[test]
    fn prefix_lookalikes_are_not_public() {
        assert_eq!(requirement_for("/api/authorise-me"), Requirement::Read);
        assert_eq!(requirement_for("/api/webhooksomething"), Requirement::Read);
        assert_eq!(requirement_for("/healthz-not-really"), Requirement::Read);
    }
}
