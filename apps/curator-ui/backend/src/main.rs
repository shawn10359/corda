use curator_backend::{build_router, CuratorBackendSettings};
use std::process::ExitCode;
use tokio::net::TcpListener;

#[tokio::main]
async fn main() -> ExitCode {
    curator_backend::observability::init();

    let settings = match CuratorBackendSettings::load() {
        Ok(settings) => settings,
        Err(err) => {
            eprintln!("curator-backend: config error: {err}");
            return ExitCode::from(2);
        }
    };
    if let Err(err) = curator_backend::validate_signing_against_chain(&settings) {
        eprintln!("curator-backend: signing config error: {err}");
        return ExitCode::from(2);
    }

    let records = match investor_records::InvestorRecords::connect(&settings.database).await {
        Ok(records) => records,
        Err(err) => {
            eprintln!("curator-backend: investor records database error: {err:?}");
            return ExitCode::from(2);
        }
    };

    let bind_addr = settings.bind_addr;
    let app = build_router(settings, records);

    tracing::info!(
        version = bff_core::BUILD_VERSION,
        %bind_addr,
        "curator-backend starting"
    );

    let listener = match TcpListener::bind(bind_addr).await {
        Ok(listener) => listener,
        Err(err) => {
            tracing::error!(%err, %bind_addr, "failed to bind curator-backend");
            return ExitCode::from(1);
        }
    };

    if let Ok(addr) = listener.local_addr() {
        tracing::info!(%addr, "curator-backend listening");
    }

    if let Err(err) = axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
    {
        tracing::error!(%err, "curator-backend server crashed");
        return ExitCode::from(1);
    }

    tracing::info!("curator-backend shut down cleanly");
    ExitCode::SUCCESS
}

/// Resolves on Ctrl+C or, on Unix, SIGTERM. The non-Unix fallback does not
/// consume a termination signal; it only keeps the select branch type-stable.
async fn shutdown_signal() {
    let ctrl_c = async {
        if let Err(err) = tokio::signal::ctrl_c().await {
            tracing::warn!(%err, "failed to install ctrl_c handler");
        }
    };

    #[cfg(unix)]
    let terminate = async {
        match tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate()) {
            Ok(mut stream) => {
                stream.recv().await;
            }
            Err(err) => {
                tracing::warn!(%err, "failed to install SIGTERM handler");
                std::future::pending::<()>().await;
            }
        }
    };

    #[cfg(not(unix))]
    let terminate = std::future::pending::<()>();

    tokio::select! {
        _ = ctrl_c => tracing::info!("ctrl+c received, shutting down"),
        _ = terminate => tracing::info!("SIGTERM received, shutting down"),
    }
}
