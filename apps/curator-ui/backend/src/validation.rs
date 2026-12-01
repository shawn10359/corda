use axum::{body::Bytes, http::HeaderMap};
use bff_core::{lookup_address, JsonFieldLookup};

use crate::{
    config::CuratorBackendSettings,
    constants::{CURATOR_ADDRESS_HEADER, FALLBACK_CURATOR_KEYS},
    error::{bad_request, ApiError},
};

pub(crate) fn curator_address_from_raw(
    raw_body: &str,
    headers: &HeaderMap,
    settings: &CuratorBackendSettings,
) -> Result<String, ApiError> {
    match lookup_address(
        raw_body,
        headers,
        CURATOR_ADDRESS_HEADER,
        &settings.curator_address_field_paths,
        FALLBACK_CURATOR_KEYS,
    ) {
        JsonFieldLookup::Found(address) => Ok(address),
        JsonFieldLookup::InvalidJson(reason) => {
            Err(bad_request("invalid request JSON").cause(reason))
        }
        JsonFieldLookup::Missing => Err(bad_request("curator address is missing").detail(
            "Provide x-curator-address header or include a configured curator address field",
        )),
    }
}

pub(crate) fn body_to_string(body: Bytes) -> Result<String, ApiError> {
    String::from_utf8(body.to_vec())
        .map_err(|error| bad_request("request body must be UTF-8").cause(error))
}
