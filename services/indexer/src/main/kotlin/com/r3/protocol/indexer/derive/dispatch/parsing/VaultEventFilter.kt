package com.r3.protocol.indexer.derive.dispatch.parsing

import com.r3.protocol.indexer.idl.vault.events.VaultEvent
import io.github.oshai.kotlinlogging.KotlinLogging
import software.sava.core.accounts.PublicKey
import java.time.Clock
import java.time.Duration

/**
 * Drops decoded vault events that cannot be genuine: those for a vault the indexer does not know,
 * or with a timestamp outside `[0, now + futureSkew]`. Any program can log a payload that decodes
 * as a vault event, and an out-of-range timestamp would otherwise fail every handler that stores it.
 */
class VaultEventFilter(
    private val vaults: Set<PublicKey>,
    private val clock: Clock = Clock.systemUTC(),
    private val futureSkew: Duration = Duration.ofDays(1),
) {
    private val logger = KotlinLogging.logger {}

    fun accepts(event: VaultEvent): Boolean {
        val maxTimestamp = clock.instant().plus(futureSkew).epochSecond
        return event.vault in vaults && event.timestamp in 0..maxTimestamp
    }

    /** [events] without the ones [accepts] rejects, logging each dropped event. */
    fun select(events: List<VaultEvent>, signature: String): List<VaultEvent> {
        val (accepted, dropped) = events.partition(::accepts)
        dropped.forEach { event ->
            logger.warn {
                "dropping vault event for unknown vault or out-of-range timestamp. signature=$signature, " +
                    "eventType=${event.eventType}, vault=${event.vault}, timestamp=${event.timestamp}"
            }
        }
        return accepted
    }
}
