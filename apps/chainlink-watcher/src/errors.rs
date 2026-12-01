#[derive(Debug, thiserror::Error)]
pub enum WatcherError {
    #[error("Time conversion failed")]
    TimeConversionError,

    #[error("{0}")]
    SigningError(String),

    #[error("{0}")]
    RpcError(String),

    #[error("Invalid report: {0}")]
    InvalidReport(String),

    #[error("{0}")]
    ConfigError(String),

    #[error("{0}")]
    StreamError(String),

    #[error("Decoding Error: {0}")]
    DecodingError(String),
}
