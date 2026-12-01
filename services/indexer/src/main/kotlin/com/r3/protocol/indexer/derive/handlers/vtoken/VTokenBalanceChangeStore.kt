package com.r3.protocol.indexer.derive.handlers.vtoken

import org.jooq.DSLContext

interface VTokenBalanceChangeStore {
    fun upsert(change: VTokenBalanceChange, tx: DSLContext)
}
