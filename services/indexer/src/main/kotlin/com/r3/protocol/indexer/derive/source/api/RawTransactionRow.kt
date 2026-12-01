package com.r3.protocol.indexer.derive.source.api

/** Row read from raw_transaction to be dispatched into typed derive handlers. */
data class RawTransactionRow(
    val id: Long,
    val signature: String,
    val slot: Long,
    val orderInSlot: Long,
    val txData: ByteArray,
    val metadataJson: String,
)
