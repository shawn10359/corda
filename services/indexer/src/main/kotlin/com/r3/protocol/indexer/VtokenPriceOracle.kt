package com.r3.protocol.indexer

import software.sava.core.accounts.PublicKey

/**
 * The oracle wrapper wiring a vault prices its vToken with.
 *
 * The vault account pins [wrapperConfig] and [priceFeed], but not the oracle wrapper program itself:
 * [oracleProgramId] is the owner of [priceFeed], read from the cluster. That keeps the indexer free
 * of a per-environment oracle program id, which differs on every cluster the programs deploy to.
 */
data class VtokenPriceOracle(
    val vtokenMint: PublicKey,
    val oracleProgramId: PublicKey,
    val wrapperConfig: PublicKey,
    val priceFeed: PublicKey,
)
