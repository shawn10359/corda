//! Entra ID (Azure AD) OIDC settings for the curator sign-in.

use std::collections::{BTreeMap, BTreeSet};
use std::time::Duration;

use bff_core::Secret;
use serde::Deserialize;
use serde_with::{serde_as, DurationSeconds};

use super::{require_both, require_non_empty, trim_trailing_slash};
use crate::auth::capability::{Capability, RoleCapabilities};

/// Roles are captured at sign-in and never re-checked against Entra, so this is also
/// how long a revoked operator keeps their access: short enough to bound that, long
/// enough not to interrupt an operation.
fn default_session_ttl() -> Duration {
    Duration::from_secs(60 * 60)
}

fn default_authority_base_url() -> String {
    "https://login.microsoftonline.com".to_string()
}

fn default_post_logout_redirect_uri() -> String {
    "/".to_string()
}

/// The backend is a confidential client: `client_secret` never leaves it, and the
/// browser only ever holds the session cookie. Everything else is public — the tenant
/// and client ids appear in the authorize URL — so only the secret comes from the
/// environment (`CURATOR_ENTRA_CLIENT_SECRET`).
#[derive(Debug, Clone)]
pub struct EntraConfig {
    pub tenant_id: String,
    pub client_id: String,
    pub client_secret: Secret,
    /// Must byte-for-byte equal a redirect URI registered on the app, or the token
    /// exchange fails with AADSTS50011. It has to resolve to this backend, which on a
    /// deployed environment means a path under `/api` — the ingress routes `/api` here
    /// and everything else to the SPA's nginx.
    pub redirect_uri: String,
    /// Where Entra returns the browser after sign-out.
    pub post_logout_redirect_uri: String,
    /// How long a session cookie stays valid. Unrelated to the on-chain
    /// `expiry_window_seconds`, which bounds a signed transaction's lifetime.
    pub session_ttl: Duration,
    /// Entra login host. Configurable only so a test can point it at a stub; the
    /// default is correct for the public cloud.
    pub authority_base_url: String,
    /// App role -> the capabilities it grants. Role names are the app role values in
    /// the Entra registration, which arrive in the token's `roles` claim.
    pub roles: RoleCapabilities,
}

impl EntraConfig {
    /// `https://login.microsoftonline.com/<tenant>/v2.0` — the `iss` every token from
    /// this tenant carries. The only endpoint derived here: the authorize, token, JWKS
    /// and end-session URLs all come from the discovery document this points at, so a
    /// tenant that moves them is followed rather than guessed.
    pub fn issuer(&self) -> String {
        format!("{}/{}/v2.0", self.authority_base_url, self.tenant_id)
    }
}

#[serde_as]
#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct RawEntra {
    pub(super) tenant_id: String,
    pub(super) client_id: String,
    pub(super) redirect_uri: String,
    #[serde(default = "default_post_logout_redirect_uri")]
    post_logout_redirect_uri: String,
    #[serde_as(as = "DurationSeconds<u64>")]
    #[serde(default = "default_session_ttl")]
    session_ttl_seconds: Duration,
    #[serde(default = "default_authority_base_url")]
    authority_base_url: String,
    /// App role -> capability names. Typed on [`Capability`], so a capability typo is
    /// a startup error rather than a role that silently grants less than it reads as
    /// granting.
    pub(super) roles: BTreeMap<String, BTreeSet<Capability>>,
}

