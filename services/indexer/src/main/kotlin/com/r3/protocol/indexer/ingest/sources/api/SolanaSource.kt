package com.r3.protocol.indexer.ingest.sources.api

import kotlinx.coroutines.flow.Flow

interface SolanaSource {
    /**
     * Emits [SlotEvent] as they are fetched.
     */
    suspend fun events(fromSlotInclusive: Long? = null): Flow<SlotEvent>

    /**
     * Returns the latest known live slot from RPC for idle-progress watchdog checks.
     */
    suspend fun currentSlot(): Long?

    suspend fun close()
}
