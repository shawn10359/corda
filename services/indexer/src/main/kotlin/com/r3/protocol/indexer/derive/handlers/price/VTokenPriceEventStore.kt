package com.r3.protocol.indexer.derive.handlers.price

import org.jooq.DSLContext

interface VTokenPriceEventStore {
    fun upsert(events: List<VTokenPriceEvent>, tx: DSLContext)
}
