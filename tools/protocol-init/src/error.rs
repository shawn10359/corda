use std::fmt::Display;

#[derive(Debug, thiserror::Error)]
pub enum Error {
    #[error(transparent)]
    Setup(#[from] protocol_setup::SetupError),
    #[error(transparent)]
    Chain(#[from] solana_common::Error),
    #[error("kubernetes: {0}")]
    Cluster(String),
    /// An argument, a stored value or the chain disagreeing with what the run
    /// needs. Everything the operator has to fix before re-running.
    #[error("{0}")]
    Precondition(String),
}

pub type Result<T> = std::result::Result<T, Error>;

impl Error {
    pub fn cluster(context: impl Display, source: impl Display) -> Self {
        Error::Cluster(format!("{context}: {source}"))
    }

    pub fn precondition(message: impl Display) -> Self {
        Error::Precondition(message.to_string())
    }
}
