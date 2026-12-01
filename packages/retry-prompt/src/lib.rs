//! Asks the person running a script to retry a failed step, until it
//! succeeds or they choose to stop.

use std::fmt::{self, Display};
use std::path::Path;

use dialoguer::{Confirm, Input};

/// An error that [`retry`] can report, pass through or stop with. Its
/// [`Display`] form, prefixed with the running program's
/// name, is printed to stderr before each retry prompt.
pub trait RetryError: Sized + Display {
    /// Asked after the person declines a retry, e.g. "Stop the ceremony?".
    const STOP_PROMPT: &'static str;

    /// Whether to return this error at once, rather than asking to retry.
    fn is_final(&self) -> bool;

    /// The error for a person who declined a retry and confirmed stopping.
    fn stopped() -> Self;

    /// The error for a prompt that couldn't read the person's answer.
    fn prompt_failed(error: dialoguer::Error) -> Self;
}

/// Runs `attempt` until it succeeds. On each failure that isn't
/// [final](RetryError::is_final), prints it and asks to retry `what`; returns
/// [`RetryError::stopped`] only if the person declines and then confirms
/// stopping.
pub fn retry<T, E: RetryError>(
    what: &str,
    mut attempt: impl FnMut() -> Result<T, E>,
) -> Result<T, E> {
    loop {
        match attempt() {
            Ok(value) => return Ok(value),
            Err(e) if e.is_final() => return Err(e),
            Err(e) => {
                eprintln!("{}: {e}", program_name());
                while !confirm(&format!("Retry {what}?"), true).map_err(E::prompt_failed)? {
                    if confirm(E::STOP_PROMPT, false).map_err(E::prompt_failed)? {
                        return Err(E::stopped());
                    }
                }
            }
        }
    }
}

/// Asks a yes/no question, answered `default` on enter.
pub fn confirm(prompt: &str, default: bool) -> Result<bool, dialoguer::Error> {
    Confirm::new()
        .with_prompt(prompt)
        .default(default)
        .interact()
}

/// Shows `prompt` and waits for the person to press Enter.
pub fn wait_for_enter(prompt: &str) -> Result<(), dialoguer::Error> {
    Input::<String>::new()
        .with_prompt(prompt)
        .allow_empty(true)
        .interact_text()
        .map(|_| ())
}

/// The running program's file name without its extension
fn program_name() -> String {
    std::env::args_os()
        .next()
        .as_deref()
        .and_then(|arg0| Path::new(arg0).file_stem())
        .map_or_else(
            || "error".to_owned(),
            |stem| stem.to_string_lossy().into_owned(),
        )
}

/// Why a process driven by [`retry`] returned without finishing.
#[derive(Debug)]
pub enum Error {
    /// A step failed before the operator could be asked to retry it.
    Failed(String),
    /// The operator declined to retry a failed step and confirmed stopping.
    Stopped,
}

impl Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Failed(message) => f.write_str(message),
            Error::Stopped => f.write_str("the operator stopped the process"),
        }
    }
}

impl From<String> for Error {
    fn from(message: String) -> Self {
        Error::Failed(message)
    }
}

impl RetryError for Error {
    const STOP_PROMPT: &'static str = "Stop the process?";

    fn is_final(&self) -> bool {
        matches!(self, Error::Stopped)
    }

    fn stopped() -> Self {
        Error::Stopped
    }

    fn prompt_failed(error: dialoguer::Error) -> Self {
        Error::Failed(format!("read operator input: {error}"))
    }
}
