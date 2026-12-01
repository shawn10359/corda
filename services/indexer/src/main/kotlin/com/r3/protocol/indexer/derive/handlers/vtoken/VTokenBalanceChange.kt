package com.r3.protocol.indexer.derive.handlers.vtoken

import software.sava.core.accounts.PublicKey
import java.time.Instant

enum class VTokenBalanceEventType {
    MINT,
    BURN,
    TRANSFER,
}

data class VTokenBalanceChange(
    val signature: String,
    val slot: Long,
    val mint: PublicKey,
    val owner: PublicKey,
    val eventType: VTokenBalanceEventType,
    val deltaRaw: Long,
    val postBalanceRaw: Long,
    val blockTime: Instant?,
)
