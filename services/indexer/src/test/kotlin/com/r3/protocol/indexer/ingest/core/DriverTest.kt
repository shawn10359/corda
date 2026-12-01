package com.r3.protocol.indexer.ingest.core

import com.r3.protocol.indexer.ingest.core.support.DummyBootstrapSlotDiscoverer
import com.r3.protocol.indexer.ingest.core.support.FIRST_STREAM
import com.r3.protocol.indexer.ingest.sources.api.BackfillResult
import com.r3.protocol.indexer.ingest.sources.api.SlotEvent
import com.r3.protocol.indexer.ingest.sources.api.SlotEventSink
import com.r3.protocol.indexer.ingest.sources.api.SolanaBackfillSource
import com.r3.protocol.indexer.ingest.sources.api.SolanaSource
import com.r3.protocol.indexer.ingest.sources.decorator.FailFastStartupLiveSource
import com.r3.protocol.indexer.ingest.sources.decorator.IdleProgressWatchdogSource
import com.r3.protocol.indexer.ingest.support.RecordingIngestionRepository
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import java.util.concurrent.atomic.AtomicLong
import kotlin.test.assertFailsWith
import kotlin.time.Duration.Companion.milliseconds

class DriverTest {
    @Test
    fun `driver starts live stream from coordinator startup slot`() = runBlocking {
        val repository = RecordingIngestionRepository(lastProcessedSlot = 7)
        val coordinator = Coordinator(
            streams = setOf(FIRST_STREAM),
            slotStore = repository,
            progressTracker = SlotWatermarkTracker(setOf(FIRST_STREAM)),
            bootstrapSlotDiscoverer = DummyBootstrapSlotDiscoverer,
        )
        val live = RecordingLiveSource(initialCurrentSlot = 8)
        val backfill = NoopBackfillSource()
        val driver = Driver(
            FIRST_STREAM,
            liveSource = live,
            backfillSource = backfill,
            coordinator = coordinator,
            slotPollIntervalMs = 25,
            slotCompletionLagMs = 200,
        )

        val job = launch {
            driver.run()
        }
        try {
            withTimeout(1_000.milliseconds) {
                while (live.fromSlots.isEmpty()) {
                    delay(10.milliseconds)
                }
            }
            assertEquals(8L, live.fromSlots.first())
        } finally {
            job.cancel()
        }
    }

    @Test
    fun `idle watchdog advances after the source has observed a slot and then goes quiet`() = runBlocking {
        val repository = RecordingIngestionRepository(lastProcessedSlot = -1)
        val coordinator = Coordinator(
            streams = setOf(FIRST_STREAM),
            slotStore = repository,
            progressTracker = SlotWatermarkTracker(setOf(FIRST_STREAM)),
            bootstrapSlotDiscoverer = DummyBootstrapSlotDiscoverer,
        )
        val live = EmittingLiveSource(
            events = listOf(
                SlotEvent.Transaction(
                    RawTransaction(
                        signature = "sig-10",
                        slot = 10,
                        orderInSlot = 1,
                        txData = byteArrayOf(1),
                        metadataJson = "{}",
                    )
                )
            ),
            currentSlot = 12,
        )
        val watchdogLive = IdleProgressWatchdogSource(
            delegate = live,
            slotPollIntervalMs = 20,
            slotCompletionLagMs = 200,
            watchdogIdleWindowMs = 100,
        )
        val backfill = NoopBackfillSource()
        val driver = Driver(
            FIRST_STREAM,
            liveSource = watchdogLive,
            backfillSource = backfill,
            coordinator = coordinator,
            slotPollIntervalMs = 20,
            slotCompletionLagMs = 200,
        )

        val job = launch {
            driver.run()
        }
        try {
            withTimeout(1_500.milliseconds) {
                while (repository.durableMarks.none { it >= 10 }) {
                    delay(20.milliseconds)
                }
            }
            assertTrue(repository.durableMarks.any { it >= 10 })
        } finally {
            job.cancel()
        }
    }

