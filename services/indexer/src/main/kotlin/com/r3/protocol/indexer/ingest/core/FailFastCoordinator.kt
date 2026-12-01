package com.r3.protocol.indexer.ingest.core

import com.r3.protocol.indexer.ingest.repository.api.IngestionRepository

/**
 * [Coordinator] variant that records the first flush error and re-throws it on every subsequent
 * call. This surfaces consumer errors (e.g. DB failures) back to the live ingestion loop even
 * when the failure first occurred in a background stream context.
 *
 * Once poisoned the buffer stays poisoned until the process is restarted — intentional, since
 * the system uses fail-fast semantics.
 */
class FailFastCoordinator(
    streams: Set<Stream>,
    slotStore: IngestionRepository,
    progressTracker: SlotWatermarkTracker,
    bootstrapSlotDiscoverer: BootstrapSlotDiscoverer,
) : Coordinator(streams, slotStore, progressTracker, bootstrapSlotDiscoverer) {
    @Volatile
    private var pendingError: Throwable? = null

    override suspend fun ingestTransaction(rawTransaction: RawTransaction, stream: Stream) {
        rethrowIfPoisoned()
        runCatching {
            super.ingestTransaction(rawTransaction, stream)
        }
            .onFailure { recordAndRethrow(it) }
    }

    override suspend fun markSlotCompleted(progressedSlotInclusive: Long, stream: Stream) {
        rethrowIfPoisoned()
        runCatching { super.markSlotCompleted(progressedSlotInclusive, stream) }
            .onFailure { recordAndRethrow(it) }
    }

    private fun rethrowIfPoisoned() {
        pendingError?.let { throw it }
    }

    private fun recordAndRethrow(error: Throwable): Nothing {
        pendingError = error
        throw error
    }
}
