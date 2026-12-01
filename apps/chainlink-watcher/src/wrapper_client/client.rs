use crate::{errors::WatcherError, wrapper_client::signer::SigningFacility};
use anchor_lang::prelude::Pubkey;
use chainlink_streams::{StreamCache, ACCESS_CONTROLLER_DEVNET, ACCESS_CONTROLLER_MAINNET};
use solana_rpc_client::rpc_client::RpcClient;
use solana_transaction::Transaction;
use tracing::info;

pub struct WrapperClient {
    pub rpc: RpcClient,
    access_controller: Pubkey,
}

impl WrapperClient {
    pub fn new(url: &str, is_mainnet: bool) -> Self {
        WrapperClient {
            rpc: RpcClient::new(url.to_string()),
            access_controller: if is_mainnet {
                ACCESS_CONTROLLER_MAINNET
            } else {
                ACCESS_CONTROLLER_DEVNET
            },
        }
    }

    pub fn publish_report<S: SigningFacility + ?Sized>(
        &self,
        stream_cache: &StreamCache,
        raw_report: &[u8],
        tx_signer: &S,
        payer: &Pubkey,
    ) -> Result<(), WatcherError> {
        let ix = stream_cache
            .update_ix(self.access_controller, *payer, raw_report)
            .map_err(WatcherError::InvalidReport)?;
        let mut transaction = Transaction::new_with_payer(&[ix], Some(payer));
        let signed_tx = tx_signer.sign(&mut transaction)?;

        let result = self
            .rpc
            .send_and_confirm_transaction(signed_tx)
            .map_err(|err| WatcherError::RpcError(err.to_string()))?;
        info!("Updated oracle wrapper signature [{}]", result);
        Ok(())
    }
}