    @Test
    fun `recoverable slot failure with strict behind-slot reason triggers backfill and driver continues`() =
        runBlocking {
            val repository = RecordingIngestionRepository(lastProcessedSlot = -1)
            val coordinator = Coordinator(
                streams = setOf(FIRST_STREAM),
                slotStore = repository,
                progressTracker = SlotWatermarkTracker(setOf(FIRST_STREAM)),
                bootstrapSlotDiscoverer = DummyBootstrapSlotDiscoverer,
            )
            // Live source emits a SlotFailed matching FailFastStartupSlotLiveSource's documented behind-slot reason.
            val live = EmittingLiveSource(
                events = listOf(
                    SlotEvent.SlotFailed(
                        slot = 5,
                        reason = IllegalStateException(
                            "FailFastStartupSlotLiveSource: requested startup slot is behind current tip " +
                                "(fromSlotInclusive=5, currentSlot=20)"
                        ),
                        isRecoverable = true,
                    )
                ),
                currentSlot = 20,
            )
            val backfill = RecordingBackfillSource()
            val driver = Driver(
                FIRST_STREAM,
                liveSource = live,
                backfillSource = backfill,
                coordinator = coordinator,
                slotPollIntervalMs = 100,
                slotCompletionLagMs = 200,
            )

            val job = launch { driver.run() }
            try {
                withTimeout(1_500.milliseconds) {
                    while (backfill.backfillCalls.isEmpty()) delay(20.milliseconds)
                }
                assertTrue(backfill.backfillCalls.isNotEmpty(), "backfill should have been triggered")
            } finally {
                job.cancel()
            }
        }

    @Test
    fun `non-recoverable slot failure stops the driver`() = runBlocking {
        val repository = RecordingIngestionRepository(lastProcessedSlot = -1)
        val coordinator = Coordinator(
            streams = setOf(FIRST_STREAM),
            slotStore = repository,
            progressTracker = SlotWatermarkTracker(setOf(FIRST_STREAM)),
            bootstrapSlotDiscoverer = DummyBootstrapSlotDiscoverer,
        )
        // Live source emits a SlotFailed with a non-recoverable reason (auth error).
        val live = EmittingLiveSource(
            events = listOf(SlotEvent.SlotFailed(slot = 5, reason = IllegalStateException("auth failed"))),
            currentSlot = 20,
        )
        val driver = Driver(
            FIRST_STREAM,
            liveSource = live,
            backfillSource = NoopBackfillSource(),
            coordinator = coordinator,
            slotPollIntervalMs = 100,
            slotCompletionLagMs = 200,
        )

        // Driver should propagate the non-recoverable error.
        val ex = assertFailsWith<IllegalStateException> {
            withTimeout(2_000.milliseconds) {
                driver.run()
            }
        }
        assertEquals("auth failed", ex.message)
    }

    @Test
    fun `subscription failure due to being behind current slot triggers backfill and driver continues`() = runBlocking {
        // Simulates the FailFastStartupSlotLiveSource behaviour on a fresh DB: fromSlot=0, current=50,
        // so subscription throws "behind" error which must be treated as recoverable.
        val repository = RecordingIngestionRepository(lastProcessedSlot = -1)
        val coordinator = Coordinator(
            streams = setOf(FIRST_STREAM),
            slotStore = repository,
            progressTracker = SlotWatermarkTracker(setOf(FIRST_STREAM)),
            bootstrapSlotDiscoverer = DummyBootstrapSlotDiscoverer,
        )
        val live = BehindOnFirstCallLiveSource(currentSlot = 50)
        val backfill = RecordingBackfillSource()
        val driver = Driver(
            FIRST_STREAM,
            liveSource = live,
            backfillSource = backfill,
            coordinator = coordinator,
            slotPollIntervalMs = 100,
            slotCompletionLagMs = 200,
        )

        val job = launch { driver.run() }
        try {
            withTimeout(2_000.milliseconds) {
                while (backfill.backfillCalls.isEmpty()) delay(20.milliseconds)
            }
            assertTrue(
                backfill.backfillCalls.isNotEmpty(),
                "backfill should have been triggered after behind-slot error"
            )
        } finally {
            job.cancel()
        }
    }

