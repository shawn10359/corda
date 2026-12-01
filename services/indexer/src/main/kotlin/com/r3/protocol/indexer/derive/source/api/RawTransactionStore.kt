package com.r3.protocol.indexer.derive.source.api

/**
 * Read-only access to persisted raw Solana transactions for derive processing.
 * Returns rows in ascending `(slot, order_in_slot)` order so the cursor can advance monotonically.
 */
interface RawTransactionStore {
    fun readAfter(lastProcessedSlot: Long, lastProcessedOrderInSlot: Long, limit: Int): List<RawTransactionRow>
}
