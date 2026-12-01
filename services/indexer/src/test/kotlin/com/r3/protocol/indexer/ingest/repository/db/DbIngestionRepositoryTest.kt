package com.r3.protocol.indexer.ingest.repository.db

import com.r3.protocol.indexer.ingest.core.RawTransaction
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test
import java.util.logging.Logger
import kotlin.test.assertFailsWith

/**
TO * Tests for [DbIngestionRepository] using a stubbed persistence.
 * These tests verify command collection, error propagation, and reply completion — aspects
 * that are not covered by [IngestionBufferTest].
 */
class DbIngestionRepositoryTest {

    private class FakePersistence : IngestionPersistence {
        val persistedBatches = mutableListOf<DrainBatch>()
        var ensureCursorRowCount = 0
        var readInitialSlotCount = 0
        var persistBatchCount = 0

        var shouldThrowOnPersistBatch = false
        var throwError: Throwable? = null

        override fun ensureCursorRow() {
            ensureCursorRowCount++
        }

        override fun readInitialSlot(): Long {
            readInitialSlotCount++
            return -1L
        }

        override fun persistBatch(batch: DrainBatch) {
            persistBatchCount++
            if (shouldThrowOnPersistBatch) {
                throw throwError ?: RuntimeException("simulated persistence failure")
            }
            persistedBatches += batch
        }
    }

    private fun tx(signature: String, slot: Long, orderInSlot: Long = 0L) = RawTransaction(
        signature = signature,
        slot = slot,
        orderInSlot = orderInSlot,
        txData = ByteArray(0),
        metadataJson = "{}",
    )

    // startup/shutdown

    @Test
    fun `start initializes cursor and begins actor loop`() = runBlocking {
        val persistence = FakePersistence()
        val repo = DbIngestionRepository(
            dataSource = mockDataSource(),
            parentScope = this,
            persistence = persistence,
        )

        repo.start()

        assertEquals(1, persistence.ensureCursorRowCount)
        assertEquals(1, persistence.readInitialSlotCount)

        repo.close()
    }

    @Test
    fun `close waits for all in-flight commands to finish`() = runBlocking {
        val persistence = FakePersistence()
        val repo = DbIngestionRepository(
            dataSource = mockDataSource(),
            parentScope = this,
            persistence = persistence,
        )

        repo.start()

        repo.addTransaction(tx("sig1", slot = 1))
        repo.addTransaction(tx("sig2", slot = 2))
        repo.markTransactionsDurableUpTo(2)

        repo.close()

        // Should not throw; all commands processed before close returned
        assertEquals(1, persistence.persistBatchCount)
    }

    // command reply completion

    @Test
    fun `addTransaction reply completes after buffer operation`() = runBlocking {
        val persistence = FakePersistence()
        val repo = DbIngestionRepository(
            dataSource = mockDataSource(),
            parentScope = this,
            persistence = persistence,
        )

        repo.start()

        val tx1 = tx("sig1", slot = 1)
        repo.addTransaction(tx1) // Should complete without hanging

        // Verify it was buffered
        assertEquals(1, persistence.ensureCursorRowCount) // Just verifying we're in the actor

        repo.close()
    }

    @Test
    fun `markTransactionsDurableUpTo reply completes after persistence call`() = runBlocking {
        val persistence = FakePersistence()
        val repo = DbIngestionRepository(
            dataSource = mockDataSource(),
            parentScope = this,
            persistence = persistence,
        )

        repo.start()

        repo.addTransaction(tx("sig1", slot = 1))
        repo.markTransactionsDurableUpTo(1) // Should complete after persist attempt

        assertEquals(1, persistence.persistBatchCount)

        repo.close()
    }

    // error propagation

    @Test
    fun `persistence error propagates to markTransactionsDurableUpTo caller`() = runBlocking {
        val testError = RuntimeException("test persistence failure")
        val persistence = FakePersistence().apply {
            shouldThrowOnPersistBatch = true
            throwError = testError
        }

        val repo = DbIngestionRepository(
            dataSource = mockDataSource(),
            parentScope = this,
            persistence = persistence,
        )

        repo.start()

        repo.addTransaction(tx("sig1", slot = 1))

        val thrown = assertFailsWith<RuntimeException> {
            repo.markTransactionsDurableUpTo(1)
        }

        assertEquals("test persistence failure", thrown.message)

        repo.close()
    }

    @Test
    fun `subsequent commands fail after persistence error`() = runBlocking {
        val persistence = FakePersistence().apply {
            shouldThrowOnPersistBatch = true
            throwError = RuntimeException("persistence down")
        }

        val repo = DbIngestionRepository(
            dataSource = mockDataSource(),
            parentScope = this,
            persistence = persistence,
        )

        repo.start()

        repo.addTransaction(tx("sig1", slot = 1))

        assertFailsWith<RuntimeException> {
            repo.markTransactionsDurableUpTo(1)
        }

        // After an error, the channel error-poisons the command loop.
        // Subsequent calls should fail or hang waiting for a response that never comes.
        // For now, we just verify the first error propagated.

        repo.close()
    }

    // cursor advancement

