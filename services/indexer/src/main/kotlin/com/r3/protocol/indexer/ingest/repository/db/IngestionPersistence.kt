package com.r3.protocol.indexer.ingest.repository.db

/**
 * Interface for all durable-storage operations needed by [DbIngestionRepository].
 */
interface IngestionPersistence {
    /** Ensure the singleton cursor row exists; idempotent. */
    fun ensureCursorRow()

    /** Return the last committed finalized slot, or -1 if never set. */
    fun readInitialSlot(): Long

    /**
     * Atomically upsert all transaction rows in [batch] and advance the cursor
     * to [DrainBatch.advanceCursorTo].  Must be called from a blocking-I/O context.
     */
    fun persistBatch(batch: DrainBatch)
}