/// The public half from the file's `entra` block, the client secret from
/// `CURATOR_ENTRA_CLIENT_SECRET`. Both are required together — a block without a
/// secret cannot complete the code exchange, and a secret without a block has nothing
/// to configure.
///
/// `client_secret` is passed in rather than read here so tests can vary it without
/// mutating process env, which parallel tests share.
pub(super) fn parse_entra(
    entra: Option<&RawEntra>,
    client_secret: Option<String>,
) -> Result<Option<EntraConfig>, String> {
    let Some((entra, client_secret)) =
        require_both("entra", "CURATOR_ENTRA_CLIENT_SECRET", entra, client_secret)?
    else {
        return Ok(None);
    };

    require_non_empty("entra.tenant_id", &entra.tenant_id)?;
    require_non_empty("entra.client_id", &entra.client_id)?;
    require_non_empty("entra.redirect_uri", &entra.redirect_uri)?;

    // Caught here rather than at the token exchange, where Entra reports it only as
    // AADSTS50011 with no indication of which side is wrong.
    if !entra.redirect_uri.starts_with("https://") && !entra.redirect_uri.starts_with("http://") {
        return Err(format!(
            "entra.redirect_uri must be an absolute http(s) URL, got `{}`",
            entra.redirect_uri
        ));
    }

    if entra.roles.is_empty() {
        return Err(
            "entra.roles must name at least one app role; with none, every signed-in user \
             would be denied"
                .to_string(),
        );
    }
    // Roles resolve case-insensitively, so two spellings of one name would make which
    // set of capabilities applies depend on map ordering.
    let mut seen = BTreeSet::new();
    for role in entra.roles.keys() {
        if !seen.insert(role.to_lowercase()) {
            return Err(format!(
                "entra.roles names `{role}` more than once, ignoring case"
            ));
        }
    }

    Ok(Some(EntraConfig {
        tenant_id: entra.tenant_id.clone(),
        client_id: entra.client_id.clone(),
        client_secret: Secret::new(client_secret),
        redirect_uri: entra.redirect_uri.clone(),
        post_logout_redirect_uri: entra.post_logout_redirect_uri.clone(),
        session_ttl: entra.session_ttl_seconds,
        authority_base_url: trim_trailing_slash(&entra.authority_base_url),
        roles: RoleCapabilities::new(entra.roles.clone()),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::instructions::VaultInstruction;
    use rstest::rstest;

    fn raw_entra(roles: &str) -> RawEntra {
        serde_json::from_str(&format!(
            r#"{{
                "tenant_id": "0dec084a-1092-4c7c-940e-c4f7eff76b4f",
                "client_id": "0ce70565-503e-4cda-88dd-08c459f6adfc",
                "redirect_uri": "https://admin.uat.devnet.corda.xyz/api/auth/callback",
                "roles": {roles}
            }}"#
        ))
        .expect("valid raw entra")
    }

    fn secret() -> Option<String> {
        Some("test-entra-client-secret".to_string())
    }

    fn parsed(block: &RawEntra) -> EntraConfig {
        parse_entra(Some(block), secret())
            .expect("ok")
            .expect("configured")
    }

    #[test]
    fn absent_leaves_sso_disabled() {
        assert!(parse_entra(None, None).expect("ok").is_none());
    }

    #[test]
    fn requires_both_halves() {
        let block = raw_entra(r#"{"Viewer": ["vault.read"]}"#);
        let err = parse_entra(Some(&block), None).expect_err("error");
        assert!(err.contains("CURATOR_ENTRA_CLIENT_SECRET"), "{err}");

        let err = parse_entra(None, secret()).expect_err("error");
        assert!(err.contains("entra"), "{err}");
    }

    #[test]
    fn derives_the_issuer_from_the_tenant() {
        let entra = parsed(&raw_entra(r#"{"Viewer": ["vault.read"]}"#));
        let tenant = "0dec084a-1092-4c7c-940e-c4f7eff76b4f";
        assert_eq!(
            entra.issuer(),
            format!("https://login.microsoftonline.com/{tenant}/v2.0")
        );
        assert_eq!(entra.session_ttl, Duration::from_secs(60 * 60));
        assert_eq!(entra.post_logout_redirect_uri, "/");
    }

    #[test]
    fn maps_the_registered_app_roles_to_capabilities() {
        // The app roles registered in Entra for UAT.
        let entra = parsed(&raw_entra(
            r#"{
                "Admin":     ["vault.read", "vault.config", "vault.lifecycle", "settlement", "whitelist", "emergency"],
                "Curator":   ["vault.read", "vault.config", "settlement"],
                "Authority": ["vault.read", "whitelist"],
                "Support":   ["vault.read", "vault.lifecycle", "emergency"],
                "Viewer":    ["vault.read"]
            }"#,
        ));
        let roles = &entra.roles;

        let curator = vec!["Curator".to_string()];
        assert!(roles.allows(&curator, VaultInstruction::UpdateVaultConfig));
        assert!(roles.allows(&curator, VaultInstruction::SettleInvestment));
        // Whitelisting is the Authority's, and emergency stop the Support's.
        assert!(!roles.allows(&curator, VaultInstruction::AddToVtokenWhitelist));
        assert!(!roles.allows(&curator, VaultInstruction::EngageEmergencyStop));

        let viewer = vec!["Viewer".to_string()];
        assert!(roles.can_read(&viewer));
        assert!(!roles.allows(&viewer, VaultInstruction::UpdateVaultConfig));

        let admin = vec!["Admin".to_string()];
        for &instruction in VaultInstruction::ALL {
            assert!(
                roles.allows(&admin, instruction),
                "Admin must be allowed {instruction:?}"
            );
        }
    }

    #[rstest]
    #[case::empty_roles(raw_entra("{}"), "at least one app role")]
    #[case::case_insensitive_duplicate(
        raw_entra(r#"{"Curator": ["vault.read"], "curator": ["emergency"]}"#),
        "more than once"
    )]
    fn rejects_bad_roles(#[case] block: RawEntra, #[case] mentions: &str) {
        let err = parse_entra(Some(&block), secret()).expect_err("error");
        assert!(err.contains(mentions), "{err}");
    }

    #[rstest]
    #[case::relative_redirect_uri(
        |block: &mut RawEntra| block.redirect_uri = "/api/auth/callback".into(),
        "absolute http(s) URL"
    )]
    #[case::empty_tenant(|block: &mut RawEntra| block.tenant_id = String::new(), "entra.tenant_id")]
    #[case::empty_client(|block: &mut RawEntra| block.client_id = String::new(), "entra.client_id")]
    fn rejects_a_bad_field(#[case] edit: fn(&mut RawEntra), #[case] mentions: &str) {
        let mut block = raw_entra(r#"{"Viewer": ["vault.read"]}"#);
        edit(&mut block);
        let err = parse_entra(Some(&block), secret()).expect_err("rejected");
        assert!(err.contains(mentions), "{err}");
    }

    #[test]
    fn rejects_an_unknown_capability() {
        let err = serde_json::from_str::<RawEntra>(
            r#"{
                "tenant_id": "t",
                "client_id": "c",
                "redirect_uri": "https://example.test/api/auth/callback",
                "roles": {"Curator": ["vault.confg"]}
            }"#,
        )
        .expect_err("error");
        assert!(err.to_string().contains("vault.confg"), "{err}");
    }

    #[test]
    fn debug_redacts_the_client_secret() {
        let rendered = format!("{:?}", parsed(&raw_entra(r#"{"Viewer": ["vault.read"]}"#)));
        assert!(rendered.contains("<redacted>"), "{rendered}");
        assert!(!rendered.contains("test-entra-client-secret"), "{rendered}");
    }
}
