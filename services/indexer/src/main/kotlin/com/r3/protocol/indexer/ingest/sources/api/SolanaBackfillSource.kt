package com.r3.protocol.indexer.ingest.sources.api

/**
 * Consumer used by backfill sources to emit recovered slot events.
 */
fun interface SlotEventSink {
    suspend fun emit(event: SlotEvent)
}

/**
 * Source that replays historical Solana transactions for a requested slot range.
 */
interface SolanaBackfillSource {

    /**
     * Emits [SlotEvent.Transaction] for each transaction with the slot rage via the provided sink [SlotEventSink].
     * Returns a [BackfillResult] with the processed range and count.
     */
    suspend fun backfill(fromSlotInclusive: Long, toSlotInclusive: Long? = null, sink: SlotEventSink): BackfillResult
}

/**
 * Summary of the slot range covered and transactions emitted by a backfill run.
 */
data class BackfillResult(
    val fromSlotInclusive: Long,
    val toSlotInclusive: Long,
    val transactionsEmitted: Long,
)
