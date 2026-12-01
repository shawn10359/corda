package com.r3.protocol.indexer.ingest.core.support

import com.r3.protocol.indexer.ingest.core.BootstrapSlotDiscoverer
import com.r3.protocol.indexer.ingest.core.ProgramDeploymentInfo
import software.sava.core.accounts.PublicKey

object DummyBootstrapSlotDiscoverer : BootstrapSlotDiscoverer {

    override fun getLastDeployOrUpgradeSlot() = ProgramDeploymentInfo(PublicKey.NONE, 0)
}
