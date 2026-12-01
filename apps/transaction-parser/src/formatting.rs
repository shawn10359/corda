//! Display values without changing contract identifiers.
use serde_json::Value;
use time::{format_description::well_known::Rfc3339, OffsetDateTime};

pub(crate) fn contract_name(name: &str) -> String {
    match name {
        "rbac" => "RBAC".to_owned(),
        "vault" => "Vault".to_owned(),
        crate::squads::SQUADS_IDL_NAME => "Squads Multisig".to_owned(),
        _ => name.to_owned(),
    }
}

pub(crate) fn display_json(value: &Value) -> String {
    match value {
        Value::String(value) => value.clone(),
        Value::Null => "None".to_owned(),
        Value::Object(fields) => fields
            .iter()
            .map(|(name, value)| format!("{name}: {}", display_json(value)))
            .collect::<Vec<_>>()
            .join("\n"),
        Value::Array(values) => values
            .iter()
            .map(display_json)
            .collect::<Vec<_>>()
            .join(", "),
        _ => serde_json::to_string(value).unwrap_or_else(|_| "<unavailable>".to_owned()),
    }
}

pub(crate) fn format_block_time(timestamp: i64) -> String {
    OffsetDateTime::from_unix_timestamp(timestamp)
        .ok()
        .and_then(|time| time.format(&Rfc3339).ok())
        .map(|time| format!("{time} UTC"))
        .unwrap_or_else(|| format!("Unix timestamp {timestamp}"))
}

pub(crate) fn format_lamports(lamports: u64) -> String {
    format!(
        "{} lamports ({}.{:09} SOL)",
        lamports,
        lamports / 1_000_000_000,
        lamports % 1_000_000_000
    )
}
