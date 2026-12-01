//! The OIDC authorization-code flow against Entra ID, via the `openidconnect` crate.
//!
//! The protocol is the library's, deliberately. Discovery, the authorize URL,
//! PKCE, the code exchange, and id-token validation — signature against the
//! tenant's JWKS, issuer, audience, expiry, and the nonce — are all its work, and
//! its typed API makes those steps hard to skip. What is ours is the bit no
//! library can know: which Entra claims we read, and what a role means (see
//! [`super::capability`]).
//!
//! The backend is a confidential client: it holds the client secret and exchanges
//! the code server-side, so no token reaches the browser. Only the id token is
//! used; no API scope is requested and the access token is not retained.

use std::{
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use openidconnect::{
    core::{
        CoreAuthDisplay, CoreAuthPrompt, CoreClaimName, CoreClaimType, CoreClientAuthMethod,
        CoreErrorResponseType, CoreGenderClaim, CoreGrantType, CoreJsonWebKey,
        CoreJweContentEncryptionAlgorithm, CoreJweKeyManagementAlgorithm, CoreJwsSigningAlgorithm,
        CoreResponseMode, CoreResponseType, CoreRevocableToken, CoreRevocationErrorResponse,
        CoreSubjectIdentifierType, CoreTokenIntrospectionResponse, CoreTokenType,
    },
    reqwest, AdditionalClaims, AdditionalProviderMetadata, AuthenticationFlow, AuthorizationCode,
    Client, ClientId, ClientSecret, CsrfToken, EmptyExtraTokenFields, EndpointMaybeSet,
    EndpointNotSet, EndpointSet, IdTokenFields, IssuerUrl, Nonce, PkceCodeChallenge,
    PkceCodeVerifier, ProviderMetadata, RedirectUrl, Scope, StandardErrorResponse,
    StandardTokenResponse,
};
use serde::{Deserialize, Serialize};

use crate::config::EntraConfig;

/// How long a discovered metadata document (and the JWKS inside it) is trusted.
/// A verification failure refetches regardless, so this only bounds how long a
/// withdrawn key stays usable.
const METADATA_TTL: Duration = Duration::from_secs(60 * 60);

/// `openid` for the id token, `profile` for a display name, `email` for the
/// address shown in the UI. No API scope: nothing downstream is called on the
/// operator's behalf.
const SCOPES: [&str; 2] = ["profile", "email"];

/// The Entra-specific claims on top of the standard set.
///
/// Deserialized by the library as part of the *verified* claim set, so these are
/// never read from an unverified token.
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct EntraClaims {
    /// App roles assigned to the user for this application. Empty when the
    /// registration grants roles via raw group membership instead — see
    /// [`VerifiedIdentity::claim_shape`].
    #[serde(default)]
    pub roles: Vec<String>,
    /// Group object ids, present only if the registration emits them. Carried
    /// solely so a misconfiguration is diagnosable.
    #[serde(default)]
    pub groups: Vec<String>,
    /// Immutable object id for the user in the tenant. Preferred over `sub`,
    /// which is pairwise per application.
    #[serde(default)]
    pub oid: Option<String>,
}

impl AdditionalClaims for EntraClaims {}

/// `end_session_endpoint` is not part of the OIDC core metadata the crate models,
/// but Entra publishes it — so sign-out is discovered like everything else rather
/// than assembled from the issuer by hand.
#[derive(Debug, Clone, Deserialize, Serialize)]
struct EntraProviderMetadata {
    #[serde(default)]
    end_session_endpoint: Option<String>,
}

impl AdditionalProviderMetadata for EntraProviderMetadata {}

type EntraMetadata = ProviderMetadata<
    EntraProviderMetadata,
    CoreAuthDisplay,
    CoreClientAuthMethod,
    CoreClaimName,
    CoreClaimType,
    CoreGrantType,
    CoreJweContentEncryptionAlgorithm,
    CoreJweKeyManagementAlgorithm,
    CoreJsonWebKey,
    CoreResponseMode,
    CoreResponseType,
    CoreSubjectIdentifierType,
>;

// The additional-claims type propagates from the id token up to the client, so
// each of these mirrors its `Core*` counterpart with EntraClaims in place of
// EmptyAdditionalClaims. Boilerplate the library requires to type custom claims.
type EntraIdTokenFields = IdTokenFields<
    EntraClaims,
    EmptyExtraTokenFields,
    CoreGenderClaim,
    CoreJweContentEncryptionAlgorithm,
    CoreJwsSigningAlgorithm,
>;

type EntraTokenResponse = StandardTokenResponse<EntraIdTokenFields, CoreTokenType>;

type EntraClient<
    HasAuthUrl = EndpointSet,
    HasDeviceAuthUrl = EndpointNotSet,
    HasIntrospectionUrl = EndpointNotSet,
    HasRevocationUrl = EndpointNotSet,
    HasTokenUrl = EndpointMaybeSet,
    HasUserInfoUrl = EndpointMaybeSet,
> = Client<
    EntraClaims,
    CoreAuthDisplay,
    CoreGenderClaim,
    CoreJweContentEncryptionAlgorithm,
    CoreJsonWebKey,
    CoreAuthPrompt,
    StandardErrorResponse<CoreErrorResponseType>,
    EntraTokenResponse,
    CoreTokenIntrospectionResponse,
    CoreRevocableToken,
    CoreRevocationErrorResponse,
    HasAuthUrl,
    HasDeviceAuthUrl,
    HasIntrospectionUrl,
    HasRevocationUrl,
    HasTokenUrl,
    HasUserInfoUrl,
>;

/// A sign-in that has been started. Everything here has to survive until the
/// callback, and is held as plain strings so a shared session store could
/// serialize it.
pub struct StartedLogin {
    pub url: String,
    /// CSRF token, library-generated. Comes back as the `state` parameter.
    pub state: String,
    pub nonce: String,
    pub pkce_verifier: String,
}

/// Who signed in, taken from a verified id token.
#[derive(Debug, Clone)]
pub struct VerifiedIdentity {
    pub subject: String,
    pub display_name: Option<String>,
    pub username: Option<String>,
    pub roles: Vec<String>,
    groups: Vec<String>,
}

impl VerifiedIdentity {
    /// Which authorization claim the token carried, for logging on sign-in. If the
    /// registration is switched from app roles to raw group membership the `roles`
    /// claim goes empty and every operator is denied, which is otherwise
    /// indistinguishable from "assigned no role".
    pub fn claim_shape(&self) -> &'static str {
        match (self.roles.is_empty(), self.groups.is_empty()) {
            (false, _) => "roles",
            (true, false) => "groups-only",
            (true, true) => "none",
        }
    }
}

