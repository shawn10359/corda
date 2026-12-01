package com.r3.protocol.indexer.ingest.core

/**
 * Tracks per-stream slot progression and computes the durable watermark across all active streams.
 *
 * The tracker assumes monotonically increasing slot delivery. When all active streams have moved
 * past a slot, that slot becomes durable and can be flushed downstream.
 */
class SlotWatermarkTracker(
    private val streams: Set<Stream>,
) {
    init {
        require(streams.isNotEmpty()) { "streams must not be empty" }
    }

    private val lastObservedSlotByStream = mutableMapOf<Stream, Long>()
    private val progressedSlotByStream = streams.associateWith { Long.MIN_VALUE }.toMutableMap()

    fun initializeProgress(slotInclusive: Long) {
        streams.forEach { stream ->
            progressedSlotByStream[stream] = maxOf(progressedSlotByStream.getValue(stream), slotInclusive)
        }
    }

    /**
     * Observes a slot for a stream and returns the current durable upper bound.
     *
     * When the observed slot advances beyond the previously seen slot for that stream,
     * the prior slot becomes eligible for durability tracking.
     */
    fun onSlot(stream: Stream, slot: Long): Long {
        ensureStreamIsActive(stream)
        require(slot >= 0) { "slot must be >= 0" }

        val previousObserved = lastObservedSlotByStream[stream]
        if (previousObserved != null && slot > previousObserved) {
            progressedSlotByStream[stream] = maxOf(progressedSlotByStream.getValue(stream), previousObserved)
        }

        lastObservedSlotByStream[stream] = maxOf(previousObserved ?: slot, slot)
        return flushUpperBound()
    }

    /**
     * Marks a stream as advanced to the given slot and returns the current durable upper bound.
     */
    fun onSlotAdvanced(stream: Stream, progressedSlotInclusive: Long): Long {
        ensureStreamIsActive(stream)
        progressedSlotByStream[stream] = maxOf(progressedSlotByStream.getValue(stream), progressedSlotInclusive)
        return flushUpperBound()
    }

    /** Returns the current durable upper bound (min progressed slot across active streams). */
    fun durableUpperBound(): Long = flushUpperBound()

    private fun ensureStreamIsActive(stream: Stream) {
        require(stream in streams) { "stream=$stream is not active in $streams" }
    }

    private fun flushUpperBound(): Long = progressedSlotByStream.values.minOrNull() ?: Long.MIN_VALUE
}
