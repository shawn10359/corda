package com.r3.protocol.indexer.ingest.core

import java.time.OffsetDateTime

data class RawTransaction(
    val signature: String,
    val slot: Long,
    val orderInSlot: Long,
    val txData: ByteArray,
    val metadataJson: String,
    val succeeded: Boolean = true,
    /** Transaction version; null means a legacy (pre-versioned) transaction. */
    val version: Int? = null,
    /** Block production time; null when the RPC node has no timestamp for the slot. */
    val blockTime: OffsetDateTime? = null,
) {
    // object equality is not used currently, adding for future error proof
    override fun equals(other: Any?): Boolean {
        if (this === other) return true
        if (javaClass != other?.javaClass) return false

        other as RawTransaction

        if (signature != other.signature) return false
        if (slot != other.slot) return false
        if (orderInSlot != other.orderInSlot) return false
        if (!txData.contentEquals(other.txData)) return false
        if (metadataJson != other.metadataJson) return false
        if (succeeded != other.succeeded) return false
        if (version != other.version) return false
        if (blockTime != other.blockTime) return false

        return true
    }

    // object equality is not used currently, adding for future error proof
    override fun hashCode(): Int {
        var result = slot.hashCode()
        result = 31 * result + signature.hashCode()
        result = 31 * result + orderInSlot.hashCode()
        result = 31 * result + txData.contentHashCode()
        result = 31 * result + metadataJson.hashCode()
        result = 31 * result + succeeded.hashCode()
        result = 31 * result + (version ?: 0)
        result = 31 * result + (blockTime?.hashCode() ?: 0)
        return result
    }
}
