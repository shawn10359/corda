package com.r3.protocol.indexer.derive.handlers.price

import com.r3.protocol.indexer.VtokenPriceOracle
import com.r3.protocol.indexer.derive.dispatch.core.DeriveHandler
import com.r3.protocol.indexer.derive.dispatch.parsing.Transaction
import org.jooq.DSLContext

/**
 * Derives vToken price points from the prices [oracle]'s wrapper caches from Chainlink Data Streams
 * reports, alongside the settlement prices [VTokenPriceDeriveHandler] derives.
 */
class ChainlinkPriceDeriveHandler(
    private val eventStore: VTokenPriceEventStore,
    oracle: VtokenPriceOracle,
) : DeriveHandler {
    private val decoder = ChainlinkPriceDecoder(oracle)

    override fun handle(transaction: Transaction, tx: DSLContext) {
        eventStore.upsert(decoder.decode(transaction.row), tx)
    }
}
