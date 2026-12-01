package com.r3.protocol.indexer.projector.pnl

/**
 * A vault and its vToken mint are both needed: the price and balance history is per mint, the
 * cash flows are per vault, and the tables holding the flows carry every vault's rows.
 */
interface InvestorPnlStore {
    fun hasNewWork(processorName: String, vault: String, mint: String): Boolean
    fun recomputeForMint(processorName: String, vault: String, mint: String)
}
