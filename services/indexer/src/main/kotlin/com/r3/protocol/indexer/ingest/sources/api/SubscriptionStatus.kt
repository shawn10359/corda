package com.r3.protocol.indexer.ingest.sources.api

import kotlinx.coroutines.awaitCancellation

/**
 * Live source backed by websocket subscriptions, which can tell when the server started serving them.
 */
fun interface SubscriptionStatus {
    /**
     * Suspends until the server has confirmed all subscriptions of this source.
     * The client code should call it after [SolanaSource.events] is collected,
     * in order not to miss any transactions.
     */
    suspend fun awaitSubscribed()

    /**
     * Suspends until a confirmed subscription of this source is lost: its websocket closed, or Sava re-sent it
     * after a reconnect. Notifications sent while disconnected are lost, so the caller must treat it as a gap.
     */
    suspend fun awaitSubscriptionLost(): Unit = awaitCancellation()
}
