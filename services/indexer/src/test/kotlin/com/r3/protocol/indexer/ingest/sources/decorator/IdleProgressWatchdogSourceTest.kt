package com.r3.protocol.indexer.ingest.sources.decorator

import com.r3.protocol.indexer.ingest.core.RawTransaction
import com.r3.protocol.indexer.ingest.sources.api.SlotEvent
import com.r3.protocol.indexer.ingest.sources.api.SolanaSource
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.take
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Test
import kotlin.time.Duration.Companion.milliseconds

class IdleProgressWatchdogSourceTest {

    @Test
    fun `does not emit synthetic completion while delegate keeps emitting events`() = runBlocking {
        val delegate = FakeLiveSource(
            currentSlot = 11L,
            stream = flow {
                emit(transaction(slot = 10L))
                emit(transaction(slot = 11L))
            },
        )
        val source = IdleProgressWatchdogSource(
            delegate = delegate,
            slotPollIntervalMs = 10,
            slotCompletionLagMs = 0,
            watchdogIdleWindowMs = 10_000,
        )

        val emitted = source.events(fromSlotInclusive = 10L).toList()

        assertEquals(
            listOf(
                transaction(slot = 10L),
                transaction(slot = 11L),
            ),
            emitted,
        )
    }

    @Test
    fun `synthesizes completion from rpc tip after idle even with no observed slot`() = runBlocking {
        val delegate = FakeLiveSource(
            currentSlot = 100L,
            stream = flow {
                while (true) {
                    delay(1_000.milliseconds)
                }
            },
        )
        val source = IdleProgressWatchdogSource(
            delegate = delegate,
            slotPollIntervalMs = 10,
            slotCompletionLagMs = 200,
            watchdogIdleWindowMs = 50,
        )

        val emitted = source.events(fromSlotInclusive = 10L).take(1).toList()

        assertEquals(listOf(SlotEvent.SlotCompleted(slot = 99L)), emitted)
    }

    @Test
    fun `emits completion for latest safe rpc slot after idle`() = runBlocking {
        val delegate = FakeLiveSource(
            currentSlot = 12L,
            stream = flow {
                emit(transaction(slot = 10L))
                while (true) {
                    delay(1_000.milliseconds)
                }
            },
        )
        val source = IdleProgressWatchdogSource(
            delegate = delegate,
            slotPollIntervalMs = 10,
            slotCompletionLagMs = 200,
            watchdogIdleWindowMs = 50,
        )

        val emitted = source.events(fromSlotInclusive = 10L).take(2).toList()

        assertEquals(
            listOf(
                transaction(slot = 10L),
                SlotEvent.SlotCompleted(slot = 11L),
            ),
            emitted,
        )
    }

    private class FakeLiveSource(
        private val currentSlot: Long?,
        private val stream: Flow<SlotEvent>,
    ) : SolanaSource {
        override suspend fun events(fromSlotInclusive: Long?): Flow<SlotEvent> = stream

        override suspend fun currentSlot(): Long? = currentSlot

        override suspend fun close() = Unit
    }

    private fun transaction(slot: Long): SlotEvent.Transaction = SlotEvent.Transaction(
        RawTransaction(
            signature = "sig-$slot",
            slot = slot,
            orderInSlot = 0L,
            txData = byteArrayOf(slot.toByte()),
            metadataJson = "{}",
        )
    )
}
