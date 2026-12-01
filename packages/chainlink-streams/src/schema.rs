//! The report schema encoded in a feed ID, and the stream cache mode that accepts reports of that
//! schema.

use program_clients::oracle_wrapper::types::OracleType;
use solana_common::json::FeedId;

pub(crate) const SCHEMA_V3: u16 = 0x0003;
pub(crate) const SCHEMA_V9: u16 = 0x0009;

/// Reads the report schema from the lower 12 bits of a feed ID's first two bytes. The upper four bits
/// are the timestamp resolution, and only `0`, seconds, is accepted.
///
/// See `ID.Version` and `ID.Resolution` in
/// <https://github.com/smartcontractkit/data-streams-sdk/blob/f0ca0c0e37770b1044de2531a39dcf7ae9952c24/go/feed/feed.go>
pub(crate) fn schema(feed_id: &[u8; 32]) -> Result<u16, String> {
    let prefix = u16::from_be_bytes([feed_id[0], feed_id[1]]);
    match prefix >> 12 {
        0 => Ok(prefix),
        resolution => Err(format!(
            "feed id prefix {prefix:#06x} has timestamp resolution {resolution}; the \
             oracle_wrapper only supports resolution 0 (seconds)"
        )),
    }
}

pub(crate) fn unsupported(schema: u16) -> String {
    format!(
        "the feed id has report schema {schema:#06x}; the oracle_wrapper only supports \
         {SCHEMA_V3:#06x} and {SCHEMA_V9:#06x}"
    )
}

/// The stream cache mode an oracle wrapper needs to accept reports from `feed_id`.
pub fn stream_cache_mode(feed_id: &FeedId) -> Result<OracleType, String> {
    match schema(feed_id)? {
        SCHEMA_V3 => Ok(OracleType::ChainLinkStreamCacheV3),
        SCHEMA_V9 => Ok(OracleType::ChainLinkStreamCacheV9),
        other => Err(unsupported(other)),
    }
}

#[cfg(test)]
pub(crate) fn feed_id(schema: u16) -> FeedId {
    let mut id = [0u8; 32];
    id[..2].copy_from_slice(&schema.to_be_bytes());
    id.into()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_stream_cache_mode_follows_the_report_schema() {
        assert!(matches!(
            stream_cache_mode(&feed_id(0x0003)),
            Ok(OracleType::ChainLinkStreamCacheV3)
        ));
        assert!(matches!(
            stream_cache_mode(&feed_id(0x0009)),
            Ok(OracleType::ChainLinkStreamCacheV9)
        ));
    }

    #[test]
    fn an_unsupported_schema_error_includes_the_schema() {
        let error = stream_cache_mode(&feed_id(0x0004)).expect_err("v4 is not supported");
        assert!(error.contains("0x0004"), "{error}");
    }

    #[test]
    fn a_feed_with_millisecond_timestamps_is_refused() {
        let error = stream_cache_mode(&feed_id(0x1009)).expect_err("milliseconds");
        assert!(
            error.contains("0x1009") && error.contains("resolution 1"),
            "{error}"
        );
    }
}