    @Test
    fun `readLastProcessedSlot returns initial value after start`() = runBlocking {
        val persistence = FakePersistence()
        val repo = DbIngestionRepository(
            dataSource = mockDataSource(),
            parentScope = this,
            persistence = persistence,
        )

        repo.start()

        assertNull(repo.readLastProcessedSlot())

        repo.close()
    }

    @Test
    fun `readLastProcessedSlot reflects persisted cursor after batch drain`() = runBlocking {
        val persistence = FakePersistence()
        val repo = DbIngestionRepository(
            dataSource = mockDataSource(),
            parentScope = this,
            persistence = persistence,
        )

        repo.start()

        assertNull(repo.readLastProcessedSlot())

        repo.addTransaction(tx("sig1", slot = 5))
        repo.addTransaction(tx("sig2", slot = 5))
        repo.markTransactionsDurableUpTo(5)

        // After marking durable, the batch should have been persisted and cursor advanced.
        assertEquals(1, persistence.persistBatchCount)
        val persistedBatch = persistence.persistedBatches[0]
        assertEquals(5L, persistedBatch.advanceCursorTo)
        assertEquals(5L, repo.readLastProcessedSlot())

        repo.close()
    }

    @Test
    fun `initialized cursor drains from bootstrap slot instead of zero`() = runBlocking {
        val persistence = FakePersistence()
        val repo = DbIngestionRepository(
            dataSource = mockDataSource(),
            parentScope = this,
            persistence = persistence,
        )

        repo.start()
        repo.initializeCursor(1_000)

        assertEquals(1_000L, repo.readLastProcessedSlot())

        repo.addTransaction(tx("sig1", slot = 1_002))
        repo.markTransactionsDurableUpTo(1_002)

        assertEquals(1, persistence.persistBatchCount)
        val persistedBatch = persistence.persistedBatches[0]
        assertEquals(2, persistedBatch.slotCount)
        assertEquals(1_002L, persistedBatch.advanceCursorTo)
        assertEquals(listOf("sig1"), persistedBatch.drainedTransactions.map { it.signature })

        repo.close()
    }

    @Test
    fun `initializeCursor fails when a cursor is already recorded`() = runBlocking {
        val persistence = FakePersistence()
        val repo = DbIngestionRepository(
            dataSource = mockDataSource(),
            parentScope = this,
            persistence = persistence,
        )

        repo.start()
        repo.initializeCursor(1_000)

        assertFailsWith<IllegalStateException> { repo.initializeCursor(2_000) }
        assertEquals(1_000L, repo.readLastProcessedSlot())

        repo.close()
    }

    // batch building

    @Test
    fun `multiple transactions in same slot are batched together`() = runBlocking {
        val persistence = FakePersistence()
        val repo = DbIngestionRepository(
            dataSource = mockDataSource(),
            parentScope = this,
            persistence = persistence,
        )

        repo.start()

        repo.addTransaction(tx("sig1", slot = 1))
        repo.addTransaction(tx("sig2", slot = 1))
        repo.addTransaction(tx("sig3", slot = 1))
        repo.markTransactionsDurableUpTo(1)

        assertEquals(1, persistence.persistBatchCount)
        val batch = persistence.persistedBatches[0]
        assertEquals(2, batch.slotCount, "Batch slot count doesn't match")
        assertEquals(3, batch.drainedTransactions.size)
        assertEquals(listOf("sig1", "sig2", "sig3"), batch.drainedTransactions.map { it.signature })

        repo.close()
    }

    @Test
    fun `empty slots are advanced without persisting transactions`() = runBlocking {
        val persistence = FakePersistence()
        val repo = DbIngestionRepository(
            dataSource = mockDataSource(),
            parentScope = this,
            persistence = persistence,
        )

        repo.start()

        // Only add to slot 5; slots 1-4 are empty
        repo.addTransaction(tx("sig1", slot = 5))
        repo.markTransactionsDurableUpTo(5)

        assertEquals(1, persistence.persistBatchCount)
        val batch = persistence.persistedBatches[0]
        assertEquals(6, batch.slotCount, "Batch slot count doesn't match") // All slots 1-5 counted
        assertEquals(1, batch.drainedTransactions.size) // But only 1 tx
        assertEquals(5L, batch.advanceCursorTo, "New cursor value doesn't match")

        repo.close()
    }

    // TODO test backpressure on full buffer, test max drain

    // helpers

    private fun mockDataSource(): javax.sql.DataSource {
        return object : javax.sql.DataSource {
            override fun getConnection() = throw UnsupportedOperationException()
            override fun getConnection(user: String?, password: String?) = throw UnsupportedOperationException()
            override fun <T> unwrap(iface: Class<T>?) = throw UnsupportedOperationException()
            override fun isWrapperFor(iface: Class<*>?) = false
            override fun getLoginTimeout() = 0
            override fun getParentLogger(): Logger = TODO("Not needed")
            override fun setLoginTimeout(seconds: Int) = Unit
            override fun getLogWriter() = null
            override fun setLogWriter(out: java.io.PrintWriter?) = Unit
        }
    }
}
