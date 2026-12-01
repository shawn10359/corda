package com.r3.protocol.indexer.derive.handlers.emergency

import org.jooq.DSLContext
import software.sava.core.accounts.PublicKey

interface VaultEmergencyEventStore {
    fun insert(
        activityId: Long,
        signature: String,
        slot: Long,
        vault: PublicKey,
        eventType: String,
        deposits: Boolean?,
        redemptions: Boolean?,
        engagedBy: PublicKey?,
        liftedBy: PublicKey?,
        timestamp: Long,
        tx: DSLContext,
    )
}
