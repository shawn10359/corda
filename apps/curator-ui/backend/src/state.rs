use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::Duration,
};

use bff_core::HttpForwarder;
use investor_records::InvestorRecords;
use tower_sessions::MemoryStore;

use crate::{
    analytics::AnalyticsClient, auth::oidc::OidcClient, config::CuratorBackendSettings,
    privy::PrivyApiClient, screening::ScreeningClient,
};

#[derive(Clone)]
pub struct AppState {
    pub(crate) settings: CuratorBackendSettings,
    pub(crate) forwarder: HttpForwarder,
    /// Investor-app Privy REST client: DID -> linked Solana wallets. `None` when
    /// Privy credentials are unset (webhooks return 503).
    pub(crate) privy: Option<PrivyApiClient>,
    pub(crate) records: InvestorRecords,
    /// Investor-gateway address screener (Hypernative, via `/api/screening`).
    /// Always present: every wallet is screened before it is whitelisted
    /// (`CURATOR_SCREENING_GATEWAY_URL` is a required setting).
    pub(crate) screening: ScreeningClient,
    /// PostHog, for the funnel events only the webhooks see. `None` when unconfigured.
    pub(crate) analytics: Option<AnalyticsClient>,
    /// Entra OIDC client. `None` when SSO is unconfigured, which leaves the
    /// curator routes unauthenticated — see [`crate::auth`].
    pub(crate) oidc: Option<OidcClient>,
    /// Backing store for the session layer. Owned here rather than inside the
    /// layer so a test can seed a session, and so swapping it for a shared store is
    /// one line. In-process, sound at `replicaCount: 1`.
    pub(crate) session_store: MemoryStore,
    /// Per-DID locks serialising webhook handling for one investor. In-process:
    /// sound at `replicaCount: 1`.
    did_locks: Arc<Mutex<HashMap<String, Arc<tokio::sync::Mutex<()>>>>>,
}

impl AppState {
    pub(crate) fn new(settings: CuratorBackendSettings, records: InvestorRecords) -> Self {
        // One shared HTTP client (connection pool + TLS reuse) for both webhook
        // upstreams. Falls back to the default client if the builder fails.
        let http = reqwest::Client::builder()
            .timeout(Duration::from_secs(10))
            .build()
            .unwrap_or_default();
        // Investor-app Privy (INVESTOR_PRIVY_*), not the curator's own login app.
        let privy = settings
            .webhooks
            .privy_api
            .as_ref()
            .map(|config| PrivyApiClient::new(config, http.clone()));
        let screening = ScreeningClient::new(
            settings.webhooks.screening_gateway_url.clone(),
            http.clone(),
        );
        let analytics = settings
            .webhooks
            .posthog
            .as_ref()
            .map(|config| AnalyticsClient::new(config, http.clone(), privy.clone()));
        let oidc = settings
            .entra
            .as_ref()
            .map(|entra| OidcClient::new(Arc::new(entra.clone()), http.clone()));
        if oidc.is_none() {
            tracing::warn!(
                "Entra SSO is not configured: curator routes are UNAUTHENTICATED. \
                 Set the `entra` config block and CURATOR_ENTRA_CLIENT_SECRET."
            );
        }
        Self {
            settings,
            forwarder: HttpForwarder::default(),
            privy,
            records,
            screening,
            analytics,
            oidc,
            session_store: MemoryStore::default(),
            did_locks: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    #[cfg(test)]
    pub(crate) fn for_tests(settings: CuratorBackendSettings) -> Self {
        let records = InvestorRecords::connect_lazy(&settings.database);
        Self::new(settings, records)
    }

    pub(crate) async fn lock_did(&self, did: &str) -> tokio::sync::OwnedMutexGuard<()> {
        let lock = {
            let mut locks = self.did_locks.lock().expect("did_locks poisoned");
            locks
                .entry(did.to_string())
                .or_insert_with(|| Arc::new(tokio::sync::Mutex::new(())))
                .clone()
        };
        lock.lock_owned().await
    }
}
