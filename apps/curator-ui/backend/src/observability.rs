//! Tracing setup.
//!
//! Mirrors the investor backend convention: `RUST_LOG` wins, otherwise use a
//! small service-specific default and emit JSON when stdout/stderr is piped.

use tracing_subscriber::filter::EnvFilter;
use tracing_subscriber::layer::SubscriberExt;
use tracing_subscriber::util::SubscriberInitExt;

pub fn init() {
    let filter = EnvFilter::try_from_default_env()
        .unwrap_or_else(|_| EnvFilter::new("curator_backend=info,tower_http=info"));

    let registry = tracing_subscriber::registry().with(filter);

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
