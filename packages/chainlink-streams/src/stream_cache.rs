use anchor_lang::prelude::Pubkey;
use anchor_lang::solana_program::instruction::Instruction;
use anchor_lang::{AccountDeserialize, InstructionData, ToAccountMetas};
use chainlink_data_streams_report::feed_id::ID;
use chainlink_data_streams_report::report::compress::compress_report_raw;
use oracle_wrapper::client::{accounts, args};
use program_clients::oracle_wrapper;
use program_clients::oracle_wrapper::accounts::OracleWrapperConfig;
use program_clients::oracle_wrapper::types::OracleType;
use solana_common::json::FeedId;
use solana_rpc_client::rpc_client::RpcClient;

/// Chainlink's Data Streams verifier program. The oracle wrapper pins the same address as
/// `VERIFIER_PROGRAM_KEY` and rejects any other.
pub const VERIFIER_PROGRAM_ID: Pubkey =
    Pubkey::from_str_const("Gt9S41PtjR58CbG9JhJ3J6vxesqrNAswbWYbLNTMZA3c");
/// The verifier program's state account, a PDA of `"verifier"`.
const VERIFIER_ACCOUNT: Pubkey = Pubkey::new_from_array(
    anchor_lang::derive_program_address(&[b"verifier"], &VERIFIER_PROGRAM_ID.to_bytes()).0,
);
pub const ACCESS_CONTROLLER_MAINNET: Pubkey =
    Pubkey::from_str_const("7mSn5MoBjyRLKoJShgkep8J17ueGG8rYioVAiSg5YWMF");
pub const ACCESS_CONTROLLER_DEVNET: Pubkey =
    Pubkey::from_str_const("2k3DsgwBoqrnvXKVvd7jX7aptNxdcRBdcd5HkYsGgbrb");

/// An oracle wrapper in a Chainlink stream cache mode, which caches the price from each pushed
/// report.
#[derive(Debug, Clone)]
pub struct StreamCache {
    /// The program that owns `wrapper_config`.
    pub wrapper_program: Pubkey,
    pub wrapper_config: Pubkey,
    pub price_feed: Pubkey,
    pub feed_id: FeedId,
}

impl StreamCache {
    /// Reads the oracle wrapper at `wrapper_config` as a stream cache.
    pub fn read(rpc: &RpcClient, wrapper_config: Pubkey) -> Result<Self, String> {
        let account = rpc
            .get_account(&wrapper_config)
            .map_err(|error| format!("read oracle wrapper {wrapper_config}: {error}"))?;
        let config = OracleWrapperConfig::try_deserialize(&mut account.data.as_slice())
            .map_err(|error| format!("decode oracle wrapper {wrapper_config}: {error}"))?;
        config
            .to_stream_cache(account.owner, wrapper_config)
            .ok_or_else(|| {
                format!(
                    "oracle wrapper {wrapper_config} is in {:?} mode, not a Chainlink stream cache",
                    config.oracle_mode
                )
            })
    }

    /// `feed_id` as the Data Streams SDK's type.
    pub fn sdk_feed_id(&self) -> ID {
        ID(*self.feed_id)
    }

    /// The oracle wrapper's `update_chainlink_stream_cache` instruction, which verifies
    /// `full_report` with the verifier program and caches the report's price in `price_feed`.
    pub fn update_ix(
        &self,
        access_controller: Pubkey,
        payer: Pubkey,
        full_report: &[u8],
    ) -> Result<Instruction, String> {
        Ok(Instruction {
            program_id: self.wrapper_program,
            accounts: accounts::UpdateChainlinkStreamCache {
                verifier_account: VERIFIER_ACCOUNT,
                access_controller,
                config_account: verifier_config_account(full_report)?,
                verifier_program: VERIFIER_PROGRAM_ID,
                wrapper_config: self.wrapper_config,
                price_feed: self.price_feed,
                payer,
            }
            .to_account_metas(None),
            data: args::UpdateChainlinkStreamCache {
                signed_report: compress_report_raw(full_report)
                    .map_err(|error| format!("compress the report: {error:?}"))?,
            }
            .data(),
        })
    }
}

pub trait OracleWrapperConfigExt {
    /// `None` when the wrapper is not in a stream cache mode, because the other modes reject every
    /// pushed report.
    fn to_stream_cache(
        &self,
        wrapper_program: Pubkey,
        wrapper_config: Pubkey,
    ) -> Option<StreamCache>;
}

impl OracleWrapperConfigExt for OracleWrapperConfig {
    fn to_stream_cache(
        &self,
        wrapper_program: Pubkey,
        wrapper_config: Pubkey,
    ) -> Option<StreamCache> {
        match self.oracle_mode {
            OracleType::ChainLinkStreamCacheV3 | OracleType::ChainLinkStreamCacheV9 => {
                Some(StreamCache {
                    wrapper_program,
                    wrapper_config,
                    price_feed: self.price_feed,
                    feed_id: self.feed_id.into(),
                })
            }
            _ => None,
        }
    }
}

/// The verifier's account for the config that signed `full_report`. The address is a PDA of the
/// report's first 32 bytes, which hold the config digest.
fn verifier_config_account(full_report: &[u8]) -> Result<Pubkey, String> {
    let digest = full_report.first_chunk::<32>().ok_or_else(|| {
        format!(
            "the report is {} bytes, too short to carry a config digest",
            full_report.len()
        )
    })?;
    Ok(Pubkey::find_program_address(&[digest], &VERIFIER_PROGRAM_ID).0)
}

/// Decompresses an update instruction's `signed_report` back into the full report. Chainlink's
/// `compress_report_raw` compresses the full report because the uncompressed report doesn't fit in
/// a transaction.
pub fn decompress(signed_report: &[u8]) -> Result<Vec<u8>, String> {
    snap::raw::Decoder::new()
        .decompress_vec(signed_report)
        .map_err(|error| format!("decompress the report: {error}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_stream_cache_mode_is_a_stream_cache() {
        let config = |oracle_mode| OracleWrapperConfig {
            bump: 0,
            price_feed: Pubkey::new_unique(),
            admin: Pubkey::new_unique(),
            oracle_mode,
            oracle_wrapper_id: 0,
            staleness_threshold_seconds: 1,
            feed_id: [0; 32],
            _reserved: [0; 65],
        };
        let to_stream_cache =
            |mode| config(mode).to_stream_cache(Pubkey::new_unique(), Pubkey::new_unique());
        assert!(to_stream_cache(OracleType::ChainLinkStreamCacheV3).is_some());
        assert!(to_stream_cache(OracleType::ChainLinkStreamCacheV9).is_some());
        assert!(to_stream_cache(OracleType::Local).is_none());
        assert!(to_stream_cache(OracleType::ChainLink).is_none());
        assert!(to_stream_cache(OracleType::Pyth).is_none());
    }

    #[test]
    fn a_compressed_report_decompresses_to_itself() {
        let report: Vec<u8> = (0..512u16).map(|byte| byte as u8).collect();
        assert_eq!(
            decompress(&compress_report_raw(&report).unwrap()).unwrap(),
            report
        );
    }

    #[test]
    fn the_verifier_config_account_follows_the_config_digest() {
        let mut other = [0u8; 32];
        other[0] = 1;
        assert_ne!(
            verifier_config_account(&[0u8; 32]).unwrap(),
            verifier_config_account(&other).unwrap(),
        );
        assert!(verifier_config_account(&[0u8; 31]).is_err());
    }
}
