package com.r3.protocol.indexer.ingest.sources.decorator

import com.r3.protocol.indexer.ingest.core.RawTransaction
import com.r3.protocol.indexer.ingest.sources.api.BackfillResult
import com.r3.protocol.indexer.ingest.sources.api.SlotEvent
import com.r3.protocol.indexer.ingest.sources.api.SlotEventSink
import com.r3.protocol.indexer.ingest.sources.api.SolanaBackfillSource
import com.r3.protocol.indexer.ingest.sources.api.SolanaSource
import com.r3.protocol.indexer.ingest.sources.api.SubscriptionStatus
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.async
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.emptyFlow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.flowOf
import kotlinx.coroutines.flow.take
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import org.junit.jupiter.api.assertThrows
import java.util.concurrent.CopyOnWriteArrayList
import java.util.concurrent.atomic.AtomicLong
import kotlin.time.Duration.Companion.milliseconds

class ReplayingLiveSourceTest {

    @Test
    fun `replays the gap before live events and drops live events that were replayed`() = runWithTimeout {
        val live = FakeLiveSource(
            stream = flowOf(
                liveTransaction(slot = 101L),
                liveTransaction(slot = 102L),
                liveTransaction(slot = 103L),
                SlotEvent.SlotCompleted(slot = 104L),
            ),
        )
        val backfill = FakeBackfillSource(transactionSlots = listOf(95L, 101L))

        val emitted = replaying(live, backfill).events(fromSlotInclusive = 90L).toList()

        // Handover slot = first tip read (100) + skew (2).
        assertEquals(
            listOf(
                backfillTransaction(slot = 95L),
                backfillTransaction(slot = 101L), // Taken from backfill, not from live subscription, no duplicates
                SlotEvent.SlotCompleted(slot = 102L),
                liveTransaction(slot = 103L),
                SlotEvent.SlotCompleted(slot = 104L),
            ),
            emitted,
        )
        assertEquals(listOf(90L to 102L), backfill.calls)
    }

    @Test
    fun `holds back live events that arrive during the replay until it completes`() = runWithTimeout {
        val live = FakeLiveSource(
            stream = flowOf(liveTransaction(slot = 103L), SlotEvent.SlotCompleted(slot = 150L)),
        )
        val replayGate = CompletableDeferred<Unit>()
        val backfill = FakeBackfillSource(transactionSlots = listOf(95L), gate = replayGate)
        val emitted = CopyOnWriteArrayList<SlotEvent>()

        val job = launch {
            replaying(live, backfill).events(fromSlotInclusive = 90L).collect { emitted += it }
        }
        delay(100.milliseconds)
        // backfill(replay) is blocked by gate (not producing any events yet),
        // while live events are produced by the stream however they should be buffered until the replay completes.
        assertTrue(emitted.isEmpty())

        replayGate.complete(Unit)
        job.join()

        assertEquals(
            listOf(
                backfillTransaction(slot = 95L),
                SlotEvent.SlotCompleted(slot = 102L),
                liveTransaction(slot = 103L),
                SlotEvent.SlotCompleted(slot = 150L),
            ),
            emitted,
        )
    }

    @Test
    fun `watchdog completions inside the wrapper never run ahead of a quiet backfill`() = runWithTimeout {
        val raw = FakeLiveSource(stream = flow { awaitCancellation() })
        val watchdog = IdleProgressWatchdogSource(
            delegate = raw,
            slotPollIntervalMs = 5,
            slotCompletionLagMs = 0,
            watchdogIdleWindowMs = 10,
        )
        val backfill = FakeBackfillSource(transactionSlots = listOf(95L), delayMs = 200L)

        val emitted = replaying(watchdog, backfill).events(fromSlotInclusive = 90L).take(3).toList()

        // The watchdog keeps emitting tip-based completions while the replay runs, none may overtake it
        assertEquals(backfillTransaction(slot = 95L), emitted[0])
        assertTrue(emitted[1] is SlotEvent.SlotCompleted)
        assertTrue(emitted[2] is SlotEvent.SlotCompleted)
        assertTrue(
            emitted[2].slot > emitted[1].slot,
            "unexpected event after handover at ${emitted[1].slot}: ${ emitted[2]}",
        )
    }

