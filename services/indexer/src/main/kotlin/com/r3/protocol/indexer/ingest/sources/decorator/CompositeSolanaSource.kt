package com.r3.protocol.indexer.ingest.sources.decorator

import com.github.benmanes.caffeine.cache.Cache
import com.github.benmanes.caffeine.cache.Caffeine
import com.r3.protocol.indexer.ingest.sources.api.SlotEvent
import com.r3.protocol.indexer.ingest.sources.api.SolanaSource
import com.r3.protocol.indexer.ingest.sources.api.SubscriptionStatus
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.flow.Flow
import kotlinx.coroutines.flow.mapNotNull
import kotlinx.coroutines.flow.merge
import kotlinx.coroutines.selects.select
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock

/**
 * Merges several [SolanaSource]s that all cover the same logical stream (address) into one,
 * so a [com.r3.protocol.indexer.ingest.core.Driver]/[com.r3.protocol.indexer.ingest.core.Coordinator]
 * sees a single combined feed for that stream. Useful when no single source's own filter is a
 * complete view of the stream on its own — each delegate can cover a different slice of what
 * should count as an event for it, and their coverage adds up. See individual call sites (e.g.
 * [com.r3.protocol.indexer.ingest.sources.rpc.vtokenMintLiveSource]) for why a particular
 * combination of delegates is complete.
 *
 * A transaction observed by more than one delegate is de-duplicated by signature — the first
 * delegate to observe it wins, later ones are dropped. Every forwarded transaction's
 * `orderInSlot` is reassigned here under one shared counter: `raw_transaction` enforces
 * `UNIQUE(slot, order_in_slot)` per stream, and each delegate numbers its own emissions
 * independently, so merging their streams without renumbering could let two delegates assign
 * the same `(slot, orderInSlot)` to two different transactions.
 *
 * [awaitSubscribed] waits for every delegate that reports its subscription status, [awaitSubscriptionLost] for
 * the first of them to lose its subscription.
 */
class CompositeSolanaSource(
    private val delegates: List<SolanaSource>,
) : SolanaSource, SubscriptionStatus {
    init {
        require(delegates.isNotEmpty()) { "delegates must not be empty" }
    }

    private val seenSignatures: Cache<String, Boolean> = Caffeine.newBuilder().maximumSize(100_000).build()

    private val orderMutex = Mutex()
    private var lastSlot: Long = -1L
    private var nextOrderInSlot: Long = 0L

    override suspend fun events(fromSlotInclusive: Long?): Flow<SlotEvent> {
        val delegateFlows = delegates.map { it.events(fromSlotInclusive) }
        return merge(*delegateFlows.toTypedArray()).mapNotNull { event -> dedupeAndRenumber(event) }
    }

    private suspend fun dedupeAndRenumber(event: SlotEvent): SlotEvent? {
        if (event !is SlotEvent.Transaction) return event

        val signature = event.rawTransaction.signature
        val isNew = seenSignatures.asMap().putIfAbsent(signature, true) == null
        if (!isNew) return null

        return orderMutex.withLock {
            if (event.rawTransaction.slot != lastSlot) {
                lastSlot = event.rawTransaction.slot
                nextOrderInSlot = 0L
            }
            val assigned = nextOrderInSlot
            nextOrderInSlot++
            SlotEvent.Transaction(event.rawTransaction.copy(orderInSlot = assigned))
        }
    }

    override suspend fun awaitSubscribed() {
        delegates.filterIsInstance<SubscriptionStatus>().forEach { it.awaitSubscribed() }
    }

    override suspend fun awaitSubscriptionLost() = coroutineScope {
        val waits = delegates.filterIsInstance<SubscriptionStatus>().map { async { it.awaitSubscriptionLost() } }
        select { waits.forEach { wait -> wait.onAwait { } } }
        waits.forEach { it.cancel() }
    }

    override suspend fun currentSlot(): Long? {
        for (delegate in delegates) {
            delegate.currentSlot()?.let { return it }
        }
        return null
    }

    override suspend fun close() {
        delegates.forEach { it.close() }
    }
}
