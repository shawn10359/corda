package com.r3.protocol.indexer.ingest.core

import com.r3.protocol.indexer.ingest.core.support.FIRST_STREAM
import com.r3.protocol.indexer.ingest.core.support.SECOND_STREAM
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import kotlin.test.assertFailsWith

class SlotWatermarkTrackerTest {

    @Test
    fun `initialization and progression compute monotonic flush upper bound`() {
        val tracker = SlotWatermarkTracker(setOf(FIRST_STREAM, SECOND_STREAM))
        tracker.initializeProgress(10)

        assertEquals(10, tracker.onSlot(FIRST_STREAM, 11))
        assertEquals(10, tracker.onSlotAdvanced(SECOND_STREAM, 12))
        assertEquals(11, tracker.onSlot(FIRST_STREAM, 12))
    }

    @Test
    fun `flush is gated by slowest stream in two-stream setup`() {
        // LIVE and BACKFILL must both advance before a slot becomes durable.
        val tracker = SlotWatermarkTracker(setOf(FIRST_STREAM, SECOND_STREAM))
        tracker.initializeProgress(-1)

        // LIVE sees slot 5 flip to 6 — but BACKFILL is still at -1, so nothing flushes.
        tracker.onSlot(FIRST_STREAM, 5)
        val boundAfterLiveOnly = tracker.onSlot(FIRST_STREAM, 6)
        assertEquals(
            -1L,
            boundAfterLiveOnly,
            "should not flush because BACKFILL watermark is still at -1"
        )

        // BACKFILL advances to slot 4 — still behind LIVE progressed mark of 5.
        val boundAfterBackfill4 = tracker.onSlotAdvanced(SECOND_STREAM, 4)
        assertEquals(
            4L,
            boundAfterBackfill4,
            "min(LIVE=5, BACKFILL=4) = 4"
        )

        // BACKFILL advances to 6 — now both streams are at 5, flush upper bound = 5.
        val boundAfterBackfill6 = tracker.onSlotAdvanced(SECOND_STREAM, 6)
        assertEquals(
            5L,
            boundAfterBackfill6,
            "min(LIVE=5, BACKFILL=6) = 5"
        )
    }

    @Test
    fun `late transaction on slot already flushed does not regress watermark`() {
        // Assumption violation: a transaction arrives for a slot already progressed past.
        val tracker = SlotWatermarkTracker(setOf(FIRST_STREAM))
        tracker.initializeProgress(-1)

        tracker.onSlot(FIRST_STREAM, 1)
        val afterFlip = tracker.onSlot(FIRST_STREAM, 2) // slot 1 progressed
        assertEquals(1L, afterFlip)

        // Now a late arrival for slot 1 — same slot again.
        // Should not regress the progressed watermark below 1.
        val afterLate = tracker.onSlot(FIRST_STREAM, 1)
        assertTrue(
            afterLate >= 1L,
            "late duplicate slot must not regress watermark below already-progressed value"
        )
    }

    @Test
    fun `duplicate slot seen twice does not advance watermark beyond what was observed`() {
        val tracker = SlotWatermarkTracker(setOf(FIRST_STREAM))
        tracker.initializeProgress(-1)

        val first = tracker.onSlot(FIRST_STREAM, 5)
        val second = tracker.onSlot(FIRST_STREAM, 5) // same slot again
        assertEquals(first, second, "same slot twice must produce the same bound")
    }

    @Test
    fun `onSlotAdvanced on unknown stream throws`() {
        val tracker = SlotWatermarkTracker(setOf(FIRST_STREAM))
        assertFailsWith<IllegalArgumentException> {
            tracker.onSlotAdvanced(SECOND_STREAM, 10)
        }
    }

    @Test
    fun `onSlot rejects unknown stream and negative slot`() {
        val tracker = SlotWatermarkTracker(setOf(FIRST_STREAM))

        assertFailsWith<IllegalArgumentException> {
            tracker.onSlot(SECOND_STREAM, 1)
        }

        assertFailsWith<IllegalArgumentException> {
            tracker.onSlot(FIRST_STREAM, -1)
        }
    }
}
