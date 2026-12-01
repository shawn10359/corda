package com.r3.protocol.indexer.ingest.core

import com.r3.protocol.indexer.ingest.core.support.DummyBootstrapSlotDiscoverer
import com.r3.protocol.indexer.ingest.core.support.FIRST_STREAM
import com.r3.protocol.indexer.ingest.core.support.SECOND_STREAM
import com.r3.protocol.indexer.ingest.support.RecordingIngestionRepository
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import software.sava.core.accounts.PublicKey

class CoordinatorTest {

    @Test
    fun `startup slot is set from boostrap slot discoverer if none recorded in db`() = runBlocking {
        val repository = RecordingIngestionRepository(lastProcessedSlot = null)
        val coordinator = Coordinator(
            streams = setOf(FIRST_STREAM),
            slotStore = repository,
            progressTracker = SlotWatermarkTracker(setOf(FIRST_STREAM)),
            bootstrapSlotDiscoverer = object : BootstrapSlotDiscoverer {
                override fun getLastDeployOrUpgradeSlot() = ProgramDeploymentInfo(PublicKey.NONE, 41)
            }
        )
        assertEquals(41, coordinator.getStartupSlot())
        assertEquals(1, repository.readCursorCalls)
        assertEquals(40, repository.initializedCursor)
    }

    @Test
    fun `startup slot is loaded from repository cursor`() = runBlocking {
        val repository = RecordingIngestionRepository(lastProcessedSlot = 41)
        val coordinator = Coordinator(
            streams = setOf(FIRST_STREAM),
            slotStore = repository,
            progressTracker = SlotWatermarkTracker(setOf(FIRST_STREAM)),
            bootstrapSlotDiscoverer = DummyBootstrapSlotDiscoverer,
        )

        assertEquals(42L, coordinator.getStartupSlot())
        assertEquals(1, repository.readCursorCalls)
        assertNull(repository.initializedCursor)
    }

    @Test
    fun `ingest decoded transaction writes to repository`() = runBlocking {
        val repository = RecordingIngestionRepository(lastProcessedSlot = -1)
        val coordinator = Coordinator(
            streams = setOf(FIRST_STREAM),
            slotStore = repository,
            progressTracker = SlotWatermarkTracker(setOf(FIRST_STREAM)),
            bootstrapSlotDiscoverer = DummyBootstrapSlotDiscoverer,
        )

        val transaction = RawTransaction(
            signature = "sig-55",
            slot = 55,
            orderInSlot = 1,
            metadataJson = "",
            txData = ByteArray(0),
        )

        coordinator.ingestTransaction(transaction, FIRST_STREAM)

        assertEquals(listOf("sig-55"), repository.addedSignatures)
        assertTrue(repository.addedTransactions.isNotEmpty())
    }

    @Test
    fun `mark slot completed advances watermark and triggers flush`() = runBlocking {
        val repository = RecordingIngestionRepository(lastProcessedSlot = -1)
        val coordinator = Coordinator(
            streams = setOf(FIRST_STREAM),
            slotStore = repository,
            progressTracker = SlotWatermarkTracker(setOf(FIRST_STREAM)),
            bootstrapSlotDiscoverer = DummyBootstrapSlotDiscoverer,
        )

        coordinator.markSlotCompleted(10, FIRST_STREAM)

        assertEquals(listOf(10L), repository.durableMarks)
    }

    @Test
    fun `two streams - flush only happens when both streams advanced`() = runBlocking {
        val repository = RecordingIngestionRepository(lastProcessedSlot = -1)
        val coordinator = Coordinator(
            streams = setOf(FIRST_STREAM, SECOND_STREAM),
            slotStore = repository,
            progressTracker = SlotWatermarkTracker(setOf(FIRST_STREAM, SECOND_STREAM)),
            bootstrapSlotDiscoverer = DummyBootstrapSlotDiscoverer,
        )

        coordinator.markSlotCompleted(5, FIRST_STREAM)
        assertTrue(
            repository.durableMarks.none { it >= 5L },
            "should not flush up to slot 5 when only stream A has advanced"
        )

        coordinator.markSlotCompleted(5, SECOND_STREAM)
        assertTrue(
            repository.durableMarks.any { it >= 5L },
            "should flush to slot 5 once both streams have advanced"
        )
    }

    @Test
    fun `transaction arriving on a slot already marked completed is stored but does not regress watermark`() =
        runBlocking {
            val repository = RecordingIngestionRepository(lastProcessedSlot = -1)
            val coordinator = Coordinator(
                streams = setOf(FIRST_STREAM),
                slotStore = repository,
                progressTracker = SlotWatermarkTracker(setOf(FIRST_STREAM)),
                bootstrapSlotDiscoverer = DummyBootstrapSlotDiscoverer,
            )

            coordinator.markSlotCompleted(5, FIRST_STREAM)
            val marksAfterAdvance = repository.durableMarks.toList()

            val transaction = RawTransaction(
                signature = "late-sig",
                slot = 5,
                orderInSlot = 1,
                metadataJson = "",
                txData = ByteArray(0),
            )

            coordinator.ingestTransaction(transaction, FIRST_STREAM)

            assertEquals(listOf("late-sig"), repository.addedSignatures)
            val allMarks = repository.durableMarks
            val minBefore = marksAfterAdvance.minOrNull() ?: Long.MIN_VALUE
            assertTrue(
                allMarks.all { it >= minBefore },
                "late arrival must not regress durable mark below already-committed value"
            )
        }
}
