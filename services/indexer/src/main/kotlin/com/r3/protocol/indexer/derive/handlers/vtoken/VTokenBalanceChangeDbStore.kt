package com.r3.protocol.indexer.derive.handlers.vtoken

import com.r3.protocol.indexer.jooq.tables.VtokenBalanceEvent.Companion.VTOKEN_BALANCE_EVENT
import org.jooq.DSLContext
import java.time.OffsetDateTime
import java.time.ZoneOffset
import com.r3.protocol.indexer.jooq.enums.VtokenBalanceEventType as DbEnum

class VTokenBalanceChangeDbStore : VTokenBalanceChangeStore {
    override fun upsert(change: VTokenBalanceChange, tx: DSLContext) {
        val onChainTimestamp: OffsetDateTime? = change.blockTime?.atOffset(ZoneOffset.UTC)
        tx.insertInto(VTOKEN_BALANCE_EVENT)
            .set(VTOKEN_BALANCE_EVENT.SIGNATURE, change.signature)
            .set(VTOKEN_BALANCE_EVENT.SLOT, change.slot)
            .set(VTOKEN_BALANCE_EVENT.MINT, change.mint)
            .set(VTOKEN_BALANCE_EVENT.OWNER, change.owner)
            .set(VTOKEN_BALANCE_EVENT.EVENT_TYPE, change.eventType.toDbType())
            .set(VTOKEN_BALANCE_EVENT.DELTA_RAW, change.deltaRaw)
            .set(VTOKEN_BALANCE_EVENT.POST_BALANCE_RAW, change.postBalanceRaw)
            .set(VTOKEN_BALANCE_EVENT.ON_CHAIN_TIMESTAMP, onChainTimestamp)
            .execute()
    }

    private fun VTokenBalanceEventType.toDbType(): DbEnum {
        return when (this) {
            VTokenBalanceEventType.MINT -> DbEnum.MINT
            VTokenBalanceEventType.BURN -> DbEnum.BURN
            VTokenBalanceEventType.TRANSFER -> DbEnum.TRANSFER
        }
    }
}
