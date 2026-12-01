package com.r3.protocol.indexer.derive.source.api

import org.jooq.DSLContext

interface ProcessorCursorStore {
    fun readLastProcessedCursor(processorName: String): DeriveCursor

    fun advanceLastProcessedCursor(processorName: String, cursor: DeriveCursor)

    fun advanceLastProcessedCursor(tx: DSLContext, processorName: String, cursor: DeriveCursor) {
        advanceLastProcessedCursor(processorName, cursor)
    }
}
