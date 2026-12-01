package com.r3.protocol.indexer.ingest.sources.rpc

import com.r3.corda.lib.solana.core.SolanaClient
import com.r3.protocol.indexer.ingest.core.BootstrapSlotDiscoverer
import com.r3.protocol.indexer.ingest.core.ProgramDeploymentInfo
import software.sava.core.accounts.PublicKey
import software.sava.core.encoding.ByteUtil.getInt32LE
import software.sava.core.encoding.ByteUtil.getInt64LE
import software.sava.rpc.json.http.client.SolanaRpcClient

class RpcSlotDiscoverer(
    private val solanaClient: SolanaClient,
    private val programId: PublicKey,
) : BootstrapSlotDiscoverer {
    override fun getLastDeployOrUpgradeSlot(): ProgramDeploymentInfo {
        val programAccount = solanaClient.call(SolanaRpcClient::getAccountInfo, programId)
        checkNotNull(programAccount.data) { "Program $programId does not exist" }

        // ProgramAccount layout (source `enum UpgradeableLoaderState`
        // from https://github.com/solana-labs/solana/blob/master/sdk/program/src/bpf_loader_upgradeable.rs):
        // u32 enum tag
        // Pubkey programdata_address
        val programDataAddress = PublicKey.readPubKey(programAccount.data, 4)

        val programDataAccount = solanaClient.call(SolanaRpcClient::getAccountInfo, programDataAddress)
        checkNotNull(programDataAccount.data) { "ProgramData account not found: $programDataAddress" }

        // ProgramData layout:
        // u32 discriminator (offset 0)
        // u64 last deploy/upgrade slot (offset 4)

        // Upgradeable Loader accounts start with a u32 discriminator.
        // ProgramData accounts have discriminator/tag = 3.
        val programDataTag = getInt32LE(programDataAccount.data, 0)
        check(programDataTag == 3) {
            "ProgramData account has unexpected tag=$programDataTag"
        }

        // Last deploy/upgrade slot stored in the ProgramData account.
        val slot = getInt64LE(programDataAccount.data, 4)

        return ProgramDeploymentInfo(programDataAddress, slot)
    }
}
