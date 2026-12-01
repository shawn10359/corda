package com.r3.protocol.indexer.derive.source.api

/**
 * A highwatermark cursor that tracks the latest position in the transaction stream.
 * Ensures that each raw transaction has been processed exactly once.
 *
 * @property slot The slot number in the blockchain where the transaction occurred
 * @property orderInSlot The order/sequence of the transaction within the slot
 */
data class DeriveCursor(
    val slot: Long,
    val orderInSlot: Long,
)
