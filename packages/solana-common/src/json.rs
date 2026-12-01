//! Serde encodings for values in JSON config files, and a JSON parser whose errors name the field
//! that failed.

use anchor_lang::prelude::Pubkey;
use derive_more::{Deref, Display, From, FromStr};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use serde_path_to_error::{Deserializer as PathDeserializer, Track};
use serde_with::{serde_as, DeserializeFromStr, DisplayFromStr, PickFirst, SerializeDisplay};

/// A [`Pubkey`] that serde reads and writes as its base58 string instead of as bytes.
#[derive(
    Debug,
    Clone,
    Copy,
    PartialEq,
    Eq,
    From,
    Deref,
    Display,
    FromStr,
    SerializeDisplay,
    DeserializeFromStr,
)]
pub struct Base58Pubkey(Pubkey);

/// A [`u64`] that serde reads from either a number or a decimal string and writes as the string,
/// because a JSON reader that parses numbers as doubles, such as JavaScript, loses precision above
/// 2^53.
#[serde_as]
#[derive(
    Debug, Clone, Copy, PartialEq, Eq, From, Deref, Display, SerializeDisplay, Deserialize,
)]
#[serde(transparent)]
pub struct LosslessU64(#[serde_as(as = "PickFirst<(_, DisplayFromStr)>")] u64);

/// A Chainlink Data Streams or Pyth feed ID. Serde reads a feed ID as 32 hex bytes, with or without
/// a `0x` prefix, and always writes the prefix. `Debug` prints the same `0x`-prefixed hex as
/// `Display` instead of a byte array.
#[derive(
    derive_more::Debug, Clone, Copy, PartialEq, Eq, From, Deref, Display, Serialize, Deserialize,
)]
#[debug("{}", const_hex::encode_prefixed(_0))]
#[display("{}", const_hex::encode_prefixed(_0))]
#[serde(transparent)]
pub struct FeedId(#[serde(with = "const_hex::serde")] [u8; 32]);

/// Parses a JSON document like `serde_json::from_str`, except that the error names the path of the
/// value that failed, such as `vault.initialConfig.vtokenOracle.feedId`.
pub fn from_str<T: DeserializeOwned>(text: &str) -> Result<T, Error> {
    let mut track = Track::new();
    let mut json = serde_json::Deserializer::from_str(text);
    T::deserialize(PathDeserializer::new(&mut json, &mut track))
        .and_then(|value| json.end().map(|()| value))
        .map_err(|error| Error::new(track.path(), error))
}

pub type Error = serde_path_to_error::Error<serde_json::Error>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base58_pubkey_is_a_base58_string() {
        let pubkey: Base58Pubkey = Pubkey::new_from_array([1; 32]).into();
        let json = r#""4vJ9JU1bJJE96FWSJKvHsmmFADCg4gpZQff4P3bkLKi""#;
        assert_eq!(serde_json::to_string(&pubkey).unwrap(), json);
        assert_eq!(serde_json::from_str::<Base58Pubkey>(json).unwrap(), pubkey);
    }

    #[test]
    fn lossless_u64_reads_a_string_or_a_number_and_writes_a_string() {
        let value = LosslessU64(18446744073709551615);
        assert_eq!(
            serde_json::to_string(&value).unwrap(),
            r#""18446744073709551615""#
        );
        assert_eq!(
            serde_json::from_str::<LosslessU64>(r#""18446744073709551615""#).unwrap(),
            value
        );
        assert_eq!(
            serde_json::from_str::<LosslessU64>("18446744073709551615").unwrap(),
            value
        );
    }

    #[test]
    fn feed_id_reads_hex_with_or_without_0x_and_writes_it_with_0x() {
        let hex = "0003a910a43485e0685ff5d6d366541f5c21150f0634c5b14254392d1a1c06db";
        let feed_id: FeedId = [
            0x00, 0x03, 0xa9, 0x10, 0xa4, 0x34, 0x85, 0xe0, 0x68, 0x5f, 0xf5, 0xd6, 0xd3, 0x66,
            0x54, 0x1f, 0x5c, 0x21, 0x15, 0x0f, 0x06, 0x34, 0xc5, 0xb1, 0x42, 0x54, 0x39, 0x2d,
            0x1a, 0x1c, 0x06, 0xdb,
        ]
        .into();
        assert_eq!(
            serde_json::from_str::<FeedId>(&format!(r#""{hex}""#)).unwrap(),
            feed_id
        );
        assert_eq!(
            serde_json::from_str::<FeedId>(&format!(r#""0x{hex}""#)).unwrap(),
            feed_id
        );
        assert_eq!(
            serde_json::to_string(&feed_id).unwrap(),
            format!(r#""0x{hex}""#)
        );
        assert_eq!(feed_id.to_string(), format!("0x{hex}"));
    }

    #[test]
    fn feed_id_debug_prints_hex() {
        let mut bytes = [0u8; 32];
        bytes[1] = 0x09;
        bytes[31] = 0xff;
        assert_eq!(
            format!("{:?}", FeedId::from(bytes)),
            "0x00090000000000000000000000000000000000000000000000000000000000ff"
        );
    }

    #[derive(Debug, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Outer {
        #[allow(dead_code)]
        oracles: Vec<Inner>,
    }

    #[derive(Debug, Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Inner {
        #[allow(dead_code)]
        feed_id: FeedId,
    }

    #[test]
    fn from_str_names_the_path_of_a_malformed_value() {
        let error = from_str::<Outer>(r#"{"oracles":[{"feedId":"0x00"}]}"#).unwrap_err();
        assert!(
            error.to_string().starts_with("oracles[0].feedId: "),
            "{error}"
        );
    }

    #[test]
    fn from_str_rejects_trailing_text() {
        from_str::<Outer>(r#"{"oracles":[]} {}"#).unwrap_err();
    }
}
