//! Entra ID (Azure AD) single sign-on for the curator surfaces.
//!
//! The backend is a **confidential OIDC client**: it runs the authorization-code
//! exchange itself using the client secret, and hands the browser only an opaque
//! session cookie. No token reaches the SPA, and every authorization decision is
//! made here rather than in the frontend — the backend is what builds and proxies
//! vault transactions, so gating anywhere else would be advisory.
//!
//! Entra names a role; [`capability`] turns roles into the instructions they may
//! trigger.

pub mod authorize;
pub mod capability;
pub mod oidc;
pub(crate) mod routes;
pub mod session;
