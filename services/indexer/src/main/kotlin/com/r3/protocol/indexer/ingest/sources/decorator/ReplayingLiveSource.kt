package com.r3.protocol.indexer.ingest.sources.decorator

import com.r3.protocol.indexer.ingest.core.DEFAULT_SLOT_COMPLETION_LAG_MS
import com.r3.protocol.indexer.ingest.core.FALLBACK_SLOT_DURATION_MS
import com.r3.protocol.indexer.ingest.core.slotsForLagMs
import com.r3.protocol.indexer.ingest.sources.api.SlotEvent
import com.r3.protocol.indexer.ingest.sources.api.SolanaBackfillSource
import com.r3.protocol.indexer.ingest.sources.api.SolanaSource
import com.r3.protocol.indexer.ingest.sources.api.SubscriptionStatus
import io.github.oshai.kotlinlogging.KotlinLogging
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.channelFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeoutOrNull
import kotlin.time.Duration.Companion.milliseconds

/**
 * Solana live ingestion that mimics Laser Stream's replay-then-live behaviour for a standard websocket
 * subscription.
 *
 * Use for a Solana subscription which streams only from "now". Once [subscriptionStatus] confirms the subscription,
 * this wrapper backfills from `fromSlotInclusive` up to a handover slot (the tip plus [handoverSkewMs] worth of slots)
 * and then continues with the live events, which are buffered in the meantime. Live events at or below the handover
 * slot are dropped, as the backfill already covers them, so no slot is lost or ingested twice between the backfill
 * and the live stream.
 *
 * Wrap [IdleProgressWatchdogSource] with this class (not the other way round), so its synthetic
 * [SlotEvent.SlotCompleted] can't get ahead of the backfill.
 *
 * A lost subscription (closed websocket or reconnect) loses the notifications sent while disconnected, so once
 * [subscriptionStatus] reports one this emits a non-recoverable [SlotEvent.SlotFailed]: the process restarts and
 * replays the gap from the durable cursor.
 */
class ReplayingLiveSource(
    private val live: SolanaSource,
    private val subscriptionStatus: SubscriptionStatus,
    private val backfillSource: SolanaBackfillSource,
    private val slotPollIntervalMs: Long,
    private val slotCompletionLagMs: Long = DEFAULT_SLOT_COMPLETION_LAG_MS,
    private val handoverSkewMs: Long = DEFAULT_HANDOVER_SKEW_MS,
    private val subscribeTimeoutMs: Long = DEFAULT_SUBSCRIBE_TIMEOUT_MS,
    private val maxBufferedEvents: Int = DEFAULT_MAX_BUFFERED_EVENTS,
    private val measureSlotDurationMs: suspend () -> Double? = { null },
) : SolanaSource {
    companion object {
        /** Covers the HTTP node's tip lagging the websocket node's when a load balancer splits them. */
        const val DEFAULT_HANDOVER_SKEW_MS: Long = 5_000L
        const val DEFAULT_SUBSCRIBE_TIMEOUT_MS: Long = 30_000L
        const val DEFAULT_MAX_BUFFERED_EVENTS: Int = 10_000
    }

    private val logger = KotlinLogging.logger {}

    override suspend fun events(fromSlotInclusive: Long?): Flow<SlotEvent> {
        if (fromSlotInclusive == null) {
            return live.events(null)
        }
        return channelFlow {
            val buffer = Channel<SlotEvent>(capacity = maxBufferedEvents)
            launch {
                live.events(fromSlotInclusive).collect { event ->
                    // Fail fast  rather than block the live source's callback threads
                    check(buffer.trySend(event).isSuccess) {
                        "ReplayingLiveSource: live event buffer full (capacity=$maxBufferedEvents) while replaying " +
                            "from slot $fromSlotInclusive"
                    }
                }
                buffer.close()
            }

            withTimeoutOrNull(subscribeTimeoutMs.milliseconds) { subscriptionStatus.awaitSubscribed() }
                ?: error("ReplayingLiveSource: subscription not confirmed within ${subscribeTimeoutMs}ms")

            val subscriptionLossWatch = launch {
                subscriptionStatus.awaitSubscriptionLost()
                val reason = IllegalStateException(
                    "ReplayingLiveSource: websocket subscription lost, notifications may be lost"
                )
                send(SlotEvent.SlotFailed(live.currentSlot() ?: fromSlotInclusive, reason, isRecoverable = false))
            }

            val slotDurationMs = slotDurationMs()
            val tip = currentTip()
            val handoverSlot = maxOf(tip + slotsForLagMs(handoverSkewMs, slotDurationMs), fromSlotInclusive - 1)
            if (handoverSlot >= fromSlotInclusive) {
                awaitBackfillable(handoverSlot, slotDurationMs)
                logger.info {
                    "replaying before live handover. range=[$fromSlotInclusive, $handoverSlot], tipAtSubscribe=$tip"
                }
                val result = backfillSource.backfill(fromSlotInclusive, handoverSlot) { event ->
                    when (event) {
                        is SlotEvent.Transaction, is SlotEvent.SlotCompleted -> send(event)
                        is SlotEvent.SlotFailed -> Unit
                    }
                }
                send(SlotEvent.SlotCompleted(handoverSlot))
                logger.info {
                    "replay completed, handing over to live. handoverSlot=$handoverSlot, " +
                        "emitted=${result.transactionsEmitted}"
                }
            } else {
                logger.info {
                    "no replay needed, cursor is ahead of the handover slot. from=$fromSlotInclusive, tip=$tip"
                }
            }

            for (event in buffer) {
                if (event is SlotEvent.SlotFailed || event.slot > handoverSlot) {
                    send(event)
                }
            }
            subscriptionLossWatch.cancel()
        }
    }

    private suspend fun currentTip(): Long =
        checkNotNull(live.currentSlot()) { "ReplayingLiveSource: current slot unavailable" }

    /** Waits until [slot] trails the tip by the completion lag, the same margin the Driver's catch-up uses. */
    private suspend fun awaitBackfillable(slot: Long, slotDurationMs: Double) {
        val lagSlots = slotsForLagMs(slotCompletionLagMs, slotDurationMs)
        while (currentTip() - lagSlots < slot) {
            delay(slotPollIntervalMs.milliseconds)
        }
    }

    private suspend fun slotDurationMs(): Double = try {
        measureSlotDurationMs()
    } catch (e: CancellationException) {
        throw e
    } catch (_: Exception) {
        null
    } ?: FALLBACK_SLOT_DURATION_MS

    override suspend fun currentSlot(): Long? = live.currentSlot()

    override suspend fun close() = live.close()
}
