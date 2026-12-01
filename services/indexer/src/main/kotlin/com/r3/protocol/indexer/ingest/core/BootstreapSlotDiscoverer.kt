package com.r3.protocol.indexer.ingest.core

import software.sava.core.accounts.PublicKey

data class ProgramDeploymentInfo(
    val programDataAddress: PublicKey,
    val slot: Long,
)

/**
 * Discover the last slot at which a program was deployed or upgraded.
 */
interface BootstrapSlotDiscoverer {
    fun getLastDeployOrUpgradeSlot(): ProgramDeploymentInfo
}
