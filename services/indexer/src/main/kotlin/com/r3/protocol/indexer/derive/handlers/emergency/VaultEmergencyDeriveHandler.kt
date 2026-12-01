package com.r3.protocol.indexer.derive.handlers.emergency

import com.r3.protocol.indexer.derive.dispatch.core.EventDeriveHandler
import com.r3.protocol.indexer.derive.dispatch.core.eventRoutes
import com.r3.protocol.indexer.derive.dispatch.parsing.Transaction
import com.r3.protocol.indexer.derive.dispatch.parsing.eventType
import com.r3.protocol.indexer.idl.vault.events.EmergencyStopEngaged
import com.r3.protocol.indexer.idl.vault.events.EmergencyStopLifted
import com.r3.protocol.indexer.idl.vault.events.VaultPaused
import com.r3.protocol.indexer.idl.vault.events.VaultResumed
import org.jooq.DSLContext

/**
 * Extracts explicit operational events from vault activities via dispatcher fan-out.
 */
class VaultEmergencyDeriveHandler(
    private val eventStore: VaultEmergencyEventStore,
) : EventDeriveHandler() {

    override val eventRoutes = eventRoutes {
        add(::handleVaultPaused)
        add(::handleVaultResumed)
        add(::handleEmergencyStopEngaged)
        add(::handleEmergencyStopLifted)
    }

    private fun handleVaultPaused(context: Transaction, event: VaultPaused, tx: DSLContext) {
        eventStore.insert(
            activityId = context.row.id,
            signature = context.row.signature,
            slot = context.row.slot,
            vault = event.vault,
            eventType = event.eventType,
            deposits = event.deposits,
            redemptions = event.redemptions,
            engagedBy = null,
            liftedBy = null,
            timestamp = event.timestamp,
            tx = tx,
        )
    }

    private fun handleVaultResumed(context: Transaction, event: VaultResumed, tx: DSLContext) {
        eventStore.insert(
            activityId = context.row.id,
            signature = context.row.signature,
            slot = context.row.slot,
            vault = event.vault,
            eventType = event.eventType,
            deposits = event.deposits,
            redemptions = event.redemptions,
            engagedBy = null,
            liftedBy = null,
            timestamp = event.timestamp,
            tx = tx,
        )
    }

    private fun handleEmergencyStopEngaged(context: Transaction, event: EmergencyStopEngaged, tx: DSLContext) {
        eventStore.insert(
            activityId = context.row.id,
            signature = context.row.signature,
            slot = context.row.slot,
            vault = event.vault,
            eventType = event.eventType,
            deposits = null,
            redemptions = null,
            engagedBy = event.engagedBy,
            liftedBy = null,
            timestamp = event.timestamp,
            tx = tx,
        )
    }

    private fun handleEmergencyStopLifted(context: Transaction, event: EmergencyStopLifted, tx: DSLContext) {
        eventStore.insert(
            activityId = context.row.id,
            signature = context.row.signature,
            slot = context.row.slot,
            vault = event.vault,
            eventType = event.eventType,
            deposits = null,
            redemptions = null,
            engagedBy = null,
            liftedBy = event.liftedBy,
            timestamp = event.timestamp,
            tx = tx,
        )
    }
}
