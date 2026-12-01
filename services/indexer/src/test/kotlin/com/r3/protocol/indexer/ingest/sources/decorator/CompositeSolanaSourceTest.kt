package com.r3.protocol.indexer.ingest.sources.decorator

import com.r3.protocol.indexer.ingest.core.RawTransaction
import com.r3.protocol.indexer.ingest.sources.api.SlotEvent
import com.r3.protocol.indexer.ingest.sources.api.SolanaSource
import com.r3.protocol.indexer.ingest.sources.api.SubscriptionStatus
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.flow
import kotlinx.coroutines.flow.toList
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.jupiter.api.Assertions.assertEquals
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import kotlin.time.Duration.Companion.milliseconds

class CompositeSolanaSourceTest {

    @Test
    fun `deduplicates a transaction observed by more than one delegate`() = runBlocking {
        val delegateA = FakeSolanaSource(flow { emit(transaction(signature = "sig-shared", slot = 100L)) })
        val delegateB = FakeSolanaSource(flow { emit(transaction(signature = "sig-shared", slot = 100L)) })

        val emitted = CompositeSolanaSource(listOf(delegateA, delegateB))
            .events(fromSlotInclusive = null)
            .toList()

        assertEquals(1, emitted.size)
        assertEquals("sig-shared", (emitted.single() as SlotEvent.Transaction).rawTransaction.signature)
    }

    @Test
    fun `assigns distinct increasing orderInSlot across delegates within the same slot`() = runBlocking {
        val delegateA = FakeSolanaSource(flow { emit(transaction(signature = "sig-a", slot = 100L)) })
        val delegateB = FakeSolanaSource(flow { emit(transaction(signature = "sig-b", slot = 100L)) })

        val emitted = CompositeSolanaSource(listOf(delegateA, delegateB))
            .events(fromSlotInclusive = null)
            .toList()
            .map { it as SlotEvent.Transaction }

        assertEquals(2, emitted.size)
        val orderInSlotBySignature = emitted.associate { it.rawTransaction.signature to it.rawTransaction.orderInSlot }
        // Each delegate numbers its own emissions independently starting at 0 — the composite must
        // reassign so the two don't collide on (slot, orderInSlot), regardless of which order they
        // arrive in.
        assertEquals(setOf(0L, 1L), orderInSlotBySignature.values.toSet())
    }

    @Test
    fun `passes through non-transaction events unchanged`() = runBlocking {
        val delegate = FakeSolanaSource(flow { emit(SlotEvent.SlotCompleted(slot = 42L)) })

        val emitted = CompositeSolanaSource(listOf(delegate)).events(fromSlotInclusive = null).toList()

        assertEquals(listOf(SlotEvent.SlotCompleted(slot = 42L)), emitted)
    }

    @Test
    fun `close closes every delegate`() = runBlocking {
        val delegateA = FakeSolanaSource(flow { })
        val delegateB = FakeSolanaSource(flow { })

        CompositeSolanaSource(listOf(delegateA, delegateB)).close()

        assertTrue(delegateA.closed)
        assertTrue(delegateB.closed)
    }

    @Test
    fun `awaitSubscribed waits for every delegate that reports its subscription status`() = runBlocking {
        val subscribedA = CompletableDeferred<Unit>()
        val subscribedB = CompletableDeferred<Unit>()
        val composite = CompositeSolanaSource(
            listOf(
                FakeSubscribingSource { subscribedA.await() },
                FakeSolanaSource(flow { }),
                FakeSubscribingSource { subscribedB.await() },
            )
        )

        val awaited = async { composite.awaitSubscribed() }
        subscribedA.complete(Unit)
        delay(50.milliseconds)
        assertFalse(awaited.isCompleted)

        subscribedB.complete(Unit)
        withTimeout(1_000.milliseconds) { awaited.await() }
        assertTrue(awaited.isCompleted)
    }

    private class FakeSubscribingSource(
        private val subscribed: SubscriptionStatus,
    ) : SolanaSource, SubscriptionStatus by subscribed {
        override suspend fun events(fromSlotInclusive: Long?): Flow<SlotEvent> = flow { }

        override suspend fun currentSlot(): Long? = null

        override suspend fun close() = Unit
    }

    private class FakeSolanaSource(private val stream: Flow<SlotEvent>) : SolanaSource {
        var closed = false

        override suspend fun events(fromSlotInclusive: Long?): Flow<SlotEvent> = stream

        override suspend fun currentSlot(): Long? = null

        override suspend fun close() {
            closed = true
        }
    }

    private fun transaction(signature: String, slot: Long): SlotEvent.Transaction = SlotEvent.Transaction(
        RawTransaction(
            signature = signature,
            slot = slot,
            orderInSlot = 0L,
            txData = ByteArray(0),
            metadataJson = "{}",
        )
    )
}
