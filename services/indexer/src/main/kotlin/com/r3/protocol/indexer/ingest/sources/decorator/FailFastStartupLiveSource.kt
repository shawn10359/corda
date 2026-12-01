package com.r3.protocol.indexer.ingest.sources.decorator

import com.r3.protocol.indexer.ingest.core.DEFAULT_SLOT_COMPLETION_LAG_MS
import com.r3.protocol.indexer.ingest.core.FALLBACK_SLOT_DURATION_MS
import com.r3.protocol.indexer.ingest.core.slotsForLagMs
import com.r3.protocol.indexer.ingest.sources.api.SlotEvent
import com.r3.protocol.indexer.ingest.sources.api.SolanaSource
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow

/**
 * Wrapper around [com.r3.protocol.indexer.ingest.sources.api.SolanaSource] that refuses to start the live stream while
 * the requested startup slot is too far behind the node's current slot, emitting a recoverable
 * [SlotEvent.SlotFailed] instead so the caller backfills the gap first.
 * This partially mimics Laser Stream startup behavior—it allows signaling an error
 * if a slot to catch up is too old, except that this feed doesn't have 24-hour time windows.
 *
 * "Too far behind" means more than two slot-completion lags behind the tip. The Driver's catch-up
 * backfill stops one lag short of the tip, and the tip moves on while that backfill runs, so a
 * stricter check would never let the live stream start and the catch-up would repeat forever. The
 * delegate subscribes from "now", so a transaction confirmed within those tolerated slots before
 * the subscription is up is not ingested.
 */
class FailFastStartupLiveSource(
    private val delegate: SolanaSource,
    private val slotCompletionLagMs: Long = DEFAULT_SLOT_COMPLETION_LAG_MS,
    private val measureSlotDurationMs: suspend () -> Double? = { null },
) : SolanaSource {
    override suspend fun events(fromSlotInclusive: Long?): Flow<SlotEvent> {
        val currentSlot = delegate.currentSlot()
        if (fromSlotInclusive == null || currentSlot == null || fromSlotInclusive >= currentSlot) {
            return delegate.events(fromSlotInclusive)
        }
        val toleranceSlots = toleranceSlots()
        return if (fromSlotInclusive < currentSlot - toleranceSlots) {
            flow {
                emit(
                    SlotEvent.SlotFailed(
                        slot = fromSlotInclusive,
                        reason = IllegalStateException(
                            "FailFastStartupSlotLiveSource: requested startup slot is behind current tip " +
                                "(fromSlotInclusive=$fromSlotInclusive, currentSlot=$currentSlot, " +
                                "toleranceSlots=$toleranceSlots)"
                        ),
                        isRecoverable = true,
                    )
                )
            }
        } else {
            delegate.events(fromSlotInclusive)
        }
    }

    private suspend fun toleranceSlots(): Long {
        val slotDurationMs = try {
            measureSlotDurationMs()
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            null
        }
        return 2 * slotsForLagMs(slotCompletionLagMs, slotDurationMs ?: FALLBACK_SLOT_DURATION_MS)
    }

    override suspend fun currentSlot(): Long? = delegate.currentSlot()

    override suspend fun close() = delegate.close()
}
