package com.r3.protocol.indexer.ingest.repository.db

import com.r3.protocol.indexer.ingest.core.RawTransaction
import org.assertj.core.api.Assertions.assertThat
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Test

class IngestionBufferTest {

    private fun engine(maxSlots: Int = 64, maxRecords: Int = 20_000) =
        IngestionBuffer(maxSlotsPerDrain = maxSlots, maxRecordsPerDrain = maxRecords)

    private fun tx(signature: String, slot: Long, orderInSlot: Long = 0L) = RawTransaction(
        signature = signature,
        slot = slot,
        orderInSlot = orderInSlot,
        txData = ByteArray(0),
        metadataJson = "{}",
    )

    @Test
    fun `buildNextBatch returns null when no durable watermark set`() {
        val engine = engine()
        engine.addTransaction(tx("sig1", slot = 10), currentLastCommittedSlot = -1)
        assertNull(engine.buildNextBatch(currentLastCommittedSlot = -1))
    }

    @Test
    fun `late transaction at or below committed slot is dropped`() {
        val engine = engine()
        engine.addTransaction(tx("sig1", slot = 5), currentLastCommittedSlot = 5)
        engine.addTransaction(tx("sig2", slot = 4), currentLastCommittedSlot = 5)
        engine.markDurableUpTo(10)

        // nothing was buffered, batch only advances the cursor over empty slots
        val batch = engine.buildNextBatch(currentLastCommittedSlot = 5)!!
        assertThat(batch.drainedTransactions).isEmpty()
    }

    @Test
    fun `duplicate signature within same slot is buffered only once`() {
        val engine = engine()
        engine.addTransaction(tx("dup", slot = 10), currentLastCommittedSlot = -1)
        engine.addTransaction(tx("dup", slot = 10), currentLastCommittedSlot = -1)
        engine.markDurableUpTo(10)

        val batch = engine.buildNextBatch(currentLastCommittedSlot = -1)!!
        assertEquals(1, batch.drainedTransactions.size)
        assertEquals("dup", batch.drainedTransactions.single().signature)
    }

    @Test
    fun `transactions are batched up to the durable watermark`() {
        val engine = engine()
        // Use lastCommitted=0 so the engine starts from slot 1 — no spurious empty slot 0.
        engine.addTransaction(tx("a", slot = 1), currentLastCommittedSlot = 0)
        engine.addTransaction(tx("b", slot = 2), currentLastCommittedSlot = 0)
        engine.markDurableUpTo(2)

        val batch = engine.buildNextBatch(currentLastCommittedSlot = 0)!!
        assertEquals(2, batch.slotCount)
        assertEquals(2, batch.drainedTransactions.size)
        assertEquals(2L, batch.advanceCursorTo)
    }

    @Test
    fun `empty slots between two filled slots still advance the cursor`() {
        val engine = engine()
        // slots 2 and 3 are intentionally empty
        engine.addTransaction(tx("x", slot = 1), currentLastCommittedSlot = 0)
        engine.addTransaction(tx("y", slot = 4), currentLastCommittedSlot = 0)
        engine.markDurableUpTo(4)

        val batch = engine.buildNextBatch(currentLastCommittedSlot = 0)!!
        assertEquals(4, batch.slotCount) // slots 1, 2, 3, 4
        assertEquals(2, batch.drainedTransactions.size)
        assertEquals(4L, batch.advanceCursorTo)
    }

    @Test
    fun `slot cap limits the number of slots in a single batch`() {
        val engine = engine(maxSlots = 3)
        for (slot in 1L..6L) {
            engine.addTransaction(tx("sig$slot", slot = slot), currentLastCommittedSlot = 0)
        }
        engine.markDurableUpTo(6)

        val batch = engine.buildNextBatch(currentLastCommittedSlot = 0)!!
        assertEquals(3, batch.slotCount)
        assertEquals(3L, batch.advanceCursorTo)
    }

    @Test
    fun `record cap limits the number of transactions in a single batch`() {
        val engine = engine(maxRecords = 3)
        // 2 transactions per slot across 3 slots = 6 total; cap at 3 records
        for (slot in 1L..3L) {
            engine.addTransaction(tx("s${slot}a", slot = slot), currentLastCommittedSlot = 0)
            engine.addTransaction(tx("s${slot}b", slot = slot), currentLastCommittedSlot = 0)
        }
        engine.markDurableUpTo(3)

        // slot 1 = 2 records fits; slot 2 would bring total to 4 → exceeds cap → only slot 1 drained
        val batch = engine.buildNextBatch(currentLastCommittedSlot = 0)!!
        assertEquals(1, batch.slotCount)
        assertEquals(2, batch.drainedTransactions.size)
        assertEquals(1L, batch.advanceCursorTo)
    }

    @Test
    fun `markDurableUpTo is monotonic - lower value is ignored`() {
        val engine = engine()
        engine.markDurableUpTo(10)
        engine.markDurableUpTo(5)
        assertEquals(10L, engine.durableRequestedUpTo)
    }

    @Test
    fun `buildNextBatch returns null when watermark already committed`() {
        val engine = engine()
        engine.markDurableUpTo(5)
        assertNull(engine.buildNextBatch(currentLastCommittedSlot = 5))
        assertNull(engine.buildNextBatch(currentLastCommittedSlot = 10))
    }

    @Test
    fun `successive buildNextBatch calls drain slots incrementally`() {
        val engine = engine(maxSlots = 2)
        for (slot in 1L..4L) {
            engine.addTransaction(tx("sig$slot", slot = slot), currentLastCommittedSlot = 0)
        }
        engine.markDurableUpTo(4)

        val batch1 = engine.buildNextBatch(currentLastCommittedSlot = 0)!!
        assertEquals(2L, batch1.advanceCursorTo)

        val batch2 = engine.buildNextBatch(currentLastCommittedSlot = batch1.advanceCursorTo)!!
        assertEquals(4L, batch2.advanceCursorTo)

        assertNull(engine.buildNextBatch(currentLastCommittedSlot = batch2.advanceCursorTo))
    }

    @Test
    fun `bufferedSlotCount reflects pending slots and decreases after drain`() {
        val engine = engine()
        engine.addTransaction(tx("a", slot = 1), currentLastCommittedSlot = -1)
        engine.addTransaction(tx("b", slot = 2), currentLastCommittedSlot = -1)
        assertEquals(2, engine.bufferedSlotCount)

        engine.markDurableUpTo(2)
        engine.buildNextBatch(currentLastCommittedSlot = -1)
        assertEquals(0, engine.bufferedSlotCount)
    }
}
