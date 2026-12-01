//! Binary entry point. Intentionally thin: load typed config, build the
//! [`axum::Router`] from [`investor_backend::app`], bind, serve until shutdown signal.
//!
//! All runtime logic lives in the library half (`src/lib.rs`) so integration
//! tests can construct a server without spawning a subprocess.

use std::process::ExitCode;

#[tokio::main]
async fn main() -> ExitCode {
    investor_backend::observability::init();

    let config = match investor_backend::config::Config::from_env() {
        Ok(cfg) => cfg,
        Err(err) => {
            // Config errors are fatal at startup and the operator needs to see
            // *which* var is wrong, hence stderr + non-zero exit.
            eprintln!("investor-backend: config error: {err}");
            return ExitCode::from(2);
        }
    };

    tracing::info!(
        version = bff_core::BUILD_VERSION,
        port = config.http_port,
        vault_program = %config.vault_program_id,
        vault_id = config.vault_id,
        "investor-backend starting"
    );

    let app = match investor_backend::app(config.clone()).await {
        Ok(router) => router,
        Err(err) => {
            tracing::error!(error = ?err, %err, "failed to build app");
            return ExitCode::from(1);
        }
    };

    let bind_addr = ("0.0.0.0", config.http_port);
    let listener = match tokio::net::TcpListener::bind(bind_addr).await {
        Ok(listener) => listener,
        Err(err) => {
            tracing::error!(%err, "failed to bind {}:{}", bind_addr.0, bind_addr.1);
            return ExitCode::from(1);
        }
    };

    if let Ok(addr) = listener.local_addr() {
        tracing::info!(%addr, "investor-backend listening");
    }

    if let Err(err) = axum::serve(listener, app)
        .with_graceful_shutdown(shutdown_signal())
        .await
    {
        tracing::error!(%err, "server crashed");
        return ExitCode::from(1);
    }

    tracing::info!("investor-backend shut down cleanly");
    ExitCode::SUCCESS
}

/// Resolves on the first SIGINT (Ctrl+C) or SIGTERM. Mirrors the convention
/// used elsewhere in the repo — let the platform tell us to stop, drain
/// in-flight requests via axum's graceful shutdown, then exit 0.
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