#[derive(Clone)]
pub struct OidcClient {
    config: Arc<EntraConfig>,
    http: reqwest::Client,
    /// Discovered metadata, including the JWKS the library verifies against.
    metadata: Arc<Mutex<Option<(EntraMetadata, Instant)>>>,
}

impl OidcClient {
    pub fn new(config: Arc<EntraConfig>, http: reqwest::Client) -> Self {
        Self {
            config,
            http,
            metadata: Arc::new(Mutex::new(None)),
        }
    }

    pub fn config(&self) -> &EntraConfig {
        &self.config
    }

    /// Start a sign-in: where to send the browser, and what the callback must
    /// present back.
    pub async fn start_login(&self) -> Result<StartedLogin, String> {
        let client = self.client(false).await?;
        let (pkce_challenge, pkce_verifier) = PkceCodeChallenge::new_random_sha256();
        let mut request = client.authorize_url(
            AuthenticationFlow::<CoreResponseType>::AuthorizationCode,
            CsrfToken::new_random,
            Nonce::new_random,
        );
        for scope in SCOPES {
            request = request.add_scope(Scope::new(scope.to_string()));
        }
        let (url, state, nonce) = request.set_pkce_challenge(pkce_challenge).url();

        Ok(StartedLogin {
            url: url.to_string(),
            state: state.secret().clone(),
            nonce: nonce.secret().clone(),
            pkce_verifier: pkce_verifier.into_secret(),
        })
    }

    /// Exchange the code and verify the id token it returns.
    ///
    /// `nonce` and `pkce_verifier` are the ones minted when the sign-in started.
    /// The nonce ties the token to this flow — without it a token issued for
    /// another sign-in of this same app would be accepted — and the library checks
    /// it as part of verification rather than leaving it to the caller.
    pub async fn complete_login(
        &self,
        code: &str,
        nonce: &str,
        pkce_verifier: &str,
    ) -> Result<VerifiedIdentity, String> {
        match self.exchange(code, nonce, pkce_verifier, false).await {
            Ok(identity) => Ok(identity),
            // Entra rotates its signing keys. A cached key set is the one failure
            // worth a second attempt, and rediscovery is what refreshes it.
            Err(first) => match self.exchange(code, nonce, pkce_verifier, true).await {
                Ok(identity) => Ok(identity),
                Err(_) => Err(first),
            },
        }
    }

