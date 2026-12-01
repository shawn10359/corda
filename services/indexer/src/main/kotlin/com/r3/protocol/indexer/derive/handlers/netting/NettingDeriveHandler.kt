package com.r3.protocol.indexer.derive.handlers.netting

import com.r3.protocol.indexer.derive.dispatch.core.EventDeriveHandler
import com.r3.protocol.indexer.derive.dispatch.core.eventRoutes
import com.r3.protocol.indexer.derive.dispatch.parsing.Transaction
import com.r3.protocol.indexer.idl.vault.events.DepositRedemptionOffset
import io.github.oshai.kotlinlogging.KotlinLogging
import org.jooq.DSLContext

/**
 * Extracts netting lifecycle events (DepositRedemptionOffset) from vault activities.
 */
class NettingDeriveHandler(
    private val eventStore: NettingEventStore,
) : EventDeriveHandler() {

    private val logger = KotlinLogging.logger {}

    override val eventRoutes = eventRoutes {
        add(::handleDepositRedemptionOffset)
    }

    private fun handleDepositRedemptionOffset(context: Transaction, event: DepositRedemptionOffset, tx: DSLContext) {
        logger.info {
            "[netting] matched: depProposal=${event.depositProposalId}, redProposal=${event.redemptionProposalId}, " +
                "usdc=${event.stablecoinAmount}, signature=${context.row.signature.take(8)}..."
        }
        eventStore.upsertMatchedDepositRedemption(
            tx = tx,
            signature = context.row.signature,
            slot = context.row.slot,
            vault = event.vault,
            depositor = event.depositor,
            redeemer = event.redeemer,
            depositProposalId = event.depositProposalId,
            redemptionProposalId = event.redemptionProposalId,
            usdcAmountRaw = event.stablecoinAmount,
            vtokenAmountRaw = event.vtokenAmount,
            vtokenPriceRaw = event.vtokenPrice,
            depositSettled = event.depositSettled,
            redemptionSettled = event.redemptionSettled,
            timestampSeconds = event.timestamp,
        )
    }
}
