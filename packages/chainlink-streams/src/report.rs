//! Decoding a full report into `ReportData`, which holds either a V3 or a V9 report.

pub use chainlink_data_streams_report::report::v3::ReportDataV3;
pub use chainlink_data_streams_report::report::v9::ReportDataV9;

use bigdecimal::num_bigint::BigInt;
use bigdecimal::BigDecimal;
use chainlink_data_streams_report::report::{decode_full_report, Report};
use time::OffsetDateTime;

use crate::schema::{schema, unsupported, SCHEMA_V3, SCHEMA_V9};

#[derive(Debug)]
pub enum ReportData {
    V3(ReportDataV3),
    V9(ReportDataV9),
}

impl ReportData {
    /// Decodes `full_report` using the schema encoded in the report's feed ID.
    pub fn decode(full_report: &[u8]) -> Result<Self, String> {
        let (_, report) = decode_full_report(full_report).map_err(|error| error.to_string())?;
        ReportData::decode_blob(&report)
    }

    fn decode_blob(report: &[u8]) -> Result<Self, String> {
        let feed_id = report
            .first_chunk::<32>()
            .ok_or("the report is shorter than a feed ID")?;
        match schema(feed_id)? {
            SCHEMA_V3 => ReportDataV3::decode(report).map(ReportData::V3),
            SCHEMA_V9 => ReportDataV9::decode(report).map(ReportData::V9),
            other => return Err(unsupported(other)),
        }
        .map_err(|error| error.to_string())
    }
}

pub trait ReportExt {
    /// Decodes `Report::full_report` from hex. The result is the uncompressed full report, which is
    /// what `StreamCache::update_ix` expects as `full_report`.
    fn full_report_bytes(&self) -> Result<Vec<u8>, String>;
}

impl ReportExt for Report {
    fn full_report_bytes(&self) -> Result<Vec<u8>, String> {
        const_hex::decode(&self.full_report)
            .map_err(|error| format!("decode the full report hex: {error}"))
    }
}

/// The times every report schema carries, which Chainlink sends as Unix time in seconds.
pub trait ReportTimes {
    fn valid_from(&self) -> OffsetDateTime;
    fn observed_at(&self) -> OffsetDateTime;
    fn expires_at(&self) -> OffsetDateTime;
}

impl ReportTimes for ReportDataV3 {
    fn valid_from(&self) -> OffsetDateTime {
        unix_time(self.valid_from_timestamp)
    }

    fn observed_at(&self) -> OffsetDateTime {
        unix_time(self.observations_timestamp)
    }

    fn expires_at(&self) -> OffsetDateTime {
        unix_time(self.expires_at)
    }
}

impl ReportTimes for ReportDataV9 {
    fn valid_from(&self) -> OffsetDateTime {
        unix_time(self.valid_from_timestamp)
    }

    fn observed_at(&self) -> OffsetDateTime {
        unix_time(self.observations_timestamp)
    }

    fn expires_at(&self) -> OffsetDateTime {
        unix_time(self.expires_at)
    }
}

fn unix_time(seconds: u32) -> OffsetDateTime {
    OffsetDateTime::from_unix_timestamp(seconds.into()).expect("every u32 Unix time is in range")
}

pub trait ReportDataV3Ext {
    fn benchmark_price(&self) -> BigDecimal;
    fn bid(&self) -> BigDecimal;
    fn ask(&self) -> BigDecimal;
}

impl ReportDataV3Ext for ReportDataV3 {
    fn benchmark_price(&self) -> BigDecimal {
        to_decimal(&self.benchmark_price)
    }

    fn bid(&self) -> BigDecimal {
        to_decimal(&self.bid)
    }

    fn ask(&self) -> BigDecimal {
        to_decimal(&self.ask)
    }
}

pub trait ReportDataV9Ext {
    fn nav_per_share(&self) -> BigDecimal;
    fn aum(&self) -> BigDecimal;
    /// The NAV date, which Chainlink sends as Unix time in milliseconds. `None` when the NAV date
    /// is outside the range `OffsetDateTime` can represent.
    fn nav_date(&self) -> Option<OffsetDateTime>;
}

impl ReportDataV9Ext for ReportDataV9 {
    fn nav_per_share(&self) -> BigDecimal {
        to_decimal(&self.nav_per_share)
    }

    fn aum(&self) -> BigDecimal {
        to_decimal(&self.aum)
    }

    fn nav_date(&self) -> Option<OffsetDateTime> {
        OffsetDateTime::from_unix_timestamp_nanos(i128::from(self.nav_date) * 1_000_000).ok()
    }
}

/// Converts a report's price, NAV or AUM from Chainlink's 18 decimals to whole units. The oracle
/// wrapper reads report values with the same 18 decimals.
fn to_decimal(value: &BigInt) -> BigDecimal {
    BigDecimal::new(value.clone(), 18)
}

#[cfg(test)]
mod tests {
    use chainlink_data_streams_report::feed_id::ID;
    use solana_common::json::FeedId;

    use super::*;
    use crate::schema::feed_id;

    fn v9_report(feed_id: FeedId) -> Vec<u8> {
        ReportDataV9 {
            feed_id: ID(*feed_id),
            valid_from_timestamp: 0,
            observations_timestamp: 0,
            native_fee: 0.into(),
            link_fee: 0.into(),
            expires_at: 0,
            nav_per_share: 1_034_069_000_000_000_000u64.into(),
            nav_date: 0,
            aum: 0.into(),
            ripcord: 0,
        }
        .abi_encode()
        .unwrap()
    }

    #[test]
    fn a_report_decodes_with_the_schema_in_its_feed_id() {
        let decoded = ReportData::decode_blob(&v9_report(feed_id(0x0009)));
        let Ok(ReportData::V9(report)) = decoded else {
            panic!("not decoded as v9");
        };
        assert_eq!(
            report.nav_per_share(),
            "1.034069".parse::<BigDecimal>().unwrap()
        );

        let error = ReportData::decode_blob(&v9_report(feed_id(0x0004))).expect_err("v4");
        assert!(error.contains("0x0004"), "{error}");
    }

    #[test]
    fn a_report_with_millisecond_timestamps_is_refused() {
        let error = ReportData::decode_blob(&v9_report(feed_id(0x1009))).expect_err("milliseconds");
        assert!(error.contains("resolution 1"), "{error}");
    }
}
