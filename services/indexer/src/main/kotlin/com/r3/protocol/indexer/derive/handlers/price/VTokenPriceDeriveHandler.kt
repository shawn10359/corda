package com.r3.protocol.indexer.derive.handlers.price

import com.r3.protocol.indexer.derive.dispatch.core.EventDeriveHandler
import com.r3.protocol.indexer.derive.dispatch.core.eventRoutes
import com.r3.protocol.indexer.derive.dispatch.parsing.Transaction
import com.r3.protocol.indexer.derive.dispatch.parsing.eventType
import com.r3.protocol.indexer.derive.dispatch.parsing.vault
import com.r3.protocol.indexer.idl.vault.events.InvestmentSettled
import com.r3.protocol.indexer.idl.vault.events.RedemptionSettled
import com.r3.protocol.indexer.idl.vault.events.VaultEvent
import org.jooq.DSLContext
import software.sava.core.accounts.PublicKey

/**
 * Derives vToken price points from vault settlement events.
 * Extracts price observations from InvestmentSettled and RedemptionSettled events of [vault] only.
 */
class VTokenPriceDeriveHandler(
    private val eventStore: VTokenPriceEventStore,
    private val vault: PublicKey,
    private val vTokenMint: PublicKey,
) : EventDeriveHandler() {

    override val eventRoutes = eventRoutes {
        add(::handleInvestmentSettled)
        add(::handleRedemptionSettled)
    }.mapValues { (_, route) ->
        { context: Transaction, event: VaultEvent, tx: DSLContext ->
            if (event.vault == vault) route(context, event, tx)
        }
    }

    private fun handleInvestmentSettled(context: Transaction, event: InvestmentSettled, tx: DSLContext) {
        val row = context.row
        val priceEvent = VTokenPriceEvent(
            mint = vTokenMint,
            priceRaw = event.vtokenPrice,
            sourceEventType = event.eventType,
            activityId = row.id,
            signature = row.signature,
            slot = row.slot,
            timestampSeconds = event.timestamp,
        )
        eventStore.upsert(listOf(priceEvent), tx)
    }

    private fun handleRedemptionSettled(context: Transaction, event: RedemptionSettled, tx: DSLContext) {
        val row = context.row
        val priceEvent = VTokenPriceEvent(
            mint = vTokenMint,
            priceRaw = event.vtokenPrice,
            sourceEventType = event.eventType,
            activityId = row.id,
            signature = row.signature,
            slot = row.slot,
            timestampSeconds = event.timestamp,
        )
        eventStore.upsert(listOf(priceEvent), tx)
    }
}