    @Test
    fun `driver backfills first then resumes live stream and ingests live transaction`() = runBlocking {
        val repository = RecordingIngestionRepository(lastProcessedSlot = -1)
        val coordinator = Coordinator(
            streams = setOf(FIRST_STREAM),
            slotStore = repository,
            progressTracker = SlotWatermarkTracker(setOf(FIRST_STREAM)),
            bootstrapSlotDiscoverer = DummyBootstrapSlotDiscoverer,
        )
        val live = RecoverThenEmitLiveSource(currentSlot = 8)
        val backfill = EmittingBackfillSource(
            emittedTransactions = listOf(
                RawTransaction(
                    signature = "backfill-sig-0",
                    slot = 0,
                    orderInSlot = 0,
                    txData = byteArrayOf(1),
                    metadataJson = "{}",
                ),
                RawTransaction(
                    signature = "backfill-sig-1",
                    slot = 1,
                    orderInSlot = 0,
                    txData = byteArrayOf(2),
                    metadataJson = "{}",
                ),
            )
        )
        val driver = Driver(
            FIRST_STREAM,
            liveSource = live,
            backfillSource = backfill,
            coordinator = coordinator,
            slotPollIntervalMs = 20,
            slotCompletionLagMs = 200,
            backfillBatchSizeSlots = 2,
        )

        val job = launch { driver.run() }
        try {
            withTimeout(2_000.milliseconds) {
                while (repository.addedSignatures.none { it == "live-sig-3" }) {
                    delay(20.milliseconds)
                }
            }

            assertEquals(1, backfill.backfillCalls.size, "expected exactly one catch-up backfill call")
            assertEquals(0L, backfill.backfillCalls.single().first)
            assertEquals(2L, backfill.backfillCalls.single().second)

            assertEquals(listOf(0L, 3L), live.fromSlots.filterNotNull())
            assertTrue(repository.addedSignatures.contains("backfill-sig-0"))
            assertTrue(repository.addedSignatures.contains("backfill-sig-1"))
            assertTrue(repository.addedSignatures.contains("live-sig-3"))
            assertTrue(repository.durableMarks.any { it >= 3L })
        } finally {
            job.cancel()
        }
    }

    @Test
    fun `driver goes live after one catch-up backfill while the tip keeps advancing`() = runBlocking {
        val repository = RecordingIngestionRepository(lastProcessedSlot = -1)
        val coordinator = Coordinator(
            streams = setOf(FIRST_STREAM),
            slotStore = repository,
            progressTracker = SlotWatermarkTracker(setOf(FIRST_STREAM)),
            bootstrapSlotDiscoverer = DummyBootstrapSlotDiscoverer,
        )
        val live = AdvancingTipLiveSource(firstCurrentSlot = 100)
        val backfill = RecordingBackfillSource()
        val driver = Driver(
            FIRST_STREAM,
            liveSource = FailFastStartupLiveSource(live, slotCompletionLagMs = 1_000),
            backfillSource = backfill,
            coordinator = coordinator,
            slotPollIntervalMs = 20,
            slotCompletionLagMs = 1_000,
        )

        val job = launch { driver.run() }
        try {
            withTimeout(1_000.milliseconds) {
                while (live.fromSlots.isEmpty()) delay(10.milliseconds)
            }
            // Backfill stops at 101 - 5 (1000ms lag at the 200ms fallback), so live starts at 97, five
            // slots behind the next tip of 102 and within the 10-slot tolerance.
            assertEquals(listOf(0L to 96L), backfill.backfillCalls)
            assertEquals(listOf<Long?>(97L), live.fromSlots)
        } finally {
            job.cancel()
        }
    }

