package com.r3.protocol.indexer.derive.handlers.whitelist

import com.r3.protocol.indexer.derive.utils.epochSecondsToUtc
import com.r3.protocol.indexer.jooq.tables.VaultWhitelistEvent.Companion.VAULT_WHITELIST_EVENT
import org.jooq.DSLContext
import software.sava.core.accounts.PublicKey

class VaultWhitelistEventDbStore : VaultWhitelistEventStore {
    override fun insert(
        activityId: Long,
        signature: String,
        slot: Long,
        vault: PublicKey,
        owner: PublicKey,
        eventType: String,
        timestampSeconds: Long,
        tx: DSLContext,
    ) {
        tx.insertInto(VAULT_WHITELIST_EVENT)
            .set(VAULT_WHITELIST_EVENT.SIGNATURE, signature)
            .set(VAULT_WHITELIST_EVENT.SLOT, slot)
            .set(VAULT_WHITELIST_EVENT.VAULT, vault)
            .set(VAULT_WHITELIST_EVENT.OWNER, owner)
            .set(VAULT_WHITELIST_EVENT.EVENT_TYPE, eventType)
            .set(VAULT_WHITELIST_EVENT.ON_CHAIN_TIMESTAMP, epochSecondsToUtc(timestampSeconds))
            .execute()
    }
}
