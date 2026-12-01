package com.r3.protocol.indexer.ingest.sources.rpc

import io.mockk.every
import io.mockk.mockk
import kotlinx.coroutines.async
import kotlinx.coroutines.delay
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.jupiter.api.Assertions.assertFalse
import org.junit.jupiter.api.Assertions.assertTrue
import org.junit.jupiter.api.Test
import software.sava.rpc.json.http.ws.Subscription
import java.math.BigInteger
import kotlin.time.Duration.Companion.milliseconds

@Suppress("MaxLineLength")
class SubscriptionConfirmationTest {

    @Test
    fun `waits until the subscription is sent and confirmed by the server`() = runBlocking {
        val confirmation = SubscriptionConfirmation("logs:test", pollIntervalMs = 5)
        var subId: BigInteger? = null
        val subscription = mockk<Subscription<*>> { every { subId() } answers { subId } }

        val awaited = async { confirmation.await() }
        delay(50.milliseconds)
        assertFalse(awaited.isCompleted, "Shouldn't be completed before the subscribe request was sent")

        // Mimics Sava's subscription behaviour with `onSub` is called once the request is sent,
        // while [Subscription.subId] is still null, and the id is set only when the server confirms the subscription, see
        // (https://github.com/sava-software/sava/blob/0f55f5e3910b178965e68b74a798a70b7da63728/sava-rpc/src/main/java/software/sava/rpc/json/http/ws/Subscription.java#L11).
        confirmation.onSent(subscription)
        delay(50.milliseconds)
        assertFalse(awaited.isCompleted, "Shouldn't be completed before the server confirmed the subscription")

        subId = BigInteger.ONE
        withTimeout(1_000.milliseconds) { awaited.await() }
        assertTrue(awaited.isCompleted, "Should be completed after the server confirmed the subscription")
    }

    @Test
    fun `reports a replacement once the server confirms the subscription under a new id`() = runBlocking {
        val confirmation = SubscriptionConfirmation("logs:test", pollIntervalMs = 5)
        var subId: BigInteger? = BigInteger.ONE
        val subscription = mockk<Subscription<*>> { every { subId() } answers { subId } }
        confirmation.onSent(subscription)

        val replaced = async { confirmation.awaitLost() }
        delay(50.milliseconds)
        assertFalse(replaced.isCompleted, "Shouldn't be completed while the confirmed id is unchanged")

        // Sava re-sends the subscription after a websocket reconnect and the server confirms it under a new id.
        subId = BigInteger.TWO
        withTimeout(1_000.milliseconds) { replaced.await() }
        assertTrue(replaced.isCompleted, "Should be completed after the subscription id changed")
    }

    @Test
    fun `reports a loss once the websocket is closed even though the id is unchanged`() = runBlocking {
        var closed = false
        val confirmation = SubscriptionConfirmation("logs:test", pollIntervalMs = 5) { closed }
        val subscription = mockk<Subscription<*>> { every { subId() } returns BigInteger.ONE }
        confirmation.onSent(subscription)

        val lost = async { confirmation.awaitLost() }
        delay(50.milliseconds)
        assertFalse(lost.isCompleted, "Shouldn't be completed while the websocket is open")

        // Sava closes the websocket for good on a connection error and keeps the old subscription id.
        closed = true
        withTimeout(1_000.milliseconds) { lost.await() }
        assertTrue(lost.isCompleted, "Should be completed after the websocket closed")
    }
}