    @Test
    fun `idle watchdog polls RPC after idle window and marks durable from RPC tip`() = runBlocking {
        // Simulate live source that doesn't emit events but has a known current slot.
        // Watchdog should detect no local progress and fall back to RPC polling.
        val repository = RecordingIngestionRepository(lastProcessedSlot = -1)
        val coordinator = Coordinator(
            streams = setOf(FIRST_STREAM),
            slotStore = repository,
            progressTracker = SlotWatermarkTracker(setOf(FIRST_STREAM)),
            bootstrapSlotDiscoverer = DummyBootstrapSlotDiscoverer,
        )
        val live = RecordingLiveSource(initialCurrentSlot = 25)
        val watchdogLive = IdleProgressWatchdogSource(
            delegate = live,
            slotPollIntervalMs = 10,
            slotCompletionLagMs = 200,
            watchdogIdleWindowMs = 50,
        )
        val driver = Driver(
            FIRST_STREAM,
            liveSource = watchdogLive,
            backfillSource = NoopBackfillSource(),
            coordinator = coordinator,
            slotPollIntervalMs = 10,
            slotCompletionLagMs = 200,
        )

        val job = launch { driver.run() }
        try {
            withTimeout(1_500.milliseconds) {
                // Wait for watchdog to detect no local progress, poll RPC, and mark 24 (25 - lag).
                while (repository.durableMarks.none { it >= 24 }) {
                    delay(5.milliseconds)
                }
            }
            assertTrue(
                repository.durableMarks.any { it >= 24 },
                "watchdog should have marked slot 24 (RPC 25 - lag 1) based on RPC polling after idle window"
            )
        } finally {
            job.cancel()
        }
    }

    private class RecordingLiveSource(initialCurrentSlot: Long) : SolanaSource {
        val fromSlots = mutableListOf<Long?>()
        private val slot = AtomicLong(initialCurrentSlot)

        override suspend fun events(fromSlotInclusive: Long?): Flow<SlotEvent> {
            fromSlots += fromSlotInclusive
            return flow {
                while (true) {
                    delay(1000.milliseconds)
                }
            }
        }

        override suspend fun currentSlot(): Long = slot.get()

        override suspend fun close() = Unit
    }

    private class AdvancingTipLiveSource(firstCurrentSlot: Long) : SolanaSource {
        val fromSlots = mutableListOf<Long?>()
        private val slot = AtomicLong(firstCurrentSlot)

        override suspend fun events(fromSlotInclusive: Long?): Flow<SlotEvent> {
            fromSlots += fromSlotInclusive
            return flow {
                while (true) {
                    delay(1000.milliseconds)
                }
            }
        }

        override suspend fun currentSlot(): Long = slot.getAndIncrement()

        override suspend fun close() = Unit
    }

    /** Emits a fixed list of events then idles forever. */
    private class EmittingLiveSource(
        private val events: List<SlotEvent>,
        private val currentSlot: Long,
    ) : SolanaSource {
        override suspend fun events(fromSlotInclusive: Long?): Flow<SlotEvent> = flow {
            events.forEach { emit(it) }
            while (true) {
                delay(1000.milliseconds)
            }
        }

        override suspend fun currentSlot(): Long = currentSlot

        override suspend fun close() = Unit
    }

    private class NoopBackfillSource : SolanaBackfillSource {
        override suspend fun backfill(
            fromSlotInclusive: Long,
            toSlotInclusive: Long?,
            sink: SlotEventSink,
        ): BackfillResult = BackfillResult(
            fromSlotInclusive = fromSlotInclusive,
            toSlotInclusive = toSlotInclusive ?: fromSlotInclusive,
            transactionsEmitted = 0,
        )
    }

    /** Records calls to backfill() for assertion. */
    private class RecordingBackfillSource : SolanaBackfillSource {
        val backfillCalls = mutableListOf<Pair<Long, Long?>>()

