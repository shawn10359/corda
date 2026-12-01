package com.r3.protocol.indexer.derive.handlers.whitelist

import com.r3.protocol.indexer.derive.dispatch.core.EventDeriveHandler
import com.r3.protocol.indexer.derive.dispatch.core.eventRoutes
import com.r3.protocol.indexer.derive.dispatch.parsing.eventType
import com.r3.protocol.indexer.idl.vault.events.VtokenWhitelistAdded
import com.r3.protocol.indexer.idl.vault.events.VtokenWhitelistRemoved

/**
 * Extracts whitelist lifecycle events from vault activities.
 */
class VaultWhitelistDeriveHandler(
    private val eventStore: VaultWhitelistEventStore,
) : EventDeriveHandler() {

    override val eventRoutes = eventRoutes {
        add<VtokenWhitelistAdded> { context, event, tx ->
            val row = context.row
            eventStore.insert(
                activityId = row.id,
                signature = row.signature,
                slot = row.slot,
                vault = event.vault,
                owner = event.owner,
                eventType = event.eventType,
                timestampSeconds = event.timestamp,
                tx = tx,
            )
        }
        add<VtokenWhitelistRemoved> { context, event, tx ->
            val row = context.row
            eventStore.insert(
                activityId = row.id,
                signature = row.signature,
                slot = row.slot,
                vault = event.vault,
                owner = event.owner,
                eventType = event.eventType,
                timestampSeconds = event.timestamp,
                tx = tx,
            )
        }
    }
}
