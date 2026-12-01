package com.r3.protocol.indexer.derive.handlers.whitelist

import org.jooq.DSLContext
import software.sava.core.accounts.PublicKey

interface VaultWhitelistEventStore {
    fun insert(
        activityId: Long,
        signature: String,
        slot: Long,
        vault: PublicKey,
        owner: PublicKey,
        eventType: String,
        timestampSeconds: Long,
        tx: DSLContext,
    )
}
