use solana_keypair::{read_keypair_file, Address, Keypair};
use solana_rpc_client::rpc_client::RpcClient;
use solana_signer::Signer;
use solana_transaction::Transaction;

use crate::errors::WatcherError;

pub trait SigningFacility {
    fn sign<'t>(&self, tx: &'t mut Transaction) -> Result<&'t Transaction, WatcherError>;
    fn payer(&self) -> Address;
}

pub struct KeypairSigner<'l> {
    signer: Keypair,
    rpc: &'l RpcClient,
}

impl<'l> KeypairSigner<'l> {
    pub fn new(path: &str, rpc: &'l RpcClient) -> Self {
        let keypair = read_keypair_file(path)
            .unwrap_or_else(|_| panic!("Failed to read key pair at {}", path));
        KeypairSigner {
            signer: keypair,
            rpc,
        }
    }
}

impl<'l> SigningFacility for KeypairSigner<'l> {
    fn sign<'t>(&self, tx: &'t mut Transaction) -> Result<&'t Transaction, WatcherError> {
        let recent_blockhash = self
            .rpc
            .get_latest_blockhash()
            .map_err(|err| WatcherError::RpcError(err.to_string()))?;
        tx.try_partial_sign(&[&self.signer], recent_blockhash)
            .map_err(|err| WatcherError::SigningError(err.to_string()))?;
        Ok(tx)
    }

    fn payer(&self) -> Address {
        self.signer.pubkey()
    }
}
