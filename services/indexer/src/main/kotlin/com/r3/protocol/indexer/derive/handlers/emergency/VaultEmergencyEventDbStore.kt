package com.r3.protocol.indexer.derive.handlers.emergency

import com.r3.protocol.indexer.derive.utils.epochSecondsToUtc
import com.r3.protocol.indexer.jooq.tables.VaultEmergencyEvent.Companion.VAULT_EMERGENCY_EVENT
import org.jooq.DSLContext
import software.sava.core.accounts.PublicKey

class VaultEmergencyEventDbStore : VaultEmergencyEventStore {
    override fun insert(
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
    ) {
        tx.insertInto(VAULT_EMERGENCY_EVENT)
            .set(VAULT_EMERGENCY_EVENT.SIGNATURE, signature)
            .set(VAULT_EMERGENCY_EVENT.SLOT, slot)
            .set(VAULT_EMERGENCY_EVENT.VAULT, vault)
            .set(VAULT_EMERGENCY_EVENT.EVENT_TYPE, eventType)
            .set(VAULT_EMERGENCY_EVENT.DEPOSITS, deposits)
            .set(VAULT_EMERGENCY_EVENT.REDEMPTIONS, redemptions)
            .set(VAULT_EMERGENCY_EVENT.ENGAGED_BY, engagedBy)
            .set(VAULT_EMERGENCY_EVENT.LIFTED_BY, liftedBy)
            .set(VAULT_EMERGENCY_EVENT.ON_CHAIN_TIMESTAMP, epochSecondsToUtc(timestamp))
            .execute()
    }
}
