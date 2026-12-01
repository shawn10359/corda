use solana_commitment_config::CommitmentConfig;
use solana_rpc_client::rpc_client::RpcClient;

use crate::config::CuratorContractSettings;

pub(crate) fn rpc_client(settings: &CuratorContractSettings) -> RpcClient {
    RpcClient::new_with_commitment(
        settings.internal_rpc_url.reveal().to_string(),
        CommitmentConfig::confirmed(),
    )
}