    async fn exchange(
        &self,
        code: &str,
        nonce: &str,
        pkce_verifier: &str,
        rediscover: bool,
    ) -> Result<VerifiedIdentity, String> {
        let client = self.client(rediscover).await?;
        let response = client
            .exchange_code(AuthorizationCode::new(code.to_string()))
            .map_err(|error| format!("no token endpoint: {error}"))?
            .set_pkce_verifier(PkceCodeVerifier::new(pkce_verifier.to_string()))
            .request_async(&self.http)
            .await
            // Entra puts the actual cause (AADSTS…) in the response body, which
            // this preserves; the status alone never says which of redirect URI,
            // secret or code was wrong.
            .map_err(|error| format!("code exchange failed: {error}"))?;

        let id_token = response
            .extra_fields()
            .id_token()
            .ok_or_else(|| "token response carried no id token".to_string())?;

        let claims = id_token
            .claims(&client.id_token_verifier(), &Nonce::new(nonce.to_string()))
            .map_err(|error| format!("invalid id token: {error}"))?;

        let extra = claims.additional_claims();
        Ok(VerifiedIdentity {
            subject: extra
                .oid
                .clone()
                .unwrap_or_else(|| claims.subject().to_string()),
            display_name: claims
                .name()
                .and_then(|name| name.get(None))
                .map(|name| name.to_string()),
            username: claims
                .preferred_username()
                .map(|name| name.to_string())
                .or_else(|| claims.email().map(|email| email.to_string())),
            roles: extra.roles.clone(),
            groups: extra.groups.clone(),
        })
    }

    /// Where to send the browser to sign out at Entra, so the next sign-in is not
    /// silently resumed from its cookie. `None` when the tenant publishes no
    /// end-session endpoint, in which case dropping our own session is all we can
    /// do.
    pub async fn logout_url(&self) -> Option<String> {
        let endpoint = self
            .metadata(false)
            .await
            .ok()?
            .additional_metadata()
            .end_session_endpoint
            .clone()?;
        let mut url = openidconnect::url::Url::parse(&endpoint).ok()?;
        url.query_pairs_mut().append_pair(
            "post_logout_redirect_uri",
            &self.config.post_logout_redirect_uri,
        );
        Some(url.to_string())
    }

    /// A client built on discovered metadata, cached for [`METADATA_TTL`].
    async fn client(&self, force: bool) -> Result<EntraClient, String> {
        let metadata = self.metadata(force).await?;
        let client = EntraClient::from_provider_metadata(
            metadata,
            ClientId::new(self.config.client_id.clone()),
            Some(ClientSecret::new(
                self.config.client_secret.reveal().to_string(),
            )),
        )
        .set_redirect_uri(
            RedirectUrl::new(self.config.redirect_uri.clone())
                .map_err(|error| format!("invalid entra.redirect_uri: {error}"))?,
        );
        Ok(client)
    }

    async fn metadata(&self, force: bool) -> Result<EntraMetadata, String> {
        if !force {
            if let Some((metadata, fetched_at)) =
                self.metadata.lock().expect("metadata lock").as_ref()
            {
                if fetched_at.elapsed() < METADATA_TTL {
                    return Ok(metadata.clone());
                }
            }
        }

        let issuer = IssuerUrl::new(self.config.issuer())
            .map_err(|error| format!("invalid issuer url: {error}"))?;
        let metadata = EntraMetadata::discover_async(issuer, &self.http)
            .await
            .map_err(|error| format!("discover Entra metadata: {error}"))?;

        *self.metadata.lock().expect("metadata lock") = Some((metadata.clone(), Instant::now()));
        Ok(metadata)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn identity(roles: &[&str], groups: &[&str]) -> VerifiedIdentity {
        VerifiedIdentity {
            subject: "oid-1".to_string(),
            display_name: Some("Ada".to_string()),
            username: Some("ada@example.com".to_string()),
            roles: roles.iter().map(|role| role.to_string()).collect(),
            groups: groups.iter().map(|group| group.to_string()).collect(),
        }
    }

    #[test]
    fn claim_shape_distinguishes_app_roles_from_group_membership() {
        assert_eq!(identity(&["Curator"], &[]).claim_shape(), "roles");
        // The registration switched to raw groups: every user would be denied, and
        // this is what makes that visible in the log rather than looking like
        // "assigned no role".
        assert_eq!(identity(&[], &["guid-1"]).claim_shape(), "groups-only");
        assert_eq!(identity(&[], &[]).claim_shape(), "none");
    }

    /// Entra puts `roles` and `groups` alongside the standard claims, and the
    /// library hands them over only as part of a verified token.
    #[test]
    fn entra_claims_deserialize_from_the_token_payload() {
        let claims: EntraClaims =
            serde_json::from_str(r#"{"roles":["curator","viewer"],"groups":["g1"],"oid":"oid-1"}"#)
                .expect("claims");
        assert_eq!(claims.roles, vec!["curator", "viewer"]);
        assert_eq!(claims.groups, vec!["g1"]);
        assert_eq!(claims.oid.as_deref(), Some("oid-1"));
    }

    /// A token carrying neither must still deserialize — absent is not empty by
    /// default in serde, and a hard error here would fail sign-in for a user with
    /// no roles instead of denying them.
    #[test]
    fn entra_claims_tolerate_absent_roles_and_groups() {
        let claims: EntraClaims = serde_json::from_str("{}").expect("claims");
        assert!(claims.roles.is_empty());
        assert!(claims.groups.is_empty());
        assert!(claims.oid.is_none());
    }
}