        override suspend fun backfill(
            fromSlotInclusive: Long,
            toSlotInclusive: Long?,
            sink: SlotEventSink,
        ): BackfillResult {
            backfillCalls += fromSlotInclusive to toSlotInclusive
            return BackfillResult(
                fromSlotInclusive = fromSlotInclusive,
                toSlotInclusive = toSlotInclusive ?: fromSlotInclusive,
                transactionsEmitted = 0,
            )
        }
    }

    // Records catch-up calls and emits a fixed list of transactions into the sink.
    private class EmittingBackfillSource(
        private val emittedTransactions: List<RawTransaction>,
    ) : SolanaBackfillSource {
        val backfillCalls = mutableListOf<Pair<Long, Long?>>()

        override suspend fun backfill(
            fromSlotInclusive: Long,
            toSlotInclusive: Long?,
            sink: SlotEventSink,
        ): BackfillResult {
            backfillCalls += fromSlotInclusive to toSlotInclusive
            emittedTransactions.forEach { sink.emit(SlotEvent.Transaction(it)) }
            return BackfillResult(
                fromSlotInclusive = fromSlotInclusive,
                toSlotInclusive = toSlotInclusive ?: fromSlotInclusive,
                transactionsEmitted = emittedTransactions.size.toLong(),
            )
        }
    }

    // Simulates FailFastStartupSlotLiveSource: emits a SlotFailed("behind") on the first call so the Driver
    // must fall back to backfill; subsequent calls idle (live subscription works).
    private class BehindOnFirstCallLiveSource(private val currentSlot: Long) : SolanaSource {
        private val callCount = AtomicLong(0)

        override suspend fun events(fromSlotInclusive: Long?): Flow<SlotEvent> {
            if (callCount.getAndIncrement() == 0L) {
                return flow {
                    emit(
                        SlotEvent.SlotFailed(
                            slot = fromSlotInclusive ?: 0L,
                            reason = IllegalStateException(
                                "FailFastStartupSlotLiveSource: requested startup slot is behind current tip " +
                                    "(fromSlotInclusive=$fromSlotInclusive, currentSlot=$currentSlot)"
                            ),
                            isRecoverable = true,
                        )
                    )
                }
            }
            return flow {
                while (true) {
                    delay(1000.milliseconds)
                }
            }
        }

        override suspend fun currentSlot(): Long = currentSlot

        override suspend fun close() = Unit
    }

    // First subscription emits recoverable "behind" failure (forcing backfill),
    // second subscription emits a live transaction and completion from the resumed slot.
    private class RecoverThenEmitLiveSource(private val currentSlot: Long) : SolanaSource {
        private val callCount = AtomicLong(0)
        val fromSlots = mutableListOf<Long?>()

        override suspend fun events(fromSlotInclusive: Long?): Flow<SlotEvent> {
            fromSlots += fromSlotInclusive
            return if (callCount.getAndIncrement() == 0L) {
                flow {
                    emit(
                        SlotEvent.SlotFailed(
                            slot = fromSlotInclusive ?: 0L,
                            reason = IllegalStateException(
                                "FailFastStartupSlotLiveSource: requested startup slot is behind current tip " +
                                    "(fromSlotInclusive=$fromSlotInclusive, currentSlot=$currentSlot)"
                            ),
                            isRecoverable = true,
                        )
                    )
                }
            } else {
                flow {
                    val resumedSlot = fromSlotInclusive ?: 0L
                    emit(
                        SlotEvent.Transaction(
                            RawTransaction(
                                signature = "live-sig-$resumedSlot",
                                slot = resumedSlot,
                                orderInSlot = 0,
                                txData = byteArrayOf(3),
                                metadataJson = "{}",
                            )
                        )
                    )
                    emit(SlotEvent.SlotCompleted(resumedSlot))
                    while (true) {
                        delay(1000.milliseconds)
                    }
                }
            }
        }

        override suspend fun currentSlot(): Long = currentSlot

        override suspend fun close() = Unit
    }
}
