//! `/api/auth/*` — sign in, come back, sign out, and report who is signed in.
//!
//! These four are the only routes reachable without a session; everything else
//! goes through the authorization layer.

use axum::{
    extract::State,
    http::{header::LOCATION, HeaderValue, StatusCode},
    response::{IntoResponse, Redirect, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use tower_sessions::Session;

use crate::extract::Query;
use crate::{
    auth::{
        oidc::OidcClient,
        session::{self, Operator, PendingLogin},
    },
    error::{self, ApiError},
    state::AppState,
};

#[derive(Debug, Deserialize)]
pub(crate) struct LoginQuery {
    /// Where to land after signing in. Reduced to a same-site path.
    #[serde(default)]
    return_to: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct CallbackQuery {
    #[serde(default)]
    code: Option<String>,
    #[serde(default)]
    state: Option<String>,
    /// Set instead of `code` when Entra refuses — consent not granted, user not
    /// assigned to the app, conditional access.
    #[serde(default)]
    error: Option<String>,
    #[serde(default)]
    error_description: Option<String>,
}

/// What the SPA needs to render: who you are and what you may do. Capabilities
/// rather than roles, so the frontend never reimplements the role map.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct SessionResponse {
    /// Whether this deployment gates anything at all. False where no `entra` block
    /// is configured, in which case the backend is not enforcing and the SPA must
    /// not offer a sign-in it cannot complete — `/api/auth/login` answers 503.
    sso_enabled: bool,
    authenticated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    subject: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    display_name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    username: Option<String>,
    roles: Vec<String>,
    capabilities: Vec<String>,
}

/// `GET /api/auth/login` — start the flow.
pub(crate) async fn login(
    State(state): State<AppState>,
    session: Session,
    Query(query): Query<LoginQuery>,
) -> Result<Response, ApiError> {
    let oidc = oidc(&state)?;
    let started = oidc
        .start_login()
        .await
        .map_err(|detail| error::bad_gateway("sign-in unavailable").cause(detail))?;

    session::begin_login(
        &session,
        PendingLogin {
            state: started.state,
            nonce: started.nonce,
            pkce_verifier: started.pkce_verifier,
            return_to: session::sanitise_return_to(query.return_to.as_deref()),
        },
    )
    .await
    .map_err(|detail| error::bad_gateway("sign-in unavailable").cause(detail))?;

    Ok(Redirect::temporary(&started.url).into_response())
}

/// `GET /api/auth/callback` — Entra sends the browser back here with a code.
pub(crate) async fn callback(
    State(state): State<AppState>,
    session: Session,
    Query(query): Query<CallbackQuery>,
) -> Result<Response, ApiError> {
    let oidc = oidc(&state)?;

    if let Some(error) = query.error {
        // Kept in the log, not reflected: it is an unbounded query parameter set by the caller.
        let description = query.error_description.unwrap_or_default();
        return Err(error::unauthorized("sign-in failed").cause(format!(
            "Entra returned an error instead of a code: {error}: {description}"
        )));
    }

    let flow_state = query
        .state
        .ok_or_else(|| error::bad_request("missing state").detail("callback has no `state`"))?;
    let code = query
        .code
        .ok_or_else(|| error::bad_request("missing code").detail("callback has no `code`"))?;

    // Unknown, reused, or issued to a different session: a replay, a mismatched
    // state, or a sign-in that sat past the session's life.
    let pending = session::take_pending(&session, &flow_state)
        .await
        .ok_or_else(|| {
            error::unauthorized("sign-in expired")
                .detail("no pending sign-in for this state; start again")
        })?;

    let identity = oidc
        .complete_login(&code, &pending.nonce, &pending.pkce_verifier)
        .await
        .map_err(|detail| {
            error::unauthorized("sign-in failed")
                .cause(format!("Entra code exchange failed: {detail}"))
        })?;

    // Recorded on every sign-in: if the registration is ever switched from app
    // roles to raw group membership, `roles` goes empty and every operator is
    // denied — this is what distinguishes that from "assigned no role".
    tracing::info!(
        subject = %identity.subject,
        claim_shape = identity.claim_shape(),
        roles = ?identity.roles,
        "curator sign-in"
    );

    session::sign_in(
        &session,
        Operator {
            subject: identity.subject,
            display_name: identity.display_name,
            username: identity.username,
            roles: identity.roles,
        },
        oidc.config().session_ttl,
    )
    .await
    .map_err(|detail| error::bad_gateway("sign-in failed").cause(detail))?;

    redirect_to(&pending.return_to)
}

/// `GET /api/auth/logout` — drop the session, then sign out at Entra so the next
/// sign-in is not silently resumed from its cookie.
pub(crate) async fn logout(
    State(state): State<AppState>,
    session: Session,
) -> Result<Response, ApiError> {
    let oidc = oidc(&state)?;
    session::sign_out(&session).await;

    // Our session is gone either way. Where the browser goes next depends on the
    // tenant publishing an end-session endpoint; without one, the site root is the
    // best we can do.
    let destination = oidc
        .logout_url()
        .await
        .unwrap_or_else(|| oidc.config().post_logout_redirect_uri.clone());

    redirect_to(&destination)
}

/// `GET /api/auth/me` — the current session. Always 200: "signed out" is an
/// answer, not an error, and the SPA polls this to decide what to render.
pub(crate) async fn me(State(state): State<AppState>, session: Session) -> Json<SessionResponse> {
    let sso_enabled = state.oidc.is_some();
    let Some(operator) = session::operator(&session).await else {
        return Json(SessionResponse {
            sso_enabled,
            authenticated: false,
            subject: None,
            display_name: None,
            username: None,
            roles: Vec::new(),
            capabilities: Vec::new(),
        });
    };

    let capabilities = state
        .settings
        .entra
        .as_ref()
        .map(|entra| entra.roles.capabilities_for(&operator.roles))
        .unwrap_or_default()
        .into_iter()
        .map(|capability| capability.as_str().to_string())
        .collect();

    Json(SessionResponse {
        sso_enabled,
        authenticated: true,
        subject: Some(operator.subject),
        display_name: operator.display_name,
        username: operator.username,
        roles: operator.roles,
        capabilities,
    })
}

fn redirect_to(destination: &str) -> Result<Response, ApiError> {
    let location = destination
        .parse::<HeaderValue>()
        .map_err(|_| error::bad_request("bad redirect").detail("not a valid header value"))?;
    Ok((StatusCode::SEE_OTHER, [(LOCATION, location)]).into_response())
}

fn oidc(state: &AppState) -> Result<&OidcClient, ApiError> {
    state.oidc.as_ref().ok_or_else(|| {
        error::service_unavailable("sso disabled").cause(
            "Entra SSO is not configured (`entra` config block + CURATOR_ENTRA_CLIENT_SECRET)",
        )
    })
}