    @Test
    fun `waits until the handover slot trails the tip by the completion lag before replaying`() = runWithTimeout {
        val live = FakeLiveSource(stream = emptyFlow())
        val backfill = FakeBackfillSource(transactionSlots = emptyList(), tipAtCall = { live.tip.get() })

        replaying(
            live,
            backfill,
            slotCompletionLagMs = 800,
            handoverSkewMs = 800,
            measureSlotDurationMs = { 400.0 },
        ).events(fromSlotInclusive = 90L).toList()

        // Handover slot = 100 + 2; a lag of 2 slots means waiting for a tip of at least 104.
        assertEquals(listOf(90L to 102L), backfill.calls)
        assertTrue(backfill.tipsAtCall.single() >= 104L, "replayed too early: tip=${backfill.tipsAtCall}")
    }

    @Test
    fun `skips the replay when the cursor is ahead of the handover slot`() = runWithTimeout {
        val live = FakeLiveSource(
            stream = flowOf(liveTransaction(slot = 199L), liveTransaction(slot = 200L)),
        )
        val backfill = FakeBackfillSource(transactionSlots = emptyList())

        val emitted = replaying(live, backfill).events(fromSlotInclusive = 200L).toList()

        assertEquals(listOf(liveTransaction(slot = 200L)), emitted)
        assertTrue(backfill.calls.isEmpty())
    }

    @Test
    fun `waits for the subscription to be confirmed before choosing the handover slot`() = runWithTimeout {
        val live = FakeLiveSource(stream = emptyFlow())
        val backfill = FakeBackfillSource(transactionSlots = emptyList())
        val subscribed = CompletableDeferred<Unit>()

        val result = async {
            replaying(live, backfill, subscriptionStatus = { subscribed.await() })
                .events(fromSlotInclusive = 90L)
                .toList()
        }
        delay(100.milliseconds)
        assertEquals(0, live.currentSlotCalls.get())
        assertTrue(backfill.calls.isEmpty())

        subscribed.complete(Unit)

        assertEquals(listOf(SlotEvent.SlotCompleted(slot = 102L)), result.await())
        assertEquals(listOf(90L to 102L), backfill.calls)
    }

    @Test
    fun `forwards live failures whatever their slot`() = runWithTimeout {
        val failure = SlotEvent.SlotFailed(slot = 50L, reason = IllegalStateException("error"))
        val live = FakeLiveSource(stream = flowOf(failure))
        val backfill = FakeBackfillSource(transactionSlots = emptyList())

        val emitted = replaying(live, backfill).events(fromSlotInclusive = 90L).toList()

        assertEquals(listOf(SlotEvent.SlotCompleted(slot = 102L), failure), emitted)
    }

    @Test
    fun `fails the stream when the subscription is lost`() = runWithTimeout {
        val live = FakeLiveSource(stream = flow { awaitCancellation() })
        val backfill = FakeBackfillSource(transactionSlots = emptyList())
        val subscriptionLost = CompletableDeferred<Unit>()
        val status = object : SubscriptionStatus {
            override suspend fun awaitSubscribed() = Unit

            override suspend fun awaitSubscriptionLost() = subscriptionLost.await()
        }

        val result = async { replaying(live, backfill, subscriptionStatus = status).events(90L).take(2).toList() }
        delay(100.milliseconds)
        subscriptionLost.complete(Unit)

        val emitted = result.await()
        assertEquals(SlotEvent.SlotCompleted(slot = 102L), emitted[0])
        val failure = emitted[1] as SlotEvent.SlotFailed
        assertFalse(failure.isRecoverable)
        assertTrue(failure.reason.message!!.contains("subscription lost"), failure.reason.message)
    }

    @Test
    fun `fails when the subscription is not confirmed in time`() {
        val live = FakeLiveSource(stream = flow { awaitCancellation() })
        val backfill = FakeBackfillSource(transactionSlots = emptyList())
        val source = replaying(
            live,
            backfill,
            subscriptionStatus = { awaitCancellation() },
            subscribeTimeoutMs = 50,
        )

        val error = assertThrows<IllegalStateException> {
            runWithTimeout { source.events(fromSlotInclusive = 90L).toList() }
        }

        assertTrue(error.message!!.contains("subscription not confirmed"), error.message)
        assertTrue(backfill.calls.isEmpty())
    }

