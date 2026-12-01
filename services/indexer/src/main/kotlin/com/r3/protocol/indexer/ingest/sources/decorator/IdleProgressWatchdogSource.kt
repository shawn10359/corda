package com.r3.protocol.indexer.ingest.sources.decorator

import com.r3.protocol.indexer.ingest.core.DEFAULT_SLOT_COMPLETION_LAG_MS
import com.r3.protocol.indexer.ingest.core.FALLBACK_SLOT_DURATION_MS
import com.r3.protocol.indexer.ingest.core.slotsForLagMs
import com.r3.protocol.indexer.ingest.sources.api.SlotEvent
import com.r3.protocol.indexer.ingest.sources.api.SolanaSource
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import java.util.concurrent.atomic.AtomicLong
import kotlin.time.Duration.Companion.milliseconds

/**
 * Solana live-ingestion safety wrapper.
 *
 * Use for a Solana streams/subscription if it can go quiet for long periods (for example, no matching program
 * transactions). During that idle window this wrapper polls `getSlot` via
 * [com.r3.protocol.indexer.ingest.sources.api.SolanaSource.currentSlot] and, once a safe lag is applied,
 * emits synthetic [com.r3.protocol.indexer.ingest.sources.api.SlotEvent.SlotCompleted] so ingestion can keep moving
 * with chain progress.
 */
class IdleProgressWatchdogSource(
    private val delegate: SolanaSource,
    private val slotPollIntervalMs: Long,
    private val slotCompletionLagMs: Long = DEFAULT_SLOT_COMPLETION_LAG_MS,
    private val watchdogIdleWindowMs: Long = 5_000L,
    private val measureSlotDurationMs: suspend () -> Double? = { null },
) : SolanaSource {
    override suspend fun events(fromSlotInclusive: Long?): Flow<SlotEvent> = channelFlow {
        val lastCompleted = AtomicLong((fromSlotInclusive ?: 0L) - 1L)
        val lastProgressAtMs = AtomicLong(System.currentTimeMillis())

        suspend fun markCompletedIfNew(slot: Long) {
            while (true) {
                val previousCompleted = lastCompleted.get()
                if (slot <= previousCompleted) return
                if (lastCompleted.compareAndSet(previousCompleted, slot)) {
                    send(SlotEvent.SlotCompleted(slot))
                    return
                }
            }
        }

        val watchdogJob = launch {
            while (currentCoroutineContext().isActive) {
                if (System.currentTimeMillis() - lastProgressAtMs.get() >= watchdogIdleWindowMs) {
                    val rpcCurrentSlot = runCatching { delegate.currentSlot() }.getOrNull()
                    // TODO potentially emit an error if we couldn't connect, or some retries.
                    if (rpcCurrentSlot != null) {
                        val slotDurationMs = runCatching { measureSlotDurationMs() }.getOrNull()
                            ?: FALLBACK_SLOT_DURATION_MS
                        val safeSlotToMark = rpcCurrentSlot - slotsForLagMs(slotCompletionLagMs, slotDurationMs)
                        markCompletedIfNew(safeSlotToMark)
                    }
                    // Throttle RPC checks to once per idle window.
                    lastProgressAtMs.set(System.currentTimeMillis())
                }
                delay(slotPollIntervalMs.milliseconds)
            }
        }

        launch {
            delegate.events(fromSlotInclusive).collect { event ->
                when (event) {
                    is SlotEvent.Transaction -> {
                        lastProgressAtMs.set(System.currentTimeMillis())
                    }

                    is SlotEvent.SlotCompleted -> {
                        lastCompleted.accumulateAndGet(event.slot, ::maxOf)
                        lastProgressAtMs.set(System.currentTimeMillis())
                    }

                    is SlotEvent.SlotFailed -> {
                        lastProgressAtMs.set(System.currentTimeMillis())
                    }
                }
                send(event)
            }
            watchdogJob.cancel()
            channel.close()
        }
    }

    override suspend fun currentSlot(): Long? = delegate.currentSlot()

    override suspend fun close() = delegate.close()
}
