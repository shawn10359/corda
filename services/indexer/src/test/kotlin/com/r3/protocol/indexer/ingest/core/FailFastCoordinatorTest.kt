package com.r3.protocol.indexer.ingest.core

import com.r3.protocol.indexer.ingest.core.support.DummyBootstrapSlotDiscoverer
import com.r3.protocol.indexer.ingest.core.support.FIRST_STREAM
import com.r3.protocol.indexer.ingest.repository.api.IngestionRepository
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import kotlin.test.assertFailsWith

class FailFastCoordinatorTest {

    @Test
    fun `error tracking coordinator poisons after first failure`() = runBlocking {
        val failure = IllegalStateException("boom")
        val repository = FailingRepository(lastProcessedSlot = 0, markFailure = failure)
        val coordinator = FailFastCoordinator(
            streams = setOf(FIRST_STREAM),
            slotStore = repository,
            progressTracker = SlotWatermarkTracker(setOf(FIRST_STREAM)),
            bootstrapSlotDiscoverer = DummyBootstrapSlotDiscoverer,
        )

        assertFailsWith<IllegalStateException> {
            coordinator.markSlotCompleted(1, FIRST_STREAM)
        }

        repository.markFailure = null
        val second = assertFailsWith<IllegalStateException> {
            coordinator.markSlotCompleted(2, FIRST_STREAM)
        }
        assertEquals("boom", second.message)
    }

    @Test
    fun `poison propagates through ingestDecodedTransaction after prior failure`() = runBlocking {
        val failure = IllegalStateException("db-down")
        val repository = FailingRepository(lastProcessedSlot = -1, markFailure = failure)
        val coordinator = FailFastCoordinator(
            streams = setOf(FIRST_STREAM),
            slotStore = repository,
            progressTracker = SlotWatermarkTracker(setOf(FIRST_STREAM)),
            bootstrapSlotDiscoverer = DummyBootstrapSlotDiscoverer,
        )

        assertFailsWith<IllegalStateException> {
            coordinator.markSlotCompleted(5, FIRST_STREAM)
        }

        repository.markFailure = null

        val ex = assertFailsWith<IllegalStateException> {
            coordinator.ingestTransaction(
                rawTransaction = RawTransaction("sig-6", 6, 1, ByteArray(0), ""),
                stream = FIRST_STREAM,
            )
        }
        assertEquals("db-down", ex.message)
    }

    private class FailingRepository(
        private val lastProcessedSlot: Long,
        var markFailure: Throwable? = null,
    ) : IngestionRepository {
        override suspend fun addTransaction(transaction: RawTransaction) = Unit

        override suspend fun markTransactionsDurableUpTo(slotInclusive: Long) {
            markFailure?.let { throw it }
        }

        override suspend fun readLastProcessedSlot(): Long = lastProcessedSlot

        override suspend fun initializeCursor(slotInclusive: Long) = Unit

        override suspend fun close() = Unit
    }
}
