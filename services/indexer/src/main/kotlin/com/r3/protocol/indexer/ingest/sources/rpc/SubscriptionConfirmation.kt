package com.r3.protocol.indexer.ingest.sources.rpc

import io.github.oshai.kotlinlogging.KotlinLogging
import kotlinx.coroutines.delay
import software.sava.rpc.json.http.ws.Subscription
import java.util.concurrent.atomic.AtomicReference
import kotlin.time.Duration.Companion.milliseconds

/**
 * Tracks whether the server has confirmed a websocket subscription.
 *
 * @param name identifies the subscription in log lines, e.g. `logs:<address>`
 * @param isClosed whether the subscription's websocket is closed. Sava closes it for good on a connection error
 *   when no error handler is set, dropping every subscription without changing their ids.
 */
class SubscriptionConfirmation(
    private val name: String,
    private val pollIntervalMs: Long = 50L,
    private val isClosed: () -> Boolean = { false },
) {
    private val logger = KotlinLogging.logger {}
    private val handle = AtomicReference<Subscription<*>?>(null)

    /** Pass as sava's `onSub` callback. */
    fun onSent(subscription: Subscription<*>) {
        handle.set(subscription)
    }

    /**
     * Waits for (the Sava's) handle's [Subscription.subId], which is set only once the server confirms
     * the subscription.
     */
    suspend fun await() {
        awaitConfirmed()
        logger.info { "websocket subscription confirmed. subscription=$name, subId=${handle.get()?.subId()}" }
    }

    /**
     * Waits until the confirmed subscription is lost: its websocket closed, or its [Subscription.subId] changed
     * because Sava re-sent it after a reconnect (the id is cleared until the server confirms it again).
     */
    suspend fun awaitLost() {
        awaitConfirmed()
        val confirmed = handle.get()?.subId()
        while (handle.get()?.subId() == confirmed && !isClosed()) {
            delay(pollIntervalMs.milliseconds)
        }
        logger.warn {
            "websocket subscription lost, notifications sent while disconnected are lost. subscription=$name, " +
                "websocketClosed=${isClosed()}, previousSubId=$confirmed, subId=${handle.get()?.subId()}"
        }
    }

    private suspend fun awaitConfirmed() {
        while (handle.get()?.subId() == null) {
            delay(pollIntervalMs.milliseconds)
        }
    }
}
