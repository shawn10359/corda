//! Bounded, read-only JSON-RPC access to the endpoint selected for this request.
use crate::transaction::validate_signature;
use crate::OnChainDetails;
use serde_json::{json, Value};
use std::time::Duration;

pub const MAX_RPC_URL_BYTES: usize = 2048;
const MAX_RPC_RESPONSE_BYTES: usize = 2 * 1024 * 1024;

pub(crate) struct RpcClient {
    client: reqwest::Client,
    url: reqwest::Url,
}

impl RpcClient {
    pub(crate) fn new(url: &str) -> Result<Self, String> {
        if url.len() > MAX_RPC_URL_BYTES {
            return Err(format!(
                "RPC URL exceeds the {MAX_RPC_URL_BYTES}-byte limit"
            ));
        }
        let url = reqwest::Url::parse(url.trim())
            .map_err(|_| "RPC URL must be a valid HTTP or HTTPS URL".to_owned())?;
        if !matches!(url.scheme(), "http" | "https")
            || url.host_str().is_none()
            || url.fragment().is_some()
            || !url.username().is_empty()
            || url.password().is_some()
        {
            return Err(
                "RPC URL must use HTTP or HTTPS, without a fragment or embedded username/password"
                    .to_owned(),
            );
        }
        let client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(15))
            .redirect(reqwest::redirect::Policy::none())
            .build()
            .map_err(|_| "Could not configure the RPC client".to_owned())?;
        Ok(Self { client, url })
    }

    async fn call(&self, method: &str, params: Value) -> Result<Value, String> {
        let response = self
            .client
            .post(self.url.clone())
            .json(&json!({"jsonrpc": "2.0", "id": 1, "method": method, "params": params}))
            .send()
            .await
            // Provider URLs can contain API keys. Never include them in errors.
            .map_err(|error| {
                format!("Could not reach the RPC endpoint: {}", error.without_url())
            })?;
        let payload = read_rpc_json(response).await?;
        if let Some(error) = payload.get("error") {
            let code = error
                .get("code")
                .and_then(Value::as_i64)
                .map(|code| format!(" (code {code})"))
                .unwrap_or_default();
            return Err(format!("RPC rejected {method}{code}"));
        }
        payload
            .get("result")
            .cloned()
            .ok_or_else(|| "RPC response is missing its result".to_owned())
    }

    pub(crate) async fn fetch_signature(
        &self,
        signature: &str,
    ) -> Result<(String, OnChainDetails), String> {
        let signature = signature.trim();
        validate_signature(signature)?;
        let result = self.call("getTransaction", json!([signature, {
            "encoding": "base64", "commitment": "confirmed", "maxSupportedTransactionVersion": 1
        }])).await?;
        if result.is_null() {
            return Err(format!(
                "Transaction {signature} was not found on the selected RPC endpoint"
            ));
        }
        let encoded = result
            .pointer("/transaction/0")
            .and_then(Value::as_str)
            .ok_or_else(|| "RPC did not return the serialized transaction".to_owned())?
            .to_owned();
        let meta = result.get("meta").unwrap_or(&Value::Null);
        let status = match meta.get("err") {
            Some(Value::Null) => "Confirmed successfully",
            Some(_) => "Execution failed",
            None => "Execution status unavailable",
        }
        .to_owned();
        let mut loaded_addresses = json_strings(meta.pointer("/loadedAddresses/writable"));
        loaded_addresses.extend(json_strings(meta.pointer("/loadedAddresses/readonly")));
        Ok((
            encoded,
            OnChainDetails {
                signature: signature.to_owned(),
                status,
                fee_lamports: meta.get("fee").and_then(Value::as_u64),
                slot: result.get("slot").and_then(Value::as_u64),
                block_time: result.get("blockTime").and_then(Value::as_i64),
                pre_balances: json_u64s(meta.get("preBalances")),
                post_balances: json_u64s(meta.get("postBalances")),
                loaded_addresses,
            },
        ))
    }
}

async fn read_rpc_json(mut response: reqwest::Response) -> Result<Value, String> {
    if !response.status().is_success() {
        return Err(format!("RPC returned HTTP {}", response.status().as_u16()));
    }
    if response
        .content_length()
        .is_some_and(|length| length > MAX_RPC_RESPONSE_BYTES as u64)
    {
        return Err("RPC response exceeds the inspection limit".to_owned());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("Could not read the RPC response: {}", error.without_url()))?
    {
        if chunk.len() > MAX_RPC_RESPONSE_BYTES.saturating_sub(bytes.len()) {
            return Err("RPC response exceeds the inspection limit".to_owned());
        }
        bytes.extend_from_slice(&chunk);
    }
    serde_json::from_slice(&bytes).map_err(|_| "RPC response was not valid JSON".to_owned())
}

fn json_u64s(value: Option<&Value>) -> Vec<u64> {
    value
        .and_then(Value::as_array)
        .map(|values| values.iter().filter_map(Value::as_u64).collect())
        .unwrap_or_default()
}

fn json_strings(value: Option<&Value>) -> Vec<String> {
    value
        .and_then(Value::as_array)
        .map(|values| {
            values
                .iter()
                .filter_map(Value::as_str)
                .map(ToOwned::to_owned)
                .collect()
        })
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rpc_urls_accept_providers_and_local_validators_without_disclosing_secrets() {
        for url in [
            "https://rpc.example/?api-key=secret",
            "https://rpc.example/secret",
            "http://127.0.0.1:8899",
            "http://[::1]:8899",
        ] {
            assert!(RpcClient::new(url).is_ok());
        }
        for url in [
            "file:///secret",
            "ftp://rpc.example/secret",
            "https://user:secret@rpc.example",
            "https://rpc.example/#secret",
            "secret",
        ] {
            let error = RpcClient::new(url).err().unwrap();
            assert!(!error.contains("secret"));
        }
        assert!(RpcClient::new(&format!(
            "https://rpc.example/{}",
            "a".repeat(MAX_RPC_URL_BYTES)
        ))
        .is_err());
    }
}
