package com.r3.protocol.indexer.derive.dispatch.parsing

import com.r3.protocol.indexer.idl.vault.events.BatchDepositFinalized
import com.r3.protocol.indexer.idl.vault.events.BatchDepositSnapshotPriced
import com.r3.protocol.indexer.idl.vault.events.BatchDepositSnapshotSealed
import com.r3.protocol.indexer.idl.vault.events.BatchRedemptionFinalized
import com.r3.protocol.indexer.idl.vault.events.BatchSnapshotPriced
import com.r3.protocol.indexer.idl.vault.events.BatchSnapshotSealed
import com.r3.protocol.indexer.idl.vault.events.DepositCreated
import com.r3.protocol.indexer.idl.vault.events.DepositRedemptionOffset
import com.r3.protocol.indexer.idl.vault.events.DepositSnapshotCreated
import com.r3.protocol.indexer.idl.vault.events.DepositSnapshotDiscarded
import com.r3.protocol.indexer.idl.vault.events.EmergencyStopEngaged
import com.r3.protocol.indexer.idl.vault.events.EmergencyStopLifted
import com.r3.protocol.indexer.idl.vault.events.InvestmentRejected
import com.r3.protocol.indexer.idl.vault.events.InvestmentSettled
import com.r3.protocol.indexer.idl.vault.events.ProposalAddedToDepositSnapshot
import com.r3.protocol.indexer.idl.vault.events.ProposalAddedToRedemptionSnapshot
import com.r3.protocol.indexer.idl.vault.events.RedemptionCancelled
import com.r3.protocol.indexer.idl.vault.events.RedemptionCreated
import com.r3.protocol.indexer.idl.vault.events.RedemptionSettled
import com.r3.protocol.indexer.idl.vault.events.RedemptionSnapshotCreated
import com.r3.protocol.indexer.idl.vault.events.RedemptionSnapshotDiscarded
import com.r3.protocol.indexer.idl.vault.events.StablecoinOfframped
import com.r3.protocol.indexer.idl.vault.events.VaultEvent
import com.r3.protocol.indexer.idl.vault.events.VaultPaused
import com.r3.protocol.indexer.idl.vault.events.VaultResumed
import com.r3.protocol.indexer.idl.vault.events.VtokenWhitelistAdded
import com.r3.protocol.indexer.idl.vault.events.VtokenWhitelistRemoved
import software.sava.core.accounts.PublicKey

val VaultEvent.eventType: String
    get() = this.javaClass.simpleName

/** The vault the event was emitted for. Every vault event carries one. */
val VaultEvent.vault: PublicKey
    get() = when (this) {
        is BatchDepositFinalized -> vault()
        is BatchDepositSnapshotPriced -> vault()
        is BatchDepositSnapshotSealed -> vault()
        is BatchRedemptionFinalized -> vault()
        is BatchSnapshotPriced -> vault()
        is BatchSnapshotSealed -> vault()
        is DepositCreated -> vault()
        is DepositRedemptionOffset -> vault()
        is DepositSnapshotCreated -> vault()
        is DepositSnapshotDiscarded -> vault()
        is EmergencyStopEngaged -> vault()
        is EmergencyStopLifted -> vault()
        is InvestmentRejected -> vault()
        is InvestmentSettled -> vault()
        is ProposalAddedToDepositSnapshot -> vault()
        is ProposalAddedToRedemptionSnapshot -> vault()
        is RedemptionCancelled -> vault()
        is RedemptionCreated -> vault()
        is RedemptionSettled -> vault()
        is RedemptionSnapshotCreated -> vault()
        is RedemptionSnapshotDiscarded -> vault()
        is StablecoinOfframped -> vault()
        is VaultPaused -> vault()
        is VaultResumed -> vault()
        is VtokenWhitelistAdded -> vault()
        is VtokenWhitelistRemoved -> vault()
    }

/** The event's on-chain Unix timestamp, in seconds. Every vault event carries one. */
val VaultEvent.timestamp: Long
    get() = when (this) {
        is BatchDepositFinalized -> timestamp()
        is BatchDepositSnapshotPriced -> timestamp()
        is BatchDepositSnapshotSealed -> timestamp()
        is BatchRedemptionFinalized -> timestamp()
        is BatchSnapshotPriced -> timestamp()
        is BatchSnapshotSealed -> timestamp()
        is DepositCreated -> timestamp()
        is DepositRedemptionOffset -> timestamp()
        is DepositSnapshotCreated -> timestamp()
        is DepositSnapshotDiscarded -> timestamp()
        is EmergencyStopEngaged -> timestamp()
        is EmergencyStopLifted -> timestamp()
        is InvestmentRejected -> timestamp()
        is InvestmentSettled -> timestamp()
        is ProposalAddedToDepositSnapshot -> timestamp()
        is ProposalAddedToRedemptionSnapshot -> timestamp()
        is RedemptionCancelled -> timestamp()
        is RedemptionCreated -> timestamp()
        is RedemptionSettled -> timestamp()
        is RedemptionSnapshotCreated -> timestamp()
        is RedemptionSnapshotDiscarded -> timestamp()
        is StablecoinOfframped -> timestamp()
        is VaultPaused -> timestamp()
        is VaultResumed -> timestamp()
        is VtokenWhitelistAdded -> timestamp()
        is VtokenWhitelistRemoved -> timestamp()
    }
