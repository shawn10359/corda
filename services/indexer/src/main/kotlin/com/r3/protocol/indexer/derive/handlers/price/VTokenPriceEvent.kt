package com.r3.protocol.indexer.derive.handlers.price

import software.sava.core.accounts.PublicKey
/**
 * Normalized vToken price observation derived from vault settlement/snapshot events.
 */
data class VTokenPriceEvent(
    val mint: PublicKey,
    val priceRaw: Long,
    val sourceEventType: String,
    val activityId: Long,
    val signature: String,
    val slot: Long,
    val timestampSeconds: Long,
)
