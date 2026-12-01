//! What we keep in a signed-in operator's session, and the two states it can be
//! in: a sign-in under way, or a signed-in operator.
//!
//! The session itself — its id, its cookie, its store and its expiry — belongs to
//! `tower-sessions`. This module only says what goes in it. The browser still
//! receives an opaque id and nothing else, so signing out remains a delete rather
//! than a hope that a self-describing token is discarded.
//!
//! The store is in-memory, which is sound while `replicaCount: 1`. Moving to a
//! shared store is now a one-line swap of `MemoryStore` for a backed one, which is
//! most of the reason for using the library.

use serde::{Deserialize, Serialize};
use tower_sessions::{
    cookie::time::{Duration as CookieDuration, OffsetDateTime},
    Expiry, Session,
};

/// Cookie naming the session. `__Host-` is not used: it forbids `Path`, and this
/// backend is served under `/api` rather than at the origin root.
pub const SESSION_COOKIE: &str = "curator_session";

const OPERATOR_KEY: &str = "operator";
const PENDING_KEY: &str = "pending_login";

/// A signed-in operator. Roles are stored as they arrived and resolved to
/// capabilities per request, so a role map change takes effect without waiting for
/// sessions to expire.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Operator {
    /// Entra `oid`: stable for a user within the tenant, and unlike an email it
    /// does not change when someone is renamed.
    pub subject: String,
    pub display_name: Option<String>,
    pub username: Option<String>,
    pub roles: Vec<String>,
}

/// A sign-in that has been started but not yet completed. Minted by the OIDC
/// library; this only has to survive until the callback.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PendingLogin {
    /// The CSRF token that must come back as the `state` parameter. Held in the
    /// browser's own session rather than a process-wide map, so the callback is
    /// checked against the session that started the sign-in.
    pub state: String,
    pub nonce: String,
    pub pkce_verifier: String,
    /// Where to send the browser once signed in. Always a path on this site — see
    /// [`sanitise_return_to`].
    pub return_to: String,
}

/// Record a started sign-in against the caller's session.
pub async fn begin_login(session: &Session, pending: PendingLogin) -> Result<(), String> {
    session
        .insert(PENDING_KEY, pending)
        .await
        .map_err(|error| format!("store pending sign-in: {error}"))
}

/// Consume the pending sign-in, but only for the `state` that was actually issued
/// to this session. Single-use: a replayed callback finds nothing.
pub async fn take_pending(session: &Session, state: &str) -> Option<PendingLogin> {
    let pending: PendingLogin = session.remove(PENDING_KEY).await.ok().flatten()?;
    // Constant-time comparison is unnecessary: `state` is not a secret whose bytes
    // leak anything useful, and it is single-use.
    (pending.state == state).then_some(pending)
}

/// Promote the session to a signed-in operator.
///
/// The id is cycled so the id the browser held while unauthenticated cannot be the
/// one that now carries privileges, and expiry is absolute rather than sliding:
/// roles are captured here and never re-checked against Entra, so this is also how
/// long a revoked operator keeps access.
pub async fn sign_in(
    session: &Session,
    operator: Operator,
    ttl: std::time::Duration,
) -> Result<(), String> {
    session
        .cycle_id()
        .await
        .map_err(|error| format!("cycle session id: {error}"))?;
    session
        .insert(OPERATOR_KEY, operator)
        .await
        .map_err(|error| format!("store session: {error}"))?;
    let seconds = i64::try_from(ttl.as_secs()).unwrap_or(i64::MAX);
    session.set_expiry(Some(Expiry::AtDateTime(
        OffsetDateTime::now_utc() + CookieDuration::seconds(seconds),
    )));
    Ok(())
}

/// The signed-in operator, if this session has one.
pub async fn operator(session: &Session) -> Option<Operator> {
    session.get(OPERATOR_KEY).await.ok().flatten()
}

/// Drop the session entirely, so the id the browser still holds names nothing.
pub async fn sign_out(session: &Session) {
    if let Err(error) = session.flush().await {
        tracing::warn!(%error, "could not flush session on sign-out");
    }
}

/// Reduce a caller-supplied `return_to` to a same-site path.
///
/// An open redirect here would let a link that looks like the real sign-in bounce
/// the operator somewhere else afterwards, so anything that is not a plain rooted
/// path — including protocol-relative `//host` — becomes `/`.
pub fn sanitise_return_to(raw: Option<&str>) -> String {
    match raw {
        Some(path) if path.starts_with('/') && !path.starts_with("//") => path.to_string(),
        _ => "/".to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tower_sessions::MemoryStore;

    fn session() -> Session {
        Session::new(None, std::sync::Arc::new(MemoryStore::default()), None)
    }

    fn pending(state: &str) -> PendingLogin {
        PendingLogin {
            state: state.to_string(),
            nonce: "nonce-1".to_string(),
            pkce_verifier: "verifier-1".to_string(),
            return_to: "/curator".to_string(),
        }
    }

    #[tokio::test]
    async fn pending_login_round_trips_and_is_single_use() {
        let session = session();
        begin_login(&session, pending("state-1"))
            .await
            .expect("store");

        let taken = take_pending(&session, "state-1").await.expect("pending");
        assert_eq!(taken.nonce, "nonce-1");
        assert_eq!(taken.pkce_verifier, "verifier-1");
        assert_eq!(taken.return_to, "/curator");

        // A replayed callback finds nothing.
        assert!(take_pending(&session, "state-1").await.is_none());
    }

    /// The state has to match the one issued to *this* session, which is what stops
    /// a callback from another flow completing here.
    #[tokio::test]
    async fn a_mismatched_state_is_refused() {
        let session = session();
        begin_login(&session, pending("state-1"))
            .await
            .expect("store");
        assert!(take_pending(&session, "forged-state").await.is_none());
    }

    #[tokio::test]
    async fn no_pending_login_is_not_an_error() {
        assert!(take_pending(&session(), "state-1").await.is_none());
    }

    #[tokio::test]
    async fn operator_round_trips() {
        let session = session();
        assert!(operator(&session).await.is_none());

        sign_in(
            &session,
            Operator {
                subject: "oid-1".to_string(),
                display_name: Some("Ada".to_string()),
                username: Some("ada@example.com".to_string()),
                roles: vec!["Curator".to_string()],
            },
            std::time::Duration::from_secs(3600),
        )
        .await
        .expect("sign in");

        let signed_in = operator(&session).await.expect("operator");
        assert_eq!(signed_in.subject, "oid-1");
        assert_eq!(signed_in.roles, vec!["Curator".to_string()]);
    }

    #[tokio::test]
    async fn signing_out_leaves_no_operator() {
        let session = session();
        sign_in(
            &session,
            Operator {
                subject: "oid-1".to_string(),
                display_name: None,
                username: None,
                roles: vec![],
            },
            std::time::Duration::from_secs(3600),
        )
        .await
        .expect("sign in");

        sign_out(&session).await;
        assert!(operator(&session).await.is_none());
    }

    #[test]
    fn return_to_must_be_a_same_site_path() {
        assert_eq!(sanitise_return_to(Some("/curator/queue")), "/curator/queue");
        assert_eq!(sanitise_return_to(None), "/");
        // Anything that could leave the site collapses to the root.
        assert_eq!(sanitise_return_to(Some("https://evil.test/x")), "/");
        assert_eq!(sanitise_return_to(Some("//evil.test/x")), "/");
        assert_eq!(sanitise_return_to(Some("curator")), "/");
    }
}
