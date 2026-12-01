package com.r3.protocol.indexer.ingest.sources.decorator

import com.r3.protocol.indexer.ingest.sources.api.SlotEvent
import com.r3.protocol.indexer.ingest.sources.api.SolanaSource
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertNull
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.util.concurrent.atomic.AtomicInteger

class FailFastStartupLiveSourceTest {

    @Test
    fun `events emits SlotFailed when fromSlot is behind delegate currentSlot`() = runBlocking {
        val delegate = FakeLiveSource(currentSlot = 100L)
        val source = FailFastStartupLiveSource(delegate)

        val emitted = source.events(fromSlotInclusive = 50L).toList()

        assertEquals(0, delegate.eventsCallCount.get(), "delegate.events must NOT be called when behind")
        val failure = emitted.single() as SlotEvent.SlotFailed
        assertEquals(50L, failure.slot)
        assertTrue(failure.isRecoverable)
        assertTrue(failure.reason is IllegalStateException)
        assertTrue(failure.reason.message!!.contains("fromSlotInclusive=50"))
        assertTrue(failure.reason.message!!.contains("currentSlot=100"))
    }

    @Test
    fun `events delegates when fromSlot is at or ahead of delegate currentSlot`() = runBlocking {
        val passthroughEvent = SlotEvent.SlotCompleted(slot = 100L)
        val delegate = FakeLiveSource(
            currentSlot = 100L,
            stream = flow { emit(passthroughEvent) },
        )
        val source = FailFastStartupLiveSource(delegate)

        val emitted = source.events(fromSlotInclusive = 100L).toList()

        assertEquals(1, delegate.eventsCallCount.get())
        assertEquals(100L, delegate.lastFromSlot)
        assertEquals(listOf(passthroughEvent), emitted)
    }

    @Test
    fun `events delegates when fromSlot trails currentSlot by no more than two completion lags`() = runBlocking {
        val delegate = FakeLiveSource(currentSlot = 100L)
        // 1000ms lag at a measured 400ms/slot is 3 slots, so up to 6 slots behind is tolerated.
        val source = FailFastStartupLiveSource(delegate, slotCompletionLagMs = 1_000) { 400.0 }

        source.events(fromSlotInclusive = 94L).toList()

        assertEquals(1, delegate.eventsCallCount.get())
        assertEquals(94L, delegate.lastFromSlot)
    }

    @Test
    fun `events emits SlotFailed when fromSlot trails currentSlot by more than two completion lags`() = runBlocking {
        val delegate = FakeLiveSource(currentSlot = 100L)
        val source = FailFastStartupLiveSource(delegate, slotCompletionLagMs = 1_000) { 400.0 }

        val emitted = source.events(fromSlotInclusive = 93L).toList()

        assertEquals(0, delegate.eventsCallCount.get())
        assertTrue((emitted.single() as SlotEvent.SlotFailed).isRecoverable)
    }

    @Test
    fun `tolerance falls back to the default slot duration when measuring it fails`() = runBlocking {
        val delegate = FakeLiveSource(currentSlot = 100L)
        // 1000ms lag at the 200ms fallback is 5 slots, so up to 10 slots behind is tolerated.
        val source = FailFastStartupLiveSource(delegate, slotCompletionLagMs = 1_000) { error("rpc down") }

        source.events(fromSlotInclusive = 90L).toList()

        assertEquals(1, delegate.eventsCallCount.get())
    }

    @Test
    fun `slot duration is not measured when fromSlot is not behind`() = runBlocking {
        val delegate = FakeLiveSource(currentSlot = 100L)
        val measurements = AtomicInteger(0)
        val source = FailFastStartupLiveSource(delegate) {
            measurements.incrementAndGet()
            200.0
        }

        source.events(fromSlotInclusive = 100L).toList()

        assertEquals(0, measurements.get())
    }

    @Test
    fun `events delegates when fromSlot is null`() = runBlocking {
        val delegate = FakeLiveSource(currentSlot = 100L, stream = flow { })
        val source = FailFastStartupLiveSource(delegate)

        source.events(fromSlotInclusive = null).toList()

        assertEquals(1, delegate.eventsCallCount.get())
        assertNull(delegate.lastFromSlot)
    }

    @Test
    fun `events delegates when delegate currentSlot is null - cannot detect behind`() = runBlocking {
        val delegate = FakeLiveSource(currentSlot = null, stream = flow { })
        val source = FailFastStartupLiveSource(delegate)

        source.events(fromSlotInclusive = 1L).toList()

        assertEquals(1, delegate.eventsCallCount.get())
    }

    @Test
    fun `currentSlot and close are forwarded to delegate`() = runBlocking {
        val delegate = FakeLiveSource(currentSlot = 77L)
        val source = FailFastStartupLiveSource(delegate)

        assertEquals(77L, source.currentSlot())
        source.close()
        assertEquals(1, delegate.closeCount.get())
    }

    private class FakeLiveSource(
        private val currentSlot: Long?,
        private val stream: Flow<SlotEvent> = flow { },
    ) : SolanaSource {
        val eventsCallCount = AtomicInteger(0)
        val closeCount = AtomicInteger(0)
        var lastFromSlot: Long? = null
            private set

        override suspend fun events(fromSlotInclusive: Long?): Flow<SlotEvent> {
            eventsCallCount.incrementAndGet()
            lastFromSlot = fromSlotInclusive
            return stream
        }

        override suspend fun currentSlot(): Long? = currentSlot

        override suspend fun close() {
            closeCount.incrementAndGet()
        }
    }
}
