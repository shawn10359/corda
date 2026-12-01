//! Tracing setup.
//!
//! - Subscriber filter comes from `RUST_LOG`; falls back to
//!   `investor_backend=info,tower_http=info` so a misconfigured deploy doesn't spam at
//!   `debug` but still gives operators useful breadcrumbs.
//! - Format is pretty-printed in dev and compact JSON when stdout is not
//!   a TTY (matching what the indexer's logback config does in practice).

use tracing_subscriber::filter::EnvFilter;
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::util::SubscriberInitExt;

/// Initialise the global tracing subscriber. Safe to call multiple times —
/// the second and later calls are no-ops (see [`SubscriberInitExt::try_init`]).
pub fn init() {
    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("investor_backend=info,tower_http=info"));

    let registry = tracing_subscriber::registry().with(filter);

    // ANSI off → IO::IsTerminal check would couple us to a feature flag we
    // don't otherwise need; the JSON layer is the safer default when piped
    // to a log aggregator, and the pretty layer wins inside an interactive
    // shell. Hardcoded JSON in production-shaped envs (CI / docker) and
    // human-readable on a TTY.
    if std::io::IsTerminal::is_terminal(&std::io::stderr()) {
        let _ = registry
            .with(
                tracing_subscriber::fmt::layer()
                    .with_target(true)
                    .with_ansi(true),
            )
            .try_init();
    } else {
        let _ = registry
            .with(tracing_subscriber::fmt::layer().json().with_target(true))
            .try_init();
    }
}