    @Test
    fun `fails instead of blocking when live events overflow the buffer during the replay`() {
        val live = FakeLiveSource(
            stream = flow {
                (103L..105L).forEach { emit(liveTransaction(slot = it)) }
                awaitCancellation()
            },
        )
        val backfill = FakeBackfillSource(transactionSlots = emptyList(), gate = CompletableDeferred())
        val source = replaying(live, backfill, maxBufferedEvents = 2)

        val error = assertThrows<IllegalStateException> {
            runWithTimeout { source.events(fromSlotInclusive = 90L).toList() }
        }

        assertTrue(error.message!!.contains("buffer full"), error.message)
    }

    // prvenets test of hanging
    private fun runWithTimeout(block: suspend CoroutineScope.() -> Unit) = runBlocking {
        withTimeout(5_000.milliseconds) { block() }
    }

    private fun replaying(
        live: SolanaSource,
        backfill: SolanaBackfillSource,
        subscriptionStatus: SubscriptionStatus = SubscriptionStatus { },
        slotCompletionLagMs: Long = 0,
        // 2 slots at the 200ms fallback slot duration
        handoverSkewMs: Long = 400,
        subscribeTimeoutMs: Long = 5_000,
        maxBufferedEvents: Int = 1_000,
        measureSlotDurationMs: suspend () -> Double? = { null },
    ) = ReplayingLiveSource(
        live = live,
        subscriptionStatus = subscriptionStatus,
        backfillSource = backfill,
        slotPollIntervalMs = 1,
        slotCompletionLagMs = slotCompletionLagMs,
        handoverSkewMs = handoverSkewMs,
        subscribeTimeoutMs = subscribeTimeoutMs,
        maxBufferedEvents = maxBufferedEvents,
        measureSlotDurationMs = measureSlotDurationMs,
    )

    // The tip starts at 100 and advances by one slot on every read, like a live chain being polled.
    private class FakeLiveSource(
        private val stream: Flow<SlotEvent>,
    ) : SolanaSource {
        val tip = AtomicLong(100L)
        val currentSlotCalls = AtomicLong(0)

        override suspend fun events(fromSlotInclusive: Long?): Flow<SlotEvent> = stream

        override suspend fun currentSlot(): Long {
            currentSlotCalls.incrementAndGet()
            return tip.getAndIncrement()
        }

        override suspend fun close() = Unit
    }

    private class FakeBackfillSource(
        private val transactionSlots: List<Long>,
        private val gate: CompletableDeferred<Unit>? = null,
        private val delayMs: Long = 0,
        private val tipAtCall: () -> Long = { 0L },
    ) : SolanaBackfillSource {
        val calls = CopyOnWriteArrayList<Pair<Long, Long>>()
        val tipsAtCall = CopyOnWriteArrayList<Long>()

        override suspend fun backfill(
            fromSlotInclusive: Long,
            toSlotInclusive: Long?,
            sink: SlotEventSink,
        ): BackfillResult {
            val toSlot = checkNotNull(toSlotInclusive)
            calls += fromSlotInclusive to toSlot
            tipsAtCall += tipAtCall()
            gate?.await()
            delay(delayMs.milliseconds)
            val slots = transactionSlots.filter { it in fromSlotInclusive..toSlot }
            slots.forEach { sink.emit(backfillTransaction(it)) }
            return BackfillResult(fromSlotInclusive, toSlot, slots.size.toLong())
        }
    }

    private companion object {
        fun liveTransaction(slot: Long) = transaction("live-$slot", slot)

        fun backfillTransaction(slot: Long) = transaction("backfill-$slot", slot)

        fun transaction(signature: String, slot: Long): SlotEvent.Transaction = SlotEvent.Transaction(
            RawTransaction(
                signature = signature,
                slot = slot,
                orderInSlot = 0L,
                txData = byteArrayOf(slot.toByte()),
                metadataJson = "{}",
            )
        )
    }
}
