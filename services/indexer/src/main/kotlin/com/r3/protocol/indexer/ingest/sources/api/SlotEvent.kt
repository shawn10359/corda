package com.r3.protocol.indexer.ingest.sources.api

import com.r3.protocol.indexer.ingest.core.RawTransaction

/**
 * Represents events emitted by a Solana slot event source during transaction ingestion.
 *
 * This interface models the lifecycle of slot processing: raw transactions are fetched
 * and ingested individually, then once a slot is fully processed, either completion or failure
 * is signaled.
 */
sealed interface SlotEvent {
    val slot: Long

    /**
     * Represents a raw transaction fetched from the Solana blockchain.
     *
     * This event carries the complete transaction data including the transaction bytes,
     * metadata (logs, compute units, etc.), and commitment level. The transaction is
     * stored durably and processed by the ingestion coordinator.
     *
     * Intent: Signal that a transaction is available for ingestion and storage.
     */
    class Transaction(
        val rawTransaction: RawTransaction,
    ) : SlotEvent {

        override val slot: Long get() = rawTransaction.slot

        override fun equals(other: Any?): Boolean {
            if (this === other) return true
            if (other !is Transaction) return false
            return rawTransaction == other.rawTransaction
        }

        override fun hashCode(): Int = rawTransaction.hashCode()
    }

    /**
     * Signals that a slot has been fully processed and all its transactions are durable.
     *
     * This event is emitted after all transactions in a slot have been successfully
     * ingested and persisted. It allows the ingestion coordinator to advance its
     * durable slot marker, enabling recovery from the last known safe point.
     *
     * Intent: Mark a slot as completely processed for durability and recovery tracking.
     */
    data class SlotCompleted(
        override val slot: Long,
    ) : SlotEvent

    /**
     * Signals that slot processing failed, with an attached error reason.
     *
     * This event is emitted when the slot event source encounters a fatal error
     * (e.g., requested startup slot is behind the current chain tip, RPC connection
     * failure, etc.). The coordinator uses this to decide whether to retry, backtrack,
     * or fail fast.
     *
     * Intent: Report a processing failure with diagnostic information for error handling and recovery.
     */
    data class SlotFailed(
        override val slot: Long,
        val reason: Throwable,
        /**
         * Source-owned recoverability decision for consumer of the event (Driver).
         */
        val isRecoverable: Boolean = false,
    ) : SlotEvent
}
