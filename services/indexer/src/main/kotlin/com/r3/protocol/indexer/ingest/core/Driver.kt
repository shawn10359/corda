package com.r3.protocol.indexer.ingest.core

import com.r3.protocol.indexer.ingest.sources.api.SlotEvent
import com.r3.protocol.indexer.ingest.sources.api.SolanaBackfillSource
import com.r3.protocol.indexer.ingest.sources.api.SolanaSource
import io.github.oshai.kotlinlogging.KotlinLogging
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.delay
import kotlinx.coroutines.isActive
import java.util.concurrent.atomic.AtomicLong
import kotlin.time.Duration.Companion.milliseconds

/**
 * Manages data handling from Solana streams (sources) and passing it to [Coordinator] for durability.
 * Currently tailored for managing Laser Stream only.
 */
class Driver(
    private val stream: Stream,
    private val liveSource: SolanaSource,
    private val backfillSource: SolanaBackfillSource,
    private val coordinator: Coordinator,
    private val slotPollIntervalMs: Long = 1_000L,
    private val slotCompletionLagMs: Long = DEFAULT_SLOT_COMPLETION_LAG_MS,
    private val backfillBatchSizeSlots: Long = 0,
    private val isShuttingDown: () -> Boolean = { false },
    private val measureSlotDurationMs: suspend () -> Double? = { null },
) {
    private val logger = KotlinLogging.logger {}

    suspend fun run() = coroutineScope {
        val startupFromSlot = coordinator.getStartupSlot()
        val nextFromSlot = AtomicLong(startupFromSlot)

        while (currentCoroutineContext().isActive) {
            val fromSlot = nextFromSlot.get()
            try {
                liveSource.events(fromSlot).collect { event ->
                    when (event) {
                        is SlotEvent.Transaction -> onTransaction(event)
                        is SlotEvent.SlotCompleted -> onSlotCompleted(event, nextFromSlot)
                        is SlotEvent.SlotFailed -> onSlotFailed(nextFromSlot, event)
                    }
                }
            } catch (e: Exception) {
                if (e is CancellationException) {
                    throw e
                }
                if (isShuttingDown()) {
                    logger.info { "stopping ingestion due to shutdown while subscription is terminating" }
                    break
                }
                logger.error(e) { "error subscribing, stopping ingestion" }
                throw e
            }
        }
    }

    private suspend fun onTransaction(event: SlotEvent.Transaction) {
        coordinator.ingestTransaction(event.rawTransaction, stream)
    }

    private suspend fun onSlotCompleted(event: SlotEvent.SlotCompleted, nextFromSlot: AtomicLong) {
        // Expect no out-of-order (for now when using Laser Stream).
        coordinator.markSlotCompleted(event.slot, stream)
        nextFromSlot.accumulateAndGet(event.slot + 1, ::maxOf)
    }

    private suspend fun onSlotFailed(nextFromSlot: AtomicLong, event: SlotEvent.SlotFailed) {
        val currentFromSlot = nextFromSlot.get()
        if (!event.isRecoverable) {
            if (isShuttingDown()) {
                logger.info {
                    "stopping ingestion due to shutdown while handling stream subscription failure. slot=${event.slot}"
                }
                throw CancellationException("shutdown in progress")
            }
            logger.error(event.reason) {
                "non-recoverable stream subscription failure at slot=${event.slot}, stopping ingestion"
            }
            throw event.reason
        } else {
            logger.info {
                "recoverable stream subscription failure at slot=${event.slot}: ${event.reason.message}, " +
                    "falling back to backfill"
            }
            val rpcSlot = runCatching { liveSource.currentSlot() }.getOrNull()
            val toSlot = if (rpcSlot != null) {
                // Catch up to the latest safe tip, optionally batching backfill.
                val slotDurationMs = runCatching { measureSlotDurationMs() }.getOrNull() ?: FALLBACK_SLOT_DURATION_MS
                val safeSlot = rpcSlot - slotsForLagMs(slotCompletionLagMs, slotDurationMs)
                if (backfillBatchSizeSlots == 0L) {
                    // Backfill as much as possible in one go (localnet/testing mode).
                    safeSlot
                } else {
                    // Batch backfill to avoid overloading RPC (laserstreams/streaming mode).
                    minOf(currentFromSlot + backfillBatchSizeSlots, safeSlot)
                }
            } else {
                event.slot
            }
            if (toSlot < currentFromSlot) {
                logger.debug {
                    "recovery backfill skipped; safe tip is behind current from-slot. from=$currentFromSlot, to=$toSlot"
                }
                delay(slotPollIntervalMs.milliseconds)
            } else {
                nextFromSlot.set(
                    backfillAndMark(currentFromSlot, toSlot) + 1
                )
            }
        }
    }

    private suspend fun backfillAndMark(fromSlot: Long, toSlot: Long): Long {
        logger.trace { "backfillAndMark starting. range=[$fromSlot, $toSlot]" }
        val result = backfillSource.backfill(fromSlot, toSlot) { event ->
            when (event) {
                is SlotEvent.Transaction -> coordinator.ingestTransaction(event.rawTransaction, stream)
                is SlotEvent.SlotCompleted -> coordinator.markSlotCompleted(event.slot, stream)
                is SlotEvent.SlotFailed -> Unit
            }
        }
        logger.debug {
            "backfillAndMark completed. range=[$fromSlot, $toSlot], emitted=${result.transactionsEmitted}, " +
                "marking durable=$stream up to ${result.toSlotInclusive}"
        }
        coordinator.markSlotCompleted(result.toSlotInclusive, stream)
        return result.toSlotInclusive
    }
}
