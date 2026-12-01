package com.r3.protocol.indexer.ingest.repository.db

import com.r3.protocol.indexer.ingest.core.RawTransaction

/**
 * A contiguous batch of transactions ready to be persisted and the cursor slot to advance to.
 *
 * Produced by [IngestionBuffer] and consumed by [IngestionPersistence].
 */
data class DrainBatch(
    val slotCount: Int,
    val drainedTransactions: List<RawTransaction>,
    val advanceCursorTo: Long,
)
