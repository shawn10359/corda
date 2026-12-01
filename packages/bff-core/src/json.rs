use http::HeaderMap;
use serde_json::Value;

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum JsonFieldLookup {
    Found(String),
    Missing,
    InvalidJson(String),
}

pub fn parse_field_paths(csv: &str) -> Vec<String> {
    csv.split(',')
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
        .collect()
}

pub fn lookup_address(
    raw_body: &str,
    headers: &HeaderMap,
    header_name: &str,
    field_paths: &[String],
    fallback_keys: &[&str],
) -> JsonFieldLookup {
    if let Some(header_value) = header_string(headers, header_name) {
        return JsonFieldLookup::Found(header_value);
    }

    let payload = match serde_json::from_str::<Value>(raw_body) {
        Ok(payload) => payload,
        Err(error) => return JsonFieldLookup::InvalidJson(error.to_string()),
    };

    for path in field_paths {
        if let Some(value) = value_at_path(&payload, path).and_then(as_non_blank_string) {
            return JsonFieldLookup::Found(value);
        }
    }

    find_by_known_keys(&payload, fallback_keys)
        .map(JsonFieldLookup::Found)
        .unwrap_or(JsonFieldLookup::Missing)
}

fn value_at_path<'a>(value: &'a Value, path: &str) -> Option<&'a Value> {
    let mut current = value;
    let mut saw_segment = false;
    for segment in path
        .split('.')
        .map(str::trim)
        .filter(|segment| !segment.is_empty())
    {
        saw_segment = true;
        current = current.get(segment)?;
    }
    saw_segment.then_some(current)
}

fn as_non_blank_string(value: &Value) -> Option<String> {
    value
        .as_str()
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
}

fn find_by_known_keys(value: &Value, keys: &[&str]) -> Option<String> {
    match value {
        Value::Object(object) => {
            for key in keys {
                if let Some(value) = object.get(*key).and_then(as_non_blank_string) {
                    return Some(value);
                }
            }
            object
                .values()
                .find_map(|value| find_by_known_keys(value, keys))
        }
        Value::Array(values) => values
            .iter()
            .find_map(|value| find_by_known_keys(value, keys)),
        _ => None,
    }
}

fn header_string(headers: &HeaderMap, name: &str) -> Option<String> {
    headers
        .get(name)
        .and_then(|value| value.to_str().ok())
        .map(str::trim)
        .filter(|value| !value.is_empty())
        .map(ToOwned::to_owned)
}

#[cfg(test)]
mod tests {
    use super::*;
    use http::header::HeaderName;
    use http::HeaderValue;

    #[test]
    fn parses_csv_paths() {
        assert_eq!(
            parse_field_paths("curatorAddress, curator.address, , walletAddress"),
            vec!["curatorAddress", "curator.address", "walletAddress"]
        );
    }

    #[test]
    fn header_address_wins() {
        let mut headers = HeaderMap::new();
        headers.insert(
            HeaderName::from_static("x-curator-address"),
            HeaderValue::from_static("HeaderAddress"),
        );

        let result = lookup_address(
            r#"{"curatorAddress":"BodyAddress"}"#,
            &headers,
            "x-curator-address",
            &["curatorAddress".to_string()],
            &[],
        );

        assert_eq!(result, JsonFieldLookup::Found("HeaderAddress".to_string()));
    }

    #[test]
    fn finds_configured_nested_path() {
        let result = lookup_address(
            r#"{"curator":{"address":"NestedAddress"}}"#,
            &HeaderMap::new(),
            "x-curator-address",
            &["curator.address".to_string()],
            &[],
        );

        assert_eq!(result, JsonFieldLookup::Found("NestedAddress".to_string()));
    }

    #[test]
    fn finds_known_key_recursively() {
        let result = lookup_address(
            r#"{"session":{"walletAddress":"WalletAddress"}}"#,
            &HeaderMap::new(),
            "x-curator-address",
            &[],
            &["walletAddress"],
        );

        assert_eq!(result, JsonFieldLookup::Found("WalletAddress".to_string()));
    }

    #[test]
    fn reports_invalid_json_when_header_missing() {
        let result = lookup_address(
            "{not json",
            &HeaderMap::new(),
            "x-curator-address",
            &["curatorAddress".to_string()],
            &[],
        );

        assert!(matches!(result, JsonFieldLookup::InvalidJson(_)));
    }
}
