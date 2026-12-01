package com.r3.protocol.indexer.ingest.repository.api

import com.r3.protocol.indexer.ingest.core.RawTransaction

/**
 * Store abstraction for ingested raw transaction data.
 *
 * The ingestion repository provides a durable persistence layer for raw transactions
 * fetched from the Solana blockchain. It tracks progress through transaction processing
 * via slot numbers and ensures durability guarantees for committed data.
 *
 * Implementations must be thread-safe and support concurrent operations.
 */
interface IngestionRepository {
    /**
     * Adds a raw transaction to the repository for durable storage.
     *
     * The transaction is stored in a pending state until explicitly marked as durable
     * via [markTransactionsDurableUpTo]. This allows implementations to batch writes
     * and provide transactional semantics.
     *
     * @param transaction the raw transaction to store, including signature, slot, data, and metadata
     * @throws Exception if the transaction cannot be written to storage
     */
    suspend fun addTransaction(transaction: RawTransaction)

    /**
     * Marks all transactions up to and including the specified slot as durable.
     *
     * This is typically called after a batch of transactions has been successfully
     * processed. Implementations may use this signal to flush pending writes and
     * release resources.
     *
     * @param slotInclusive the highest slot number to mark as durable (inclusive)
     * @throws Exception if the durability marker cannot be persisted
     */
    suspend fun markTransactionsDurableUpTo(slotInclusive: Long)

    /**
     * Reads the highest slot number that has been marked as durable.
     *
     * This is used during initialization to resume processing from the last known
     * durable slot, preventing re-processing of already-ingested transactions.
     *
     * After [initializeCursor], this returns the seeded bootstrap slot even though it was never
     * marked durable and is not yet in storage; it is persisted with the first drained batch.
     *
     * @return the last slot marked as durable or seeded, or null if neither has happened
     * @throws Exception if the slot cannot be read from storage
     */
    suspend fun readLastProcessedSlot(): Long?

    /**
     * Seeds the cursor with [slotInclusive] when [readLastProcessedSlot] returned null, so durable
     * progression continues from the bootstrap slot instead of walking every slot from zero.
     *
     * The seeded slot is persisted together with the first drained batch; until then a restart
     * still sees no recorded slot and bootstraps again.
     *
     * @param slotInclusive the slot to treat as already processed
     * @throws IllegalStateException if a cursor is already recorded
     */
    suspend fun initializeCursor(slotInclusive: Long)

    /**
     * Closes the repository and releases any held resources.
     *
     * Implementations may flush pending writes and close database connections.
     *
     * @throws Exception if resources cannot be properly released
     */
    suspend fun close()
}
