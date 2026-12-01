package com.r3.protocol.indexer.ingest.support

import com.r3.protocol.indexer.ingest.core.RawTransaction
import com.r3.protocol.indexer.ingest.repository.api.IngestionRepository

/**
 * Shared in-memory [IngestionRepository] fake for ingest unit tests.
 *
 * Captures every interaction so individual tests can assert on whichever surface they
 * care about (cursor reads, written records, or durable watermark advances). Lives in
 * `ingest/support/` to avoid each test file growing its own slightly-different copy.
 */
class RecordingIngestionRepository(
    private val lastProcessedSlot: Long?,
) : IngestionRepository {
    var readCursorCalls: Int = 0
        private set
    val addedSignatures: MutableList<String> = mutableListOf()
    val addedTransactions: MutableList<RawTransaction> = mutableListOf()
    val durableMarks: MutableList<Long> = mutableListOf()
    var initializedCursor: Long? = null
        private set

    override suspend fun addTransaction(transaction: RawTransaction) {
        addedSignatures += transaction.signature
        addedTransactions += transaction
    }

    override suspend fun markTransactionsDurableUpTo(slotInclusive: Long) {
        durableMarks += slotInclusive
    }

    override suspend fun readLastProcessedSlot(): Long? {
        readCursorCalls += 1
        return lastProcessedSlot
    }

    override suspend fun initializeCursor(slotInclusive: Long) {
        initializedCursor = slotInclusive
    }

    override suspend fun close() = Unit
}
